import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createApp } from '../../services/api/src/app.js';
import { loadConfig } from '../../services/api/src/config.js';
import type { AppContext } from '../../services/api/src/context.js';
import { createWxHarness } from './wx-harness';

const apps: FastifyInstance[] = [];

function makeApp(overrides: Record<string, string> = {}, context: Partial<AppContext> = {}): FastifyInstance {
  const config = loadConfig({
    NODE_ENV: 'test',
    STORE_DRIVER: 'memory',
    JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
    ADMIN_IP_ALLOWLIST: '127.0.0.1',
    ...overrides
  });
  const app = createApp(config, { logger: false, context });
  apps.push(app);
  return app;
}

function multipartImage(bytes: Uint8Array, boundary: string, formData: Record<string, string> = {}): Buffer {
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(formData)) {
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
    ));
  }
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="chat.png"\r\n`
    + `Content-Type: image/png\r\n\r\n`
  ));
  parts.push(Buffer.from(bytes));
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

describe('P1-09 小程序 ↔ 服务端端云联调（同源内存驱动）', () => {
  it('静默登录、规则包 ETag 缓存、一次性解析、收款单、同意状态全链路打通', async () => {
    // stub 自部署 OCR 返回 lines：验证 wx.uploadFile multipart 契约与 6 字段归一化（不落盘）
    const app = makeApp({}, {
      ocr: {
        id: 'self_hosted',
        recognize: async () => ({
          fields: [
            { key: 'client', label: '客户称呼', value: '林老师', confidence: 0.92 },
            { key: 'amount', label: '金额', value: '8600', confidence: 0.9 }
          ],
          provider: 'self_hosted_stub', ruleset_version: '1.0.0'
        })
      }
    });
    await app.ready();
    const h = createWxHarness();

    // 将小程序 wx.request / wx.uploadFile 直接桥接到真实 Fastify 实例（在 bootApp 之前）
    h.wx.request = async (args: any) => {
      const url = args.url.replace(h.baseUrl, '');
      const res = await app.inject({
        method: args.method || 'GET', url,
        headers: args.header || {},
        payload: args.data
      });
      let data: unknown = res.body;
      try { data = JSON.parse(res.body); } catch { /* plain text */ }
      args.success({ statusCode: res.statusCode, data, header: res.headers });
    };
    h.wx.uploadFile = async (args: any) => {
      const boundary = 'tuoda-test-boundary';
      const bytes = Buffer.from('fake-png-bytes-for-contract-check');
      const res = await app.inject({
        method: 'POST',
        url: args.url.replace(h.baseUrl, ''),
        headers: { ...(args.header || {}), 'content-type': `multipart/form-data; boundary=${boundary}` },
        payload: multipartImage(bytes, boundary, args.formData || {})
      });
      let data: unknown = res.body;
      try { data = JSON.parse(res.body); } catch { /* plain text */ }
      args.success({ statusCode: res.statusCode, data, header: res.headers });
    };

    await h.bootApp();
    const pb = h.app.tuoda;
    expect(pb.isIdentityReady()).toBe(true);
    expect(h.wx.getStorageSync('tuoda.session.token')).toBeTruthy();

    // 规则包 ETag 与版本回滚
    const rulesetResult = await pb.syncRuleset();
    expect(rulesetResult.version).toBe('1.0.0');
    expect(h.wx.getStorageSync('tuoda.ruleset.etag')).toBe('"1.0.0"');

    // 文字解析（TTL ≤ 60s）
    const parsed = await pb.parseText('林老师好，品牌视觉方案终稿 9月12日到期，金额 8600');
    expect(parsed.ttl_seconds).toBeLessThanOrEqual(60);
    expect(Array.isArray(parsed.capture.fields)).toBe(true);

    // 图片解析经 multipart 与 OCR SPI（开发态 stub 不落盘）
    const imageRes = await pb.parseImage('/tmp/chat.png');
    expect(imageRes.source_channel).toBe('image_ocr');
    expect(imageRes.ttl_seconds).toBeLessThanOrEqual(60);

    // 收款单与同意状态
    pb.acceptPrivacy();
    const rec = await pb.newCase('quick', []);
    await pb.confirmSummary(rec.case_id, [
      { key: 'client', value: '林老师', confidence: 0, user_confirmed: true },
      { key: 'amount', value: '8600', confidence: 0, user_confirmed: true },
      { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0, user_confirmed: true },
      { key: 'dueDate', value: '2026-09-12', confidence: 0, user_confirmed: true },
      { key: 'promise', value: '这周走完流程', confidence: 0, user_confirmed: true },
      { key: 'blocker', value: '走流程', confidence: 0, user_confirmed: true }
    ], 0);
    const ticket = await pb.createTicket(rec.case_id);
    expect(ticket.ticket_id).toMatch(/^ticket-/);
    expect(ticket.mode).toBe('dev_placeholder');
    await expect(pb.setConsent({ opted_in: 1 })).resolves.toMatchObject({ opted_in: 1 });
    expect(pb.getConsent().opted_in).toBe(1);
  });

  it('访问令牌过期时自动刷新并重试图片上传', async () => {
    const h = createWxHarness({
      responders: {
        '/v1/parse/upload-ticket': (req) => req.headers?.Authorization === 'Bearer fresh-token'
          ? { status: 200, data: { upload_token: 'upload-ticket-2', expires_in: 300 } }
          : { status: 401, data: { code: 'UNAUTHORIZED', message: 'invalid or expired access token' } },
        '/v1/auth/refresh': () => ({ status: 200, data: { access_token: 'fresh-token', refresh_token: 'r2', expires_in: 900 } }),
        '/v1/parse/image': (req) => req.formData?.upload_token === 'upload-ticket-2'
          ? { status: 200, data: { source: 'image_ocr', fields: [], ruleset_version: '1.0.0', ttl_seconds: 60 } }
          : { status: 401, data: { code: 'UNAUTHORIZED', message: 'invalid or expired upload ticket' } }
      }
    });
    await h.bootApp();
    h.wx.setStorageSync('tuoda.session.token', 'expired-token');

    const result = await h.app.tuoda.parseImage('/tmp/chat.png');
    expect(result.source_channel).toBe('image_ocr');
    expect(h.wx.getStorageSync('tuoda.session.token')).toBe('fresh-token');
    expect(h.outbound.some((r: any) => r.url.endsWith('/v1/auth/refresh'))).toBe(true);
    expect(h.outbound.some((r: any) => r.url.endsWith('/v1/parse/image') && r.formData?.upload_token === 'upload-ticket-2')).toBe(true);
  });

  it('旧身份遗留的不可读本机密文不阻断 bootstrap', async () => {
    const h = createWxHarness();
    await h.bootApp();
    h.app.tuoda.acceptPrivacy();
    h.wx.setStorageSync('tuoda.local.v1:local_case:legacy', JSON.stringify({
      iv: 'AAAAAAAAAAAAAAAA', ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA=='
    }));
    const state = await h.app.tuoda.bootstrap();
    expect(state.identityReady).toBe(true);
    expect(h.app.tuoda.listCases()).toEqual([]);
  });
});
