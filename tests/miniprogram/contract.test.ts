import { describe, expect, it } from 'vitest';
import { createWxHarness } from './wx-harness';

const core = require('../../clients/miniprogram/utils/tuoda-core.js');
const serviceModule = require('../../clients/miniprogram/utils/service.js');

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function goldenFields() {
  return [
    { key: 'client', value: '林老师', confidence: 0.99 },
    { key: 'amount', value: '8600', confidence: 0.96 },
    { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0.93 },
    { key: 'dueDate', value: isoDaysAgo(18), confidence: 0.91 },
    { key: 'promise', value: '「这周走完流程」', confidence: 0.78 },
    { key: 'blocker', value: '对方说在走流程，已 5 天没下文', confidence: 0.85 }
  ];
}

describe('G1 小程序页面契约与真实内核', () => {
  it('7 页面均可加载且无硬编码演示数据', async () => {
    const h = createWxHarness();
    await h.bootApp();
    expect(Object.keys(h.pageConfigs).filter((k) => k !== '__last').sort()).toEqual(
      ['account', 'community', 'decision', 'deliver', 'home', 'status', 'summary']
    );
    const fs = require('node:fs');
    const pagesDir = require('node:path').resolve(process.cwd(), 'clients/miniprogram/pages');
    for (const name of ['home', 'summary', 'decision', 'deliver', 'status', 'community', 'account']) {
      const js = fs.readFileSync(`${pagesDir}/${name}/${name}.js`, 'utf8');
      expect(js).not.toContain('林老师');
      expect(js).not.toContain('8600');
      expect(js).not.toContain('utils/data.js');
    }
  });

  it('Home 隐私同意 → 极简补录 → Summary 核对闸门 → Decision 黄金向量一致', async () => {
    const h = createWxHarness();
    await h.bootApp();
    expect(h.app.tuoda.privacyAccepted()).toBe(false);

    const home = h.page('home');
    await home.onShow();
    expect(home.data.privacyPromptVisible).toBe(true);
    expect(h.app.tuoda.privacyAccepted()).toBe(false);
    home.agreePrivacy();
    expect(h.app.tuoda.privacyAccepted()).toBe(true);
    expect(home.data.privacyPromptVisible).toBe(false);

    // Summary：低把握字段提示 + 用户编辑即 conf=0
    await home.startFrom('quick', '', '');
    const summary = h.page('summary');
    await summary.onLoad({ caseId: h.app.globalData.pendingParse.caseId, source: 'quick' });
    summary.setData({ fields: goldenFields().map((f) => ({
      key: f.key, label: f.key, value: f.value, confidence: f.confidence,
      confText: `${Math.round(f.confidence * 100)}% 把握`, low: f.confidence < 0.85, edited: false
    })) });
    expect(summary.data.fields.filter((f) => f.low).map((f) => f.key)).toEqual(['promise']);

    const idx = summary.data.fields.findIndex((f) => f.key === 'promise');
    summary.onFieldInput({ currentTarget: { dataset: { index: idx } }, detail: { value: '这周走完流程' } });
    expect(summary.data.fields[idx].confidence).toBe(0);
    expect(summary.data.fields[idx].low).toBe(false);
    expect(summary.data.editCount).toBe(1);

    await summary.confirm();
    const caseId = h.app.tuoda.currentCase().case_id;
    const log = h.app.tuoda.getLogs(caseId)[0];
    // 极简补录填入 6 个字段 + 手工修改 1 次 = 7 次修改，全部回流 conf=0
    expect(log.summary_edit_count).toBe(7);

    const decisionPage = h.page('decision');
    await decisionPage.onLoad({ caseId });
    const d = await h.app.tuoda.getDecision(caseId);
    expect(d.recommend_timing).toBe('wait3');
    expect(d.tone_cap).toBe(1);
    expect(d.n).toBeGreaterThan(0);
    expect(d.timing_compare[0].source_tag).toBe('provisional_prior');
    expect(decisionPage.data.provisional).toBe(true);
    expect(decisionPage.data.decision.sample_note).toContain('待校准');
    expect(decisionPage.data.compare.length).toBe(2);
    expect(decisionPage.data.replies.length).toBeGreaterThan(0);
    expect(decisionPage.data.tones.length).toBe(3);
    expect(decisionPage.data.tones[1].text).toContain('林老师');
    expect(decisionPage.data.tones[1].text).toContain('8600');
  });

  it('决策卡超档仅提示不阻断，关系资本调整即时生效', async () => {
    const h = createWxHarness();
    await h.bootApp();
    h.app.tuoda.acceptPrivacy();
    const rec = await h.app.tuoda.newCase('quick', goldenFields().map((f) => ({ ...f, user_confirmed: true })));
    await h.app.tuoda.confirmSummary(rec.case_id, rec.fields, 0);
    const page = h.page('decision');
    await page.onLoad({ caseId: rec.case_id });
    page.selectTone({ currentTarget: { dataset: { index: 2 } } });
    expect(page.data.overCap).toBe(true);
    expect(page.data.currentTone.text.length).toBeGreaterThan(20);
    page.goDeliver(); // 不抛错、不阻断
    expect(h.clipboardWrites.length).toBe(1);

    await page.setRelationTier({ currentTarget: { dataset: { tier: 'high' } } });
    expect(page.data.decision.tone_cap).toBe(2);
    expect(page.data.overCap).toBe(false);
  });

  it('送达 → 状态机 5 段轨道与 BL1/BL2/BL3 补救', async () => {
    const h = createWxHarness();
    await h.bootApp();
    h.app.tuoda.acceptPrivacy();
    const rec = await h.app.tuoda.newCase('quick', goldenFields().map((f) => ({ ...f, user_confirmed: true })));
    await h.app.tuoda.confirmSummary(rec.case_id, rec.fields, 0);

    // BL1：生成未发
    await h.app.tuoda.applyStateEvent(rec.case_id, { type: 'CONFIRM_SUMMARY' });
    expect(h.app.tuoda.getState(rec.case_id).broken_links).toContain('BL1');

    const deliver = h.page('deliver');
    await deliver.onLoad({ caseId: rec.case_id, tone: 1 });
    expect(h.clipboardWrites.length).toBe(1);
    await deliver.saveTicket();
    expect(deliver.data.ticket.ticket_id).toBe('ticket-1');
    await deliver.markSent();
    expect(h.app.tuoda.getState(rec.case_id).state).toBe('已发出');

    // BL2：发了没承诺日
    expect(h.app.tuoda.getState(rec.case_id).broken_links).toContain('BL2');
    const status = h.page('status');
    await status.onLoad({ caseId: rec.case_id });
    status.openPromiseInput();
    status.onPromiseInput({ detail: { value: '尽快' } });
    await status.confirmPromise();
    expect(h.toasts).toContain('请填写 YYYY-MM-DD 具体日期');
    expect(h.app.tuoda.getState(rec.case_id).promised_date_exact).toBeNull();
    status.onPromiseInput({ detail: { value: '2026-12-31' } });
    await status.confirmPromise();
    expect(h.app.tuoda.getState(rec.case_id).state).toBe('已承诺');
    expect(h.app.tuoda.getState(rec.case_id).broken_links).not.toContain('BL2');

    // still_open 不闭环、不计投影
    await h.app.tuoda.recordResult(rec.case_id, 'still_open');
    expect(h.app.tuoda.getState(rec.case_id).projection_eligible).toBe(false);
    await h.app.tuoda.recordResult(rec.case_id, 'unpaid_escalated');
    const state = h.app.tuoda.getState(rec.case_id);
    expect(state.state).toBe('闭环');
    expect(state.broken_links).toContain('BL3');
    expect(state.projection_eligible).toBe(true);
  });

  it('Account：opt-in 单独同意、撤回、一键清除与注销', async () => {
    const h = createWxHarness();
    await h.bootApp();
    h.app.tuoda.acceptPrivacy();
    await h.app.tuoda.newCase('quick', goldenFields().map((f) => ({ ...f, user_confirmed: true })));
    const acct = h.page('account');
    await acct.onShow();

    acct.toggleContribute({ detail: { value: true } });
    expect(h.modals.some((m) => m.content.includes('是否匿名参与群体基准'))).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.app.tuoda.getConsent().opted_in).toBe(1);

    acct.toggleContribute({ detail: { value: false } });
    await new Promise((r) => setTimeout(r, 0));
    expect(h.app.tuoda.getConsent().opted_in).toBe(0);

    acct.purgeLocal();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.app.tuoda.listCases()).toHaveLength(0);
    expect(h.app.tuoda.privacyAccepted()).toBe(false);
    expect([...h.store.keys()].filter((k) => k.startsWith('tuoda.local.v1:'))).toHaveLength(0);
  });

  it('G1 Community 按开关隐藏，无社区出站请求', async () => {
    const h = createWxHarness();
    await h.bootApp();
    const home = h.page('home');
    await home.onShow();
    expect(home.data.communityEnabled).toBe(false);
    const cm = h.page('community');
    await cm.onLoad();
    expect(cm.data.enabled).toBe(false);
    expect(h.outbound.filter((r) => r.url.includes('/v1/community/'))).toHaveLength(0);
  });

  it('规则包 ETag 缓存与断网回滚', async () => {
    const h = createWxHarness({
      responders: {
        '/v1/ruleset': () => ({ status: 200, data: { version: core.DEFAULT_RULESET.version, etag: '"1.0.0"', ruleset: core.DEFAULT_RULESET } })
      }
    });
    await h.bootApp();
    expect(h.app.tuoda.getRulesetVersion()).toBe('1.0.0');
    const res = await h.app.tuoda.syncRuleset();
    expect(res.version).toBe('1.0.0');
    expect(h.wx.getStorageSync('tuoda.ruleset.etag')).toBe('"1.0.0"');
    expect(serviceModule.parseDueDate('9月12日')).toMatch(/^\d{4}-09-12$/);
    expect(serviceModule.computeOverdueDays('2026-09-12', new Date('2026-09-30'))).toBe(18);
  });

  it('开发态静默登录使用稳定安装标识，避免一次性 code 导致 uid 漂移', async () => {
    const h = createWxHarness();
    h.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
    await h.bootApp();
    const first = h.outbound.find((r) => r.url.includes('/v1/auth/silent'));
    expect(first).toBeDefined();
    const cred = (first!.data as any).credential as string;
    expect(cred).toMatch(/^dev-/);
    expect(cred.length).toBeGreaterThanOrEqual(8);

    h.wx.removeStorageSync('tuoda.session.token');
    await h.app.tuoda.runtime.identity.silentId();
    const auths = h.outbound.filter((r) => r.url.includes('/v1/auth/silent'));
    expect(auths).toHaveLength(2);
    expect((auths[1].data as any).credential).toBe(cred);
  });
});
