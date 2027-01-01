import { describe, expect, it } from 'vitest';
import { createWxHarness } from './wx-harness';
import { createApp } from '../../services/api/src/app.js';
import { loadConfig } from '../../services/api/src/config.js';

const core = require('../../clients/miniprogram/utils/tuoda-core.js');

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

describe('P3 G2 社区与 opt-in 投影闭环', () => {
  it('P3-01 opt-in 投影经双闸门出站，服务端重算指纹且幂等不重复', async () => {
    const config = loadConfig({
      NODE_ENV: 'test', STORE_DRIVER: 'memory',
      JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
      COMMUNITY_ENABLED: 'true', PROJECTION_ENABLED: 'true', ADMIN_ENABLED: 'true'
    });
    const app = createApp(config, { logger: false });
    await app.ready();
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
    const pb = h.app.tuoda;
    pb.acceptPrivacy();
    const rec = await pb.newCase('quick', goldenFields());
    await pb.confirmSummary(rec.case_id, rec.fields, 0);
    await pb.setConsent({ opted_in: 1 });
    await pb.emit(rec.case_id, 1);
    await pb.recordResult(rec.case_id, 'paid');

    const projections = h.outbound.filter((r) => r.url.includes('/v1/projections'));
    expect(projections).toHaveLength(1);
    const payload = projections[0].data as Record<string, unknown>;
    expect(core.validateProjectionPayload(payload).ok).toBe(true);
    expect(core.findForbiddenFields(payload, 'agg')).toEqual([]);
    expect(Object.keys(payload).sort()).toEqual([...core.DEFAULT_RULESET.projection_whitelist].sort());
    expect(payload.case_fingerprint).not.toBe('client-local-placeholder');
    expect(payload.case_fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(projections[0].headers?.['Idempotency-Key']).toBeTruthy();
    expect(pb.getLogs(rec.case_id)[0].projected_at).toBeTruthy();

    // 重放不会重复投影
    await pb.maybeProject(rec.case_id);
    expect(h.outbound.filter((r) => r.url.includes('/v1/projections'))).toHaveLength(1);

    // 未 opt-in 或未闭环一律不投影
    const rec2 = await pb.newCase('quick', goldenFields());
    await pb.confirmSummary(rec2.case_id, rec2.fields, 0);
    await pb.setConsent({ opted_in: 0 });
    await pb.emit(rec2.case_id, 1);
    await pb.recordResult(rec2.case_id, 'paid');
    expect(h.outbound.filter((r) => r.url.includes('/v1/projections'))).toHaveLength(1);
    await app.close();
  });

  it('P3-02 社区投稿机检通过仍停留 pending 双人复核，采用计数回流', async () => {
    const config = loadConfig({
      NODE_ENV: 'test', STORE_DRIVER: 'memory',
      JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789',
      COMMUNITY_ENABLED: 'true', PROJECTION_ENABLED: 'true', ADMIN_ENABLED: 'true',
      ADMIN_IP_ALLOWLIST: '127.0.0.1'
    });
    const app = createApp(config, { logger: false });
    await app.ready();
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
    const pb = h.app.tuoda;
    pb.acceptPrivacy();
    const cm = h.page('community');
    await cm.onLoad();
    expect(cm.data.enabled).toBe(true);

    cm.openPublish();
    cm.onPubInput({ detail: { value: '逾期 7 天先发轻提醒，只确认流程进度并附收款单；对「走流程」类卡点，关系成本约 1 分（满分 5 分）' } });
    expect(cm.data.hits).toEqual([]);
    await cm.submitPub();
    expect(h.toasts).toContain('通过机检，进入双人复核');

    const login = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login',
      payload: { sso_code: 'reviewer-one', mfa_code: '123456' }
    });
    const token = login.json().admin_token as string;
    const queue = await app.inject({ method: 'GET', url: '/admin/v1/moderation/queue', headers: { authorization: `Bearer ${token}` } });
    expect(queue.json().items).toHaveLength(1);
    expect(queue.json().items[0].review_status).toBe('pending');
    expect(queue.json().sla_hours).toBe(24);
    expect(queue.json().items[0].sla_remaining_hours).toBeLessThanOrEqual(24);
    const itemId = queue.json().items[0].rule_id as string;

    const d1 = await app.inject({
      method: 'POST', url: '/admin/v1/moderation/decisions',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': 'review-decision-0001' },
      payload: { item_type: 'rule', item_id: itemId, decision: 'approved' }
    });
    expect(d1.json().review_status).toBe('pending');
    const login2 = await app.inject({
      method: 'POST', url: '/admin/v1/auth/login',
      payload: { sso_code: 'reviewer-two', mfa_code: '123456' }
    });
    const token2 = login2.json().admin_token as string;
    const d2 = await app.inject({
      method: 'POST', url: '/admin/v1/moderation/decisions',
      headers: { authorization: `Bearer ${token2}`, 'idempotency-key': 'review-decision-0002' },
      payload: { item_type: 'rule', item_id: itemId, decision: 'approved' }
    });
    expect(d2.json().review_status).toBe('approved');
    const adopted = await pb.adoptCommunityItem('rule', itemId);
    expect(adopted.adopt_count).toBe(1);
    await app.close();
  });

  it('P3-03 社区收藏仅反哺接话预案，去重且不替换主文案', async () => {
    const h = createWxHarness({
      responders: {
        '/v1/community/adoptions': () => ({ status: 200, data: { adopted: true } })
      }
    });
    await h.bootApp();
    const pb = h.app.tuoda;
    pb.acceptPrivacy();
    const rec = await pb.newCase('quick', goldenFields());
    await pb.confirmSummary(rec.case_id, rec.fields, 0);
    const before = await pb.getDecision(rec.case_id);
    const originalText = before.tones[1].text;

    await pb.adoptCommunityItem('pattern', 'p-comm-1', { body: '理解，不急～ 方便的话帮我看一眼大概哪天能走完。', trigger: '最近忙' });
    await pb.adoptCommunityItem('pattern', 'p-comm-1', { body: '理解，不急～ 方便的话帮我看一眼大概哪天能走完。', trigger: '最近忙' });
    const after = await pb.getDecision(rec.case_id);
    const communityReplies = after.replies.filter((r) => r.source_tag === 'community');
    expect(communityReplies).toHaveLength(1);
    expect(after.tones[1].text).toBe(originalText);
  });

  it('P3-04 小程序 E2EE 跨设备同步：出站仅密文，恢复密钥可跨设备解密', async () => {
    const config = loadConfig({
      NODE_ENV: 'test', STORE_DRIVER: 'memory',
      JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789'
    });
    const app = createApp(config, { logger: false });
    await app.ready();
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
    const pb = h.app.tuoda;
    pb.acceptPrivacy();
    await pb.setConsent({ cloud_sync: 1 });

    const serverKeys = core.generateX25519KeyPair();
    const recoveryKey = await pb.syncGenerateRecoveryKey(serverKeys.publicKey);
    const pairing = await pb.syncPairingCode();
    expect(pairing.pairing_code).toMatch(/^\d{6}$/);
    const deviceKeys = core.generateX25519KeyPair();
    await pb.syncPairDevice('device-2', deviceKeys.publicKey, pairing.pairing_code);
    expect(await pb.syncGetRetention()).toBe(90);
    expect(await pb.syncSetRetention(180)).toBe(180);

    const secret = JSON.stringify({ client: '林老师', amount: '8600', delivery: '品牌视觉方案终稿' });
    await pb.syncUploadBlob('local_case:case-1', secret, recoveryKey);
    const pulled = await pb.syncDownloadBlobs(recoveryKey);
    expect(pulled).toHaveLength(1);
    expect(pulled[0].blob_id).toBe('local_case:case-1');
    expect(pulled[0].payload).toEqual(JSON.parse(secret));

    const syncRequests = h.outbound.filter((r) => r.url.includes('/v1/sync/'));
    expect(syncRequests.length).toBeGreaterThan(5);
    for (const req of syncRequests) {
      const body = JSON.stringify(req.data || {});
      expect(body).not.toContain('林老师');
      expect(body).not.toContain('8600');
      expect(body).not.toContain('品牌视觉方案终稿');
      expect(body).not.toContain(recoveryKey);
    }
    expect(await pb.syncDeleteBlob('local_case:case-1')).toBe(true);
    expect(await pb.syncDownloadBlobs(recoveryKey)).toEqual([]);
    await app.close();
  });

  it('换机/重装 E2EE 恢复：旧机生成恢复密钥加密备份，新机（不同 uid）凭密钥还原本机四表', async () => {
    const config = loadConfig({
      NODE_ENV: 'test', STORE_DRIVER: 'memory',
      JWT_SECRET: 'test-secret-at-least-32-bytes-long-0123456789'
    });
    const app = createApp(config, { logger: false });
    await app.ready();

    function bridge(h: ReturnType<typeof createWxHarness>) {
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
    }

    const oldDevice = createWxHarness({ loginCode: 'old-device-login-code' });
    bridge(oldDevice);
    await oldDevice.bootApp();
    const oldPb = oldDevice.app.tuoda;
    oldPb.acceptPrivacy();
    await oldPb.setConsent({ cloud_sync: 1 });
    const oldCase = await oldPb.newCase('quick', []);
    await oldPb.confirmSummary(oldCase.case_id, goldenFields());

    const recoveryKey = await oldPb.syncCreateRecoveryBackup();
    expect(recoveryKey).toMatch(/^[A-Za-z0-9+/]{43}=$/);
    const backupReqs = oldDevice.outbound.filter((r) => r.url.includes('/v1/sync/recovery-blobs'));
    expect(backupReqs.length).toBeGreaterThan(1);
    for (const req of backupReqs) {
      expect(JSON.stringify(req.data || {})).not.toContain('林老师');
      expect(JSON.stringify(req.data || {})).not.toContain('8600');
      expect(JSON.stringify(req.data || {})).not.toContain(recoveryKey);
      if (req.method !== 'GET') expect(req.headers?.['X-Recovery-Id']).toBe(core.recoveryIdFromKey(recoveryKey));
    }

    // 模拟换机/重装：全新安装存储、全新登录 code → 不同 uid、无 cloud_sync 同意
    const newDevice = createWxHarness({ loginCode: 'brand-new-phone-login-code' });
    bridge(newDevice);
    await newDevice.bootApp();
    const newPb = newDevice.app.tuoda;
    newPb.acceptPrivacy();
    expect(newPb.listCases()).toHaveLength(0);
    expect(newPb.getConsent().cloud_sync).toBe(0);

    const restored = await newPb.syncRestoreFromRecovery(recoveryKey);
    expect(restored.restored).toBeGreaterThanOrEqual(2);
    expect(newPb.currentCase().case_id).toBe(oldCase.case_id);
    expect(newPb.currentCase().fields.find((f: any) => f.key === 'client').value).toBe('林老师');
    expect(newPb.currentCase().fields.find((f: any) => f.key === 'amount').value).toBe('8600');
    expect(newPb.hasLocalRecoveryKey()).toBe(true);

    await newPb.syncDeleteRecoveryBackup(recoveryKey);
    expect(newPb.hasLocalRecoveryKey()).toBe(false);
    expect((await app.inject({
      method: 'GET', url: `/v1/sync/recovery-blobs?recovery_id=${core.recoveryIdFromKey(recoveryKey)}`,
      headers: { authorization: `Bearer ${newDevice.wx.getStorageSync('tuoda.session.token')}` }
    })).json().blobs).toEqual([]);
    await app.close();
  });
});
