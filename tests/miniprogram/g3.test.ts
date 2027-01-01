import { describe, expect, it } from 'vitest';
import { createWxHarness } from './wx-harness';
import { createApp, createContext } from '../../services/api/src/app.js';
import { loadConfig } from '../../services/api/src/config.js';
import { buildAggCandidate } from '../../packages/core/src/index.js';

const core = require('../../docs/miniprogram/utils/paybuddy-core.js');

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function goldenFields() {
  return [
    { key: 'client', value: '林老师', confidence: 0, user_confirmed: true },
    { key: 'amount', value: '8600', confidence: 0, user_confirmed: true },
    { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0, user_confirmed: true },
    { key: 'dueDate', value: isoDaysAgo(18), confidence: 0, user_confirmed: true },
    { key: 'promise', value: '这周走完流程', confidence: 0, user_confirmed: true },
    { key: 'blocker', value: '走流程', confidence: 0, user_confirmed: true }
  ];
}

function makeConfig() {
  return loadConfig({
    NODE_ENV: 'test', STORE_DRIVER: 'memory',
    JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
    COMMUNITY_ENABLED: 'true', PROJECTION_ENABLED: 'true', ADMIN_ENABLED: 'true',
    ADMIN_IP_ALLOWLIST: '127.0.0.1'
  });
}

async function seedBaselineEvents(store: any, count = 30) {
  for (let i = 0; i < count; i++) {
    const res = buildAggCandidate({
      event_id: `g3-evt-${i}`, monthly_salt: 'monthly-salt-2026-08', uid: `uid-${i}`,
      first_due_month: '2026-08', emitted_at: '2026-08-20T00:00:00Z',
      paid_at: '2026-08-24T00:00:00Z', result_code: 'paid', opted_in: true,
      uploaded_at: '2026-08-24T00:00:00Z', amount_bucket: '2k-1w',
      term_bucket: '14-30d', client_type_coarse: '小微', overdue_bucket: '8-30',
      blocker_code: '走流程', timing_choice: 'wait3', tone_level: 1,
      action_params: 'with_payment_link', used_pattern_ids: [], relation_damage_score: 1
    });
    if (!res.ok || !res.candidate) throw new Error(`candidate failed: ${res.reject_code}`);
    await store.insertAggEvent(res.candidate);
  }
}

describe('P5 G3 匿名基准与规模化', () => {
  it('P5-01 首个合规匿名批次发布，客户端按 baseline_ref/ETag 从 G1 先验切换，异常批次下线回滚', async () => {
    const config = makeConfig();
    const ctx = createContext(config);
    const app = createApp(config, { context: ctx, logger: false });
    await app.ready();
    await seedBaselineEvents(ctx.store, 30);

    const login = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login',
      payload: { sso_code: 'ops-operator-01', mfa_code: '888888' }
    });
    const token = login.json().admin_token as string;
    const publish = await app.inject({
      method: 'POST', url: '/admin/v1/baseline/batches/baseline-2026-08/publish',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g3-publish-0001' },
      payload: { released_at: '2026-10-10T00:00:00Z' }
    });
    expect(publish.statusCode).toBe(201);
    expect(publish.json().status).toBe('online');

    const h = createWxHarness();
    h.wx.request = async (args: any) => {
      h.outbound.push({ method: args.method || 'GET', url: args.url, data: args.data, headers: args.header });
      const res = await app.inject({
        method: args.method || 'GET', url: args.url.replace(h.baseUrl, ''),
        headers: args.header || {}, payload: args.data
      });
      let data: unknown = res.body;
      try { data = JSON.parse(res.body); } catch { /* plain */ }
      args.success({ statusCode: res.statusCode, data, header: res.headers });
    };
    await h.bootApp();
    const pb = h.app.paybuddy;
    // 模拟从 G1 保守先验启动：清空已缓存的匿名批次
    await pb.purgeAll();
    pb.acceptPrivacy();
    expect(pb.getBaselineInfo().provisional).toBe(true);

    const baseline = await pb.syncBaseline();
    expect(baseline.release_batch).toBe('baseline-2026-08');
    expect(pb.getBaselineInfo().provisional).toBe(false);
    expect(baseline.items.length).toBeGreaterThan(0);
    expect(baseline.items[0].sample_note).toContain('匿名聚合');

    const rec = await pb.newCase('quick', goldenFields());
    await pb.confirmSummary(rec.case_id, rec.fields, 0);
    const decision = await pb.getDecision(rec.case_id);
    expect(decision.baseline_ref).toBe('baseline-2026-08');
    expect(decision.provisional).toBe(false);
    expect(decision.compare[0].source_tag).toBe('anonymous_baseline');

    // ETag 命中 304，且 baseline_ref 下线后 404
    const baselineRes = await app.inject({ method: 'GET', url: '/v1/baseline?baseline_ref=baseline-2026-08' });
    expect(baselineRes.headers.etag).toBe('"baseline-2026-08"');
    const notModified = await app.inject({
      method: 'GET', url: '/v1/baseline?baseline_ref=baseline-2026-08',
      headers: { 'if-none-match': '"baseline-2026-08"' }
    });
    expect(notModified.statusCode).toBe(304);

    const offline = await app.inject({
      method: 'POST', url: '/admin/v1/baseline/batches/baseline-2026-08/offline',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g3-offline-0001' },
      payload: { reason: '闸门复检异常，回滚至保守先验' }
    });
    expect(offline.statusCode).toBe(204);
    expect((await app.inject({ method: 'GET', url: '/v1/baseline?baseline_ref=baseline-2026-08' })).statusCode).toBe(404);
    expect(await pb.syncBaseline()).toBeNull();
    expect(pb.getBaselineInfo().provisional).toBe(true);
    await app.close();
  });

  it('P5-02 正向履约荣誉仅展示匿名聚合且不排名；举报处置闭环留痕', async () => {
    const config = makeConfig();
    const ctx = createContext(config);
    const app = createApp(config, { context: ctx, logger: false });
    await app.ready();
    await seedBaselineEvents(ctx.store, 30);

    const login = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login',
      payload: { sso_code: 'ops-operator-01', mfa_code: '888888' }
    });
    const token = login.json().admin_token as string;
    await app.inject({
      method: 'POST', url: '/admin/v1/baseline/batches/baseline-2026-08/publish',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g3-publish-0002' },
      payload: { released_at: '2026-10-10T00:00:00Z' }
    });

    const honor = await app.inject({ method: 'GET', url: '/v1/community/items?tab=honor' });
    expect(honor.statusCode).toBe(200);
    expect(honor.json().items.length).toBeGreaterThan(0);
    expect(honor.json().items[0].individual_ranking).toBe(false);
    expect(honor.json().items[0].n).toBeGreaterThanOrEqual(20);
    expect(honor.body).not.toContain('林老师');

    const benchmark = await app.inject({ method: 'GET', url: '/v1/community/items?tab=benchmark' });
    expect(benchmark.json().items[0].sample_note).toContain('匿名聚合');

    const tokenUser = (await app.inject({
      method: 'POST', url: '/v1/auth/silent', payload: { platform: 'wechat', credential: 'wechat-g3-user' }
    })).json().access_token as string;
    const submitted = await app.inject({
      method: 'POST', url: '/v1/community/submissions',
      headers: { authorization: `Bearer ${tokenUser}` },
      payload: { type: 'rule', body: '逾期 8 天先发轻提醒，只确认流程进度并附收款单' }
    });
    const itemId = submitted.json().item_id as string;
    const reported = await app.inject({
      method: 'POST', url: '/v1/community/reports',
      headers: { authorization: `Bearer ${tokenUser}` },
      payload: { item_type: 'rule', item_id: itemId, reason: '需复核匿名表述' }
    });
    expect(reported.statusCode).toBe(201);
    const auditorLogin = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login',
      payload: { sso_code: 'ops-auditor-01', mfa_code: '999999' }
    });
    const reports = await app.inject({
      method: 'GET', url: '/admin/v1/operations/reports?status=pending',
      headers: { authorization: `Bearer ${auditorLogin.json().admin_token}` }
    });
    expect(reports.json().reports.length).toBe(1);
    const resolved = await app.inject({
      method: 'POST', url: `/admin/v1/operations/reports/${reported.json().report_id}/resolve`,
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'g3-report-0001' },
      payload: { report_id: reported.json().report_id, action: 'unpublish', reason: '表述含可反推线索' }
    });
    expect(resolved.json().status).toBe('resolved');
    await app.close();
  });
});
