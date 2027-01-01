import { afterEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { spawn, type ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createApp, createContext } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { MemoryRedisRuntime } from '../src/redis.js';
import { DevSaltProvider, destroyAfter, KmsSaltProvider } from '../src/salt.js';
import { SelfHostedOcrProvider } from '../src/ocr.js';
import { createExternalIdentityProvider, createPaymentTicketProvider } from '../src/external.js';
import { createOidcAdminIdp, slaFor } from '../src/admin-idp.js';
import { runWorkerCycle } from '../src/jobs.js';
import { MemoryStore } from '../src/store.js';
import { DEFAULT_RULESET } from '@tuoda/core';

const apps: FastifyInstance[] = [];
const servers: Array<ReturnType<typeof createServer>> = [];
const children: ChildProcess[] = [];

function makeApp(overrides: Record<string, string> = {}, redis?: MemoryRedisRuntime): FastifyInstance {
  const config = loadConfig({
    NODE_ENV: 'test', STORE_DRIVER: 'memory',
    JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
    ADMIN_IP_ALLOWLIST: '127.0.0.1',
    ...overrides
  });
  const app = createApp(config, { logger: false, redis: redis ?? new MemoryRedisRuntime() });
  apps.push(app);
  return app;
}

async function silentAuth(app: FastifyInstance, platform = 'wechat'): Promise<{ token: string; uid: string }> {
  const credential = platform === 'wechat' ? 'wechat-code-12345678'
    : '11111111-2222-4333-8444-555555555555';
  const r = await app.inject({ method: 'POST', url: '/v1/auth/silent', payload: { platform, credential } });
  expect(r.statusCode).toBe(200);
  return { token: r.json().access_token as string, uid: r.json().uid as string };
}

async function startHttpServer(handler: Parameters<typeof createServer>[0]): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('NO_PORT');
  return addr.port;
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
  while (servers.length) await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
  while (children.length) children.pop()!.kill('SIGTERM');
});

describe('P2-02 Redis 能力与限流、吊销、缓存', () => {
  it('IP + uid 双维度限流、令牌撤销与 Redis 故障 /readyz 503', async () => {
    const redis = new MemoryRedisRuntime();
    const app = makeApp({ RATE_LIMIT_PER_MIN: '5', PARSE_RATE_LIMIT_PER_MIN: '2' }, redis);
    const { token } = await silentAuth(app);
    for (let i = 0; i < 5; i++) {
      const r = await app.inject({ method: 'GET', url: '/v1/capabilities', headers: { authorization: `Bearer ${token}` } });
      expect(r.statusCode).toBe(200);
      expect(r.headers['x-ratelimit-remaining']).toBeDefined();
    }
    const limited = await app.inject({ method: 'GET', url: '/v1/capabilities', headers: { authorization: `Bearer ${token}` } });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);

    const parse1 = await app.inject({ method: 'POST', url: '/v1/parse/text', headers: { authorization: `Bearer ${token}` }, payload: { text: '林老师 8600' } });
    expect(parse1.statusCode).toBe(200);
    const parse2 = await app.inject({ method: 'POST', url: '/v1/parse/text', headers: { authorization: `Bearer ${token}` }, payload: { text: '林老师 8600' } });
    expect(parse2.statusCode).toBe(200); // TTL 缓存命中
    const parse3 = await app.inject({ method: 'POST', url: '/v1/parse/text', headers: { authorization: `Bearer ${token}` }, payload: { text: '另一个文本' } });
    expect(parse3.statusCode).toBe(429);

    const app2 = makeApp({}, redis);
    const fresh = await silentAuth(app2);
    const del = await app2.inject({ method: 'DELETE', url: '/v1/account', headers: { authorization: `Bearer ${fresh.token}` } });
    expect(del.statusCode).toBe(204);
    const after = await app2.inject({ method: 'GET', url: '/v1/consent', headers: { authorization: `Bearer ${fresh.token}` } });
    expect(after.statusCode).toBe(401);

    redis.setUnavailable(true);
    const ready = await app2.inject({ method: 'GET', url: '/readyz' });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().redis).toBe(false);
  });

  it('规则包与基线缓存、幂等键 Redis 快速去重', async () => {
    const redis = new MemoryRedisRuntime();
    const app = makeApp({}, redis);
    const r1 = await app.inject({ method: 'GET', url: '/v1/ruleset' });
    expect(r1.statusCode).toBe(200);
    expect(r1.headers.etag).toBe(`"${DEFAULT_RULESET.version}"`);
    expect(await redis.getCache('ruleset')).not.toBeNull();
    const r2 = await app.inject({ method: 'GET', url: '/v1/ruleset', headers: { 'if-none-match': r1.headers.etag as string } });
    expect(r2.statusCode).toBe(304);

    const b1 = await app.inject({ method: 'GET', url: '/v1/baseline' });
    expect(b1.statusCode).toBe(200);
    expect(await redis.getCache('baseline:::')).not.toBeNull();
  });
});

describe('P2-03 KMS 月度盐参考服务与销毁审计', () => {
  it('KmsSaltProvider 4 端点契约、destroy_after 月份结束 +30 天与销毁审计', async () => {
    const kmsPort = 19300 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, [resolve(process.cwd(), 'deploy/kms/server.mjs')], {
      env: { ...process.env, PORT: String(kmsPort), KMS_TOKEN: 'test-kms-token' },
      stdio: 'ignore'
    });
    children.push(child);
    const provider = new KmsSaltProvider(`http://127.0.0.1:${kmsPort}`, 'test-kms-token');
    for (let i = 0; i < 30; i++) {
      try {
        await provider.listMeta();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    const meta = await provider.ensureSalt('2026-09');
    expect(meta.destroy_after).toBe(destroyAfter('2026-09'));
    expect(meta.destroy_after).toBe('2026-10-30');
    const salt = await provider.getSalt('2026-09');
    expect(salt.length).toBeGreaterThanOrEqual(32);
    expect(JSON.stringify(meta)).not.toContain(salt);
    const rows = await provider.listMeta();
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows)).not.toContain(salt);
    expect(JSON.stringify(await provider.destroyExpired(new Date('2026-10-29T00:00:00Z')))).toBe('[]');
    const destroyed = await provider.destroyExpired(new Date('2026-11-01T00:00:00Z'));
    expect(destroyed.length).toBe(1);
    await expect(provider.getSalt('2026-09')).rejects.toMatchObject({ statusCode: 503 });
    // DevSaltProvider 确定性行为
    const dev = new DevSaltProvider('unit-secret');
    await dev.ensureSalt('2026-09');
    expect(await dev.getSalt('2026-09')).toBe(await dev.getSalt('2026-09'));
    expect(await dev.ensureSalt('2026-09')).toMatchObject({ destroyed_at: null });
  });
});

describe('P2-04/P2-05 自部署 OCR 与微信适配器', () => {
  it('SelfHostedOcrProvider multipart lines → 6 字段归一化，服务不可用时抛 502', async () => {
    const port = await startHttpServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (!raw.includes('name="image"')) { res.writeHead(400); res.end('{}'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ provider: 'paddleocr', lines: [
          { text: '林老师好，品牌视觉方案终稿 9月12日到期，金额 ¥8,600', confidence: 0.96 },
          { text: '「这周走完流程」', confidence: 0.78 }
        ] }));
      });
    });
    const provider = new SelfHostedOcrProvider(`http://127.0.0.1:${port}`);
    const result = await provider.recognize({ imageBytes: new Uint8Array([1, 2, 3]), mimeType: 'image/png' });
    expect(result.provider).toBe('paddleocr');
    const fields = Object.fromEntries(result.fields.map((f) => [f.key, f.value]));
    expect(fields.client).toBe('林老师');
    expect(fields.amount).toContain('8,600');
    expect(fields.promise).toBe('这周走完流程');
    expect(result.fields.length).toBe(6);
    await expect(new SelfHostedOcrProvider('').recognize({ imageBytes: new Uint8Array([1]), mimeType: 'image/png' }))
      .rejects.toMatchObject({ statusCode: 503 });
  });

  it('微信 code2session 与收款单适配器在凭据注入后走真实出站，未配置则 dev_placeholder', async () => {
    const fetchImpl = (async (url: string | URL | Request, _init?: RequestInit) => {
      const u = String(url);
      if (u.includes('jscode2session')) return new Response(JSON.stringify({ openid: 'wx-real-openid' }), { status: 200 });
      if (u.includes('ticket')) return new Response(JSON.stringify({ qr_payload: 'https://pay.weixin.qq.com/qr/1' }), { status: 200 });
      return new Response('{}', { status: 404 });
    }) as typeof fetch;
    const idp = createExternalIdentityProvider({
      env: { WECHAT_APPID: 'wx-app', WECHAT_SECRET: 'wx-secret' }, fetchImpl
    });
    expect(idp.mode).toBe('wechat_code2session');
    expect(await idp.resolve('wechat', 'code-12345678')).toBe('wx-real-openid');

    const tickets = createPaymentTicketProvider({
      env: { WECHAT_PAY_MCH_ID: '1900000001', WECHAT_PAY_CERT_SERIAL: 'SERIAL', WECHAT_PAY_TICKET_ENDPOINT: 'https://pay.weixin.qq.com/ticket' },
      fetchImpl
    });
    expect(tickets.mode).toBe('wechat_pay');
    const ticket = await tickets.createTicket({ amount: '8600', delivery: '品牌视觉方案终稿' });
    expect(ticket.qr_payload).toBe('https://pay.weixin.qq.com/qr/1');
    expect(JSON.stringify(ticket)).not.toContain('林老师');

    const devTickets = createPaymentTicketProvider({ env: {} });
    expect((await devTickets.createTicket({ amount: '8600', delivery: 'x' })).mode).toBe('dev_placeholder');
  });
});

describe('P2-06 Worker 批任务与发件箱、P2-07 管理后台 OIDC/SLA', () => {
  it('Worker 锁竞争、盐销毁、基线闸门与发件箱重试', async () => {
    const store = new MemoryStore();
    const redis = new MemoryRedisRuntime();
    const config = loadConfig({ NODE_ENV: 'test', STORE_DRIVER: 'memory', JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789' });
    const salt = new DevSaltProvider('unit');
    const ctx = createContext(config, { store, redis, context: { salt } });
    const expiredMeta = await salt.ensureSalt('2026-09');
    await store.seedSaltMeta(expiredMeta);
    await store.enqueueOutbox('agg_event.closed', 'evt-1');
    // 锁被占用时跳过本轮
    await redis.acquireLock('tuoda:worker:leader', 60);
    const skipped = await runWorkerCycle(ctx, { now: new Date('2026-11-01T00:00:00Z') });
    expect(skipped.acquired).toBe(false);
    await redis.releaseLock('tuoda:worker:leader');

    const result = await runWorkerCycle(ctx, {
      mode: ['rotation', 'baseline'], now: new Date('2026-11-01T00:00:00Z'), baselineMonth: '2026-09'
    });
    expect(result.acquired).toBe(true);
    expect(result.destroyedSalts).toBe(1);
    expect(result.baselinePublished).toBe(false); // 样本不足，闸门拦截
    expect(result.failedGates.length).toBeGreaterThan(0);
    const cleaned = await runWorkerCycle(ctx, { mode: ['cleanup'], now: new Date(Date.now() + 120000) });
    expect(cleaned.outboxRequeued).toBe(1);
  });

  it('OIDC/MFA 内省与 24h SLA 计时', async () => {
    const idp = createOidcAdminIdp({
      introspectUrl: 'https://idp.example/introspect', clientId: 'c', clientSecret: 's',
      fetchImpl: (async (_url, init) => {
        const body = new URLSearchParams(String(init?.body));
        const ok = body.get('mfa_code') === '123456';
        return new Response(JSON.stringify({ active: ok, mfa: ok, sub: 'staff-1', role: 'operator' }), { status: 200 });
      }) as typeof fetch
    });
    await expect(idp.introspect('sso-ticket', '123456')).resolves.toMatchObject({ reviewer_ref: 'staff-1', role: 'operator', mfa: true });
    await expect(idp.introspect('sso-ticket', '000000')).rejects.toMatchObject({ statusCode: 401 });
    const now = new Date('2026-12-31T12:00:00Z');
    expect(slaFor('2026-12-31T00:00:00Z', now)).toMatchObject({ sla_remaining_hours: 12, sla_breached: false });
    expect(slaFor('2026-12-30T00:00:00Z', now)).toMatchObject({ sla_breached: true });
  });
});
