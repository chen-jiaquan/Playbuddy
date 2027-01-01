import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';

const apps: FastifyInstance[] = [];

function makeApp(overrides: Record<string, string> = {}): FastifyInstance {
  const config = loadConfig({
    NODE_ENV: 'test',
    STORE_DRIVER: 'memory',
    JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
    ADMIN_IP_ALLOWLIST: '127.0.0.1',
    ...overrides
  });
  const app = createApp(config, { logger: false });
  apps.push(app);
  return app;
}

async function silentAuth(app: FastifyInstance): Promise<string> {
  const r = await app.inject({
    method: 'POST', url: '/v1/auth/silent',
    payload: { platform: 'android', credential: '11111111-2222-4333-8444-555555555555' }
  });
  expect(r.statusCode).toBe(200);
  return r.json().access_token as string;
}

const validProjection = {
  event_id: '11111111-2222-4333-8444-555555555555',
  case_fingerprint: 'a'.repeat(64),
  contribution_month: '2026-09',
  amount_bucket: '2k-1w', term_bucket: '14-30d', client_type_coarse: '小微',
  overdue_bucket: '8-30', blocker_code: '走流程', timing_choice: 'wait3', tone_level: 1,
  action_params: 'with_payment_link', used_pattern_ids: ['p-021'], outcome_code: 'paid',
  days_to_pay: 5, relation_damage_score: 1, emitted_flag: 1, opted_in: 1,
  uploaded_at: '2026-12-06T00:00:00Z'
};

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('用户端 /v1 与三域边界', () => {
  it('健康探针、指标与禁用的阶段开关', async () => {
    const app = makeApp();
    expect((await app.inject('/healthz')).statusCode).toBe(200);
    expect((await app.inject('/readyz')).json()).toMatchObject({ status: 'ready' });
    expect((await app.inject('/metrics')).body).toContain('tuoda_requests_total');
    const cap = (await app.inject('/v1/capabilities')).json();
    expect(cap).toMatchObject({ community_enabled: false, projection_enabled: false, admin_enabled: false });
    expect(cap.forbidden_capabilities).toContain('auto_send');
  });

  it('静默身份、同意撤回、一次性文本解析与规则包 ETag', async () => {
    const app = makeApp();
    const token = await silentAuth(app);
    const headers = { authorization: `Bearer ${token}` };
    expect((await app.inject({ method: 'GET', url: '/v1/consent', headers })).json()).toMatchObject({ opted_in: 0 });
    expect((await app.inject({ method: 'PATCH', url: '/v1/consent', headers, payload: { opted_in: 1 } })).json()).toMatchObject({ opted_in: 1 });

    const parsed = (await app.inject({ method: 'POST', url: '/v1/parse/text', headers, payload: { text: '林老师好，品牌视觉方案终稿 ¥8,600，9月12日到期。' } })).json();
    expect(parsed.fields).toHaveLength(6);
    expect(parsed.ttl_seconds).toBeLessThanOrEqual(60);
    expect(JSON.stringify(parsed)).not.toContain('access_token');

    const rules = await app.inject({ method: 'GET', url: '/v1/ruleset' });
    expect(rules.headers.etag).toBe('"1.0.0"');
    expect((await app.inject({ method: 'GET', url: '/v1/ruleset', headers: { 'if-none-match': '"1.0.0"' } })).statusCode).toBe(304);
  });

  it('基线接口禁止自定义筛选与下钻', async () => {
    const app = makeApp();
    const r = await app.inject('/v1/baseline?blocker_code=%E8%B5%B0%E6%B5%81%E7%A8%8B&city=Beijing');
    expect(r.statusCode).toBe(400);
    expect(r.json().code).toBe('VALIDATION_FAILED');
  });

  it('投影双闸门、白名单与幂等重放', async () => {
    const app = makeApp({ PROJECTION_ENABLED: 'true' });
    const token = await silentAuth(app);
    const headers = { authorization: `Bearer ${token}`, 'idempotency-key': 'idem-projection-001' };

    // 未 opt-in 拒绝
    expect((await app.inject({ method: 'POST', url: '/v1/projections', headers, payload: validProjection })).statusCode).toBe(422);
    await app.inject({ method: 'PATCH', url: '/v1/consent', headers: { authorization: `Bearer ${token}` }, payload: { opted_in: 1 } });

    // 未知字段拒绝
    const bad = await app.inject({ method: 'POST', url: '/v1/projections', headers, payload: { ...validProjection, display_name: '林老师' } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().details.code).toContain('UNKNOWN_FIELDS');

    const ok = await app.inject({ method: 'POST', url: '/v1/projections', headers, payload: validProjection });
    expect(ok.statusCode).toBe(204);
    const replay = await app.inject({ method: 'POST', url: '/v1/projections', headers, payload: validProjection });
    expect(replay.statusCode).toBe(204);
    expect((await app.inject('/metrics')).body).toContain('tuoda_projection_accepted_total 1');
  });

  it('社区红线机检、双人复核与收款单不代发', async () => {
    const app = makeApp({ COMMUNITY_ENABLED: 'true', ADMIN_ENABLED: 'true' });
    const token = await silentAuth(app);
    const headers = { authorization: `Bearer ${token}` };

    const rejected = (await app.inject({ method: 'POST', url: '/v1/community/submissions', headers, payload: { type: 'rule', body: '林老师 ¥8,600 逾期 9月12日' } })).json();
    expect(rejected.status).toBe('rejected');
    expect(rejected.hits.length).toBeGreaterThan(0);

    const accepted = (await app.inject({ method: 'POST', url: '/v1/community/submissions', headers, payload: { type: 'rule', body: '逾期 7 天发第一次轻提醒，先确认进度而非索要' } })).json();
    expect(accepted.status).toBe('pending');

    const ticket = (await app.inject({ method: 'POST', url: '/v1/payment-tickets', headers, payload: { amount: '8600', delivery: '项目尾款' } })).json();
    expect(ticket.ticket_id).toBeTruthy();
    expect(JSON.stringify(ticket)).not.toContain('send');

    const adminLogin = (await app.inject({ method: 'POST', url: '/admin/v1/auth/login', payload: { sso_code: 'ops-user-001', mfa_code: '123456' } })).json();
    const adminHeaders = { authorization: `Bearer ${adminLogin.admin_token}`, 'idempotency-key': 'idem-mod-001' };
    const d1 = (await app.inject({ method: 'POST', url: '/admin/v1/moderation/decisions', headers: adminHeaders, payload: { item_type: 'rule', item_id: accepted.item_id, decision: 'approved' } })).json();
    expect(d1.reviewers).toBe(1);
    expect(d1.review_status).toBe('pending');
    const adminLogin2 = (await app.inject({ method: 'POST', url: '/admin/v1/auth/login', payload: { sso_code: 'ops-user-002', mfa_code: '654321' } })).json();
    const d2 = (await app.inject({ method: 'POST', url: '/admin/v1/moderation/decisions', headers: { authorization: `Bearer ${adminLogin2.admin_token}`, 'idempotency-key': 'idem-mod-002' }, payload: { item_type: 'rule', item_id: accepted.item_id, decision: 'approved' } })).json();
    expect(d2.review_status).toBe('approved');
    expect(d2.reviewers).toBe(2);
  });

  it('全系统不存在代发与个案明细接口', async () => {
    const app = makeApp({ ADMIN_ENABLED: 'true' });
    for (const url of ['/v1/send', '/v1/auto_send', '/v1/sync_chat_history', '/v1/upload_local_case', '/admin/v1/users', '/admin/v1/cases', '/admin/v1/identity/uid-1']) {
      expect((await app.inject(url)).statusCode, url).toBe(404);
    }
  });

  it('过期访问令牌不得阻断静默登录与公开端点', async () => {
    const app = makeApp();
    const staleHeaders = { authorization: 'Bearer invalid.stale.token' };
    const silent = await app.inject({
      method: 'POST', url: '/v1/auth/silent', headers: staleHeaders,
      payload: { platform: 'wechat', credential: 'wechat-dev-code-123456' }
    });
    expect(silent.statusCode).toBe(200);
    expect(silent.json().access_token).toBeTruthy();
    expect((await app.inject({ url: '/v1/capabilities', headers: staleHeaders })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/ruleset', headers: staleHeaders })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/consent', headers: staleHeaders })).statusCode).toBe(401);
  });
});

describe('图片上传短时票据', () => {
  it('upload_token 回退鉴权完成 multipart 解析，且与访问令牌不可混用', async () => {
    const config = loadConfig({
      NODE_ENV: 'test', STORE_DRIVER: 'memory',
      JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
      ADMIN_IP_ALLOWLIST: '127.0.0.1'
    });
    const app = createApp(config, {
      logger: false,
      context: {
        ocr: {
          id: 'self_hosted',
          recognize: async () => ({
            fields: [{ key: 'client', label: '客户称呼', value: '林老师', confidence: 0.9 }],
            provider: 'stub', ruleset_version: '1.0.0'
          })
        }
      }
    });
    apps.push(app);
    const token = await silentAuth(app);
    const ticketRes = await app.inject({
      method: 'POST', url: '/v1/parse/upload-ticket', headers: { authorization: `Bearer ${token}` }
    });
    expect(ticketRes.statusCode).toBe(200);
    expect(ticketRes.json().expires_in).toBe(300);
    const uploadToken = ticketRes.json().upload_token as string;
    expect((await app.inject({ method: 'POST', url: '/v1/parse/upload-ticket' })).statusCode).toBe(401);

    const boundary = 'tuoda-upload-ticket-boundary';
    const multipart = (ticket?: string) => Buffer.concat([
      ...(ticket ? [Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="upload_token"\r\n\r\n${ticket}\r\n`)] : []),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="chat.png"\r\nContent-Type: image/png\r\n\r\n`),
      Buffer.from('fake-png-bytes'),
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    const headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };
    const ok = await app.inject({ method: 'POST', url: '/v1/parse/image', headers, payload: multipart(uploadToken) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().source).toBe('image_ocr');
    expect((await app.inject({ method: 'POST', url: '/v1/parse/image', headers, payload: multipart() })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/parse/image', headers, payload: multipart(token) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/v1/parse/upload-ticket', headers: { authorization: `Bearer ${uploadToken}` } })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/consent', headers: { authorization: `Bearer ${uploadToken}` } })).statusCode).toBe(401);
  });
});

describe('管理后台 /admin/v1', () => {
  it('G1 默认关闭；开启后 IP 白名单与审计生效', async () => {
    const off = makeApp();
    expect((await off.inject('/admin/v1/flags')).statusCode).toBe(403);

    const on = makeApp({ ADMIN_ENABLED: 'true' });
    const login = (await on.inject({ method: 'POST', url: '/admin/v1/auth/login', payload: { sso_code: 'ops-auditor-01', mfa_code: '999999' } })).json();
    const headers = { authorization: `Bearer ${login.admin_token}` };
    expect((await on.inject({ method: 'GET', url: '/admin/v1/flags', headers })).statusCode).toBe(200);
    expect((await on.inject({ method: 'GET', url: '/admin/v1/salts', headers })).json().rows).toEqual([]);
    expect((await on.inject({ method: 'GET', url: '/admin/v1/audit', headers })).statusCode).toBe(200);

    // 基线闸门未达标时拒绝发布（operator 角色）
    const opLogin = (await on.inject({ method: 'POST', url: '/admin/v1/auth/login', payload: { sso_code: 'ops-operator-01', mfa_code: '888888' } })).json();
    const pub = await on.inject({ method: 'POST', url: '/admin/v1/baseline/batches/b-2026-09/publish', headers: { authorization: `Bearer ${opLogin.admin_token}`, 'idempotency-key': 'idem-pub-001' } });
    expect(pub.statusCode).toBe(422);
    expect(pub.json().code).toBe('BASELINE_GATE_FAILED');
  });
});
