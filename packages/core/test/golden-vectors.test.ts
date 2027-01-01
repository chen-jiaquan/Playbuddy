import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  amountToBucket, buildAggCandidate, checkRedline, decide, deriveCaseFingerprint,
  derivePseudonymId, inferBlocker, overdueToBucket, renderTone, sha256Hex,
  validateCapture, DEFAULT_RULESET, type DecisionInput
} from '../src/index.js';

describe('golden vectors: 规则包 v1.0.0', () => {
  it('SHA-256 / HMAC-SHA256 与 Node crypto 一致', () => {
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const key = 'monthly-salt-2026-12';
    const pseudonym = derivePseudonymId(key, 'uid-1');
    expect(pseudonym).toBe(createHmac('sha256', key).update('uid-1').digest('hex'));
    expect(deriveCaseFingerprint(key, pseudonym, '2026-09', '2k-1w'))
      .toBe(createHmac('sha256', key).update(`${pseudonym}|2026-09|2k-1w`).digest('hex'));
  });

  it('原型案例：林老师 · ¥8,600 · 走流程 · 18 天 → wait3 / tone_cap=1', () => {
    const capture = validateCapture([
      { key: 'client', value: '林老师', confidence: 0.99 },
      { key: 'amount', value: '8600', confidence: 0.96 },
      { key: 'delivery', value: '品牌视觉方案终稿', confidence: 0.93 },
      { key: 'dueDate', value: '9月12日', confidence: 0.91 },
      { key: 'promise', value: '「这周走完流程」', confidence: 0.78 },
      { key: 'blocker', value: '对方说在走流程，已 5 天没下文', confidence: 0.85 }
    ], 'image_ocr');
    expect(capture.valid).toBe(true);
    expect(capture.low_conf_fields).toEqual(['promise']);
    expect(amountToBucket('8600')).toBe('2k-1w');
    expect(overdueToBucket(18)).toBe('8-30');
    expect(inferBlocker('对方说在走流程')).toBe('走流程');

    const input: DecisionInput = {
      local_case: {
        amount_bucket: '2k-1w', term_bucket: '14-30d', overdue_bucket: '8-30',
        blocker_code: '走流程', overdue_days: 18
      },
      local_client: { relation_capital_tier: 'mid', client_type_coarse: '小微' }
    };
    const d = decide(input);
    expect(d.recommend_timing).toBe('wait3');
    expect(d.tone_cap).toBe(1);
    expect(d.evidence).toContain('RULE:promise_window');
    expect(d.timing_compare.map((c) => c.choice)).toEqual(['now', 'wait3']);
    expect(d.timing_compare[1]!.relation_cost).toBeLessThan(d.timing_compare[0]!.relation_cost);
    expect(d.timing_compare[0]!.source_tag).toBe('provisional_prior');

    const variant = d.tone_variants[1]!;
    const rendered = renderTone(variant, {
      client: '林老师', amount: '¥8,600', delivery: '品牌视觉方案终稿',
      due_date: '9/12', overdue_days: 18, promise_text: '这周走完流程'
    });
    expect(rendered.text).toContain('林老师好');
    expect(rendered.text).toContain('¥8,600');
    expect(rendered.over_cap).toBe(false);
    expect(d.tone_variants[2]!.over_cap).toBe(true);
    expect(checkRedline(rendered.text).pass).toBe(false); // 本机文案含实体，禁止进入社区域
  });

  it('无回应 + 逾期较久 → now；验收未过 → now', () => {
    const base: DecisionInput = {
      local_case: { amount_bucket: '1w-5w', term_bucket: '31-60d', overdue_bucket: '31-90', blocker_code: '无回应' },
      local_client: { relation_capital_tier: 'high', client_type_coarse: '企业' }
    };
    expect(decide(base).recommend_timing).toBe('now');
    expect(decide({ ...base, local_case: { ...base.local_case, blocker_code: '验收未过', overdue_bucket: '0-7' } }).recommend_timing).toBe('now');
  });

  it('全部 6×3 文案模板无未解析占位符且机检社区红线通过', () => {
    for (const [blocker, levels] of Object.entries(DEFAULT_RULESET.tones.templates)) {
      for (const [level, tpl] of Object.entries(levels)) {
        const rendered = renderTone({
          tone_level: Number(level) as 0 | 1 | 2, name: '', tag: '', relation_cost: 1,
          body_template: tpl.body, reading_preview: tpl.reading_preview, feel: tpl.feel,
          over_cap: false, source_tag: 'ruleset'
        }, { client: 'X', amount: 'Y', delivery: 'Z', due_date: 'W', overdue_days: 10 });
        expect(rendered.text, `${blocker}/${level}`).not.toMatch(/\{[a-z_]+\}/);
        expect(checkRedline(tpl.body).pass, `${blocker}/${level} redline`).toBe(true);
      }
    }
  });

  it('闭环投影：双闸门与白名单输出', () => {
    const res = buildAggCandidate({
      event_id: 'e1', monthly_salt: 'salt-2026-12', uid: 'uid-1', first_due_month: '2026-09',
      emitted_at: '2026-12-01T00:00:00Z', paid_at: '2026-12-06T00:00:00Z',
      result_code: 'paid', opted_in: true, uploaded_at: '2026-12-06T00:00:00Z',
      amount_bucket: '2k-1w', term_bucket: '14-30d', client_type_coarse: '小微',
      overdue_bucket: '8-30', blocker_code: '走流程', timing_choice: 'wait3', tone_level: 1,
      action_params: 'with_payment_link', used_pattern_ids: ['p-021'], relation_damage_score: 1
    });
    expect(res.ok).toBe(true);
    expect(res.candidate?.days_to_pay).toBe(5);
    expect(res.candidate?.outcome_code).toBe('paid');
    expect(JSON.stringify(res.candidate)).not.toContain('林老师');
    expect(JSON.stringify(res.candidate)).not.toContain('8600');
  });
});
