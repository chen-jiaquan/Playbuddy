import { describe, expect, it } from 'vitest';
import { createWxHarness } from './wx-harness';

const runtime = require('../../clients/miniprogram/utils/runtime.js');
const core = require('../../clients/miniprogram/utils/tuoda-core.js');

const FORBIDDEN_KEYS = [
  'local_client_id', 'local_case_id', 'local_decision_log', 'local_user_adoption',
  'display_name', 'client_name', 'client', 'amount_exact', 'delivery_text',
  'due_date_exact', 'promise_text', 'generated_text', 'promised_date_exact',
  'summary_edit_count', 'openid', 'external_subject', 'pseudonym_id',
  'image_bytes', 'screenshot', 'chat_history', 'uid'
];

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

describe('P1-10 小程序隐私回归与出站抓包', () => {
  it('AES-256-GCM 落盘不含称呼/金额/原文，purgeAll 清除全部密钥与记录', async () => {
    const h = createWxHarness();
    await h.bootApp();
    const pb = h.app.tuoda;
    pb.acceptPrivacy();
    const rec = await pb.newCase('text_paste', [
      { key: 'client', value: '林老师', confidence: 0.99 },
      { key: 'amount', value: '8600', confidence: 0.96 },
      { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0.93 },
      { key: 'dueDate', value: isoDaysAgo(18), confidence: 0.91 },
      { key: 'promise', value: '这周走完流程', confidence: 0.78 },
      { key: 'blocker', value: '对方说在走流程', confidence: 0.85 }
    ]);
    await pb.confirmSummary(rec.case_id, rec.fields, 0);

    const blobs = [...h.store.entries()].filter(([k]) => k.startsWith('tuoda.local.v1:'));
    expect(blobs.length).toBeGreaterThanOrEqual(2);
    const serialized = JSON.stringify(blobs);
    for (const secret of ['林老师', '8600', '品牌视觉方案终稿', '这周走完流程', '对方说在走流程']) {
      expect(serialized).not.toContain(secret);
    }
    const loaded = await pb.runtime.secureStore.get('local_case', rec.case_id);
    expect(loaded.fields[0].value).toBe('林老师');

    await pb.purgeAll();
    expect([...h.store.keys()].filter((k) => k.startsWith('tuoda.local.v1'))).toHaveLength(0);
    expect([...h.store.keys()].filter((k) => k.includes('auth_seed') || k.includes('nonce_seq'))).toHaveLength(0);
  });

  it('密钥由授权种子 + 设备特征派生，换机后不可解原密文', async () => {
    const h = createWxHarness();
    await h.bootApp();
    const cipher = runtime.createWechatCipher(h.wx, { deviceFeature: 'device-A' });
    const enc = await cipher.encrypt('林老师 8600');
    expect(enc.ciphertext).not.toContain('林老师');
    const plain = await cipher.decrypt(enc.iv, enc.ciphertext);
    expect(plain).toBe('林老师 8600');
    const other = runtime.createWechatCipher(h.wx, { deviceFeature: 'device-B' });
    await expect(other.decrypt(enc.iv, enc.ciphertext)).rejects.toThrow();
  });

  it('7 页面完整流程出站请求不含域一字段、客户称呼与文案原文', async () => {
    const h = createWxHarness({
      clipboardText: '林老师好，品牌视觉方案终稿 9月12日到期，金额 8600，上回您说这周走完流程。',
      responders: {
        '/v1/parse/text': () => ({
          status: 200,
          data: {
            source: 'text_paste',
            fields: [
              { key: 'client', value: '林老师', confidence: 0.99 },
              { key: 'amount', value: '8600', confidence: 0.96 },
              { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0.93 },
              { key: 'dueDate', value: isoDaysAgo(18), confidence: 0.91 },
              { key: 'promise', value: '这周走完流程', confidence: 0.78 },
              { key: 'blocker', value: '对方说在走流程', confidence: 0.85 }
            ],
            ruleset_version: '1.0.0', ttl_seconds: 60
          }
        })
      }
    });
    await h.bootApp();
    const pb = h.app.tuoda;
    pb.acceptPrivacy();

    const home = h.page('home');
    await home.onShow();
    await home.pasteText();
    const summary = h.page('summary');
    await summary.onLoad({ caseId: h.app.globalData.pendingParse.caseId, source: 'text_paste' });
    await summary.confirm();
    const caseId = pb.currentCase().case_id;
    const decision = h.page('decision');
    await decision.onLoad({ caseId });
    decision.goDeliver();
    const deliver = h.page('deliver');
    await deliver.onLoad({ caseId, tone: 1 });
    await deliver.saveTicket();
    await deliver.markSent();
    const status = h.page('status');
    await status.onLoad({ caseId });
    await status.markPaid();
    const account = h.page('account');
    await account.onShow();
    account.toggleContribute({ detail: { value: true } });
    await new Promise((r) => setTimeout(r, 0));

    expect(h.outbound.length).toBeGreaterThan(5);
    for (const req of h.outbound) {
      const body = req.data === undefined ? '' : JSON.stringify(req.data);
      expect(req.url).not.toMatch(/auto_send|send_message|push_message_to_contact|sync_chat_history|upload_local_case|admin\/v1/i);
      expect(body).not.toMatch(/auto_send|send_message|push_message_to_contact|sync_chat_history|upload_local_case/i);
      expect(body).not.toContain('data:image');
      for (const key of FORBIDDEN_KEYS) {
        expect(core.findForbiddenFields(req.data || {}, 'agg')).not.toContain(`$.${key}`);
      }
      // /v1/parse/text 为用户主动粘贴的一次性内存解析，允许携带粘贴原文；其余接口禁止域一原文
      const isParseText = req.url.includes('/v1/parse/text');
      const isTicket = req.url.includes('/v1/payment-tickets');
      if (!isParseText) {
        expect(body).not.toContain('林老师');
        expect(body).not.toContain('这周走完流程');
      }
      // /v1/payment-tickets 按契约仅带金额与交付描述
      if (!isParseText && !isTicket) {
        expect(body).not.toContain('品牌视觉方案终稿');
      }
      if (isTicket) {
        expect(req.data).toHaveProperty('amount');
        expect(req.data).toHaveProperty('delivery');
        expect(JSON.stringify(req.data)).not.toContain('林老师');
        expect(JSON.stringify(req.data)).not.toContain('这周走完流程');
      }
    }
    // 剪贴板为唯一文案出口
    expect(h.clipboardWrites.length).toBeGreaterThanOrEqual(2);
    expect(h.clipboardWrites[0]).toContain('跟您对一下账');
    // 所有文案写入均走 wx.setClipboardData，无任何发送接口
    expect(h.wx.sendChatMessage).toBeUndefined();
  });

  it('出站闸门拒绝未知路径与域一字段', () => {
    const h = createWxHarness();
    const transport = runtime.createTransport(h.wx, h.baseUrl, () => 'token');
    expect(() => transport.guard('/v1/send', { text: 'hi' }, 'POST')).toThrow(/OUTBOUND_PATH_BLOCKED/);
    expect(() => transport.guard('/v1/payment-tickets', { amount: '8600', client: '林老师' }, 'POST')).toThrow(/OUTBOUND_FORBIDDEN_FIELDS/);
    expect(() => transport.guard('/v1/projections', { opted_in: 0 }, 'POST')).toThrow();
  });

  it('源码静态扫描：页面与 SPI 不含代发/聊天读取标识符与直接 wx.request', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const root = process.cwd();
    const files = [
      ...fs.readdirSync(path.join(root, 'clients/miniprogram/pages')).flatMap((d: string) =>
        fs.readdirSync(path.join(root, 'clients/miniprogram/pages', d))
          .filter((f: string) => f.endsWith('.js'))
          .map((f: string) => path.join(root, 'clients/miniprogram/pages', d, f))
      ),
      path.join(root, 'clients/miniprogram/utils/service.js'),
      path.join(root, 'clients/miniprogram/utils/runtime.js')
    ];
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8');
      expect(core.scanNoAutoSend(src)).toEqual([]);
      // 页面与服务层不得绕过 SPI 直接调用平台接口；runtime.js 是唯一 SPI 实现
      if (!file.endsWith('runtime.js')) {
        expect(src).not.toMatch(/\bwx\.(request|uploadFile|login|getClipboardData|chooseMedia|setClipboardData)\s*\(/);
      }
    }
    expect(fs.existsSync(path.join(root, 'clients/miniprogram/utils/data.js'))).toBe(false);
  });
});
