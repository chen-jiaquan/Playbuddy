import { describe, expect, it } from 'vitest';
import {
  applyEvent, buildAggCandidate, checkRedline, deriveState, findForbiddenFields,
  scanNoAutoSend, validateProjectionPayload, DEFAULT_RULESET
} from '../src/index.js';

describe('R1–R6 红线机检', () => {
  it('命中 6 类禁止信息', () => {
    const cases: Array<[string, string]> = [
      ['林老师 / 某某科技', 'R1'],
      ['¥8,600', 'R2'],
      ['9月12日', 'R3'],
      ['聊天截图', 'R4'],
      ['品牌视觉方案', 'R5'],
      ['欠款人名单', 'R6']
    ];
    for (const [text, id] of cases) {
      const r = checkRedline(text);
      expect(r.pass, text).toBe(false);
      expect(r.hits.map((h) => h.id), text).toContain(id);
    }
  });

  it('排除「关系成本 2/5」误报并放行匿名规则句式', () => {
    const ok = '逾期 7 天发第一次轻提醒，文案里不出现催字；关系成本 2/5';
    expect(checkRedline(ok).pass).toBe(true);
  });

  it('出站字段扫描拒绝域一字段与身份标识', () => {
    expect(findForbiddenFields({ amount_bucket: '2k-1w', display_name: '林老师' }, 'agg')).toContain('$.display_name');
    expect(findForbiddenFields({ case_fingerprint: 'abc' }, 'community')).toContain('$.case_fingerprint');
    expect(findForbiddenFields({ used_pattern_ids: ['p-021'] }, 'agg')).toEqual([]);
  });

  it('静态扫描拒绝代发与聊天同步标识符', () => {
    expect(scanNoAutoSend('const auto_send = true;')).toContain('auto_send');
    expect(scanNoAutoSend('const clipboardText = render();')).toEqual([]);
  });
});

describe('状态机与三处断链', () => {
  it('沉默 / 生成未发 / 发了没承诺日 均不闭环', () => {
    let log = applyEvent(
      { emitted_at: null, promised_date_exact: null, result_code: null, closed_at: null },
      { type: 'MARK_EMITTED', at: '2026-12-01T00:00:00Z' }
    );
    let s = deriveState(log);
    expect(s.state).toBe('已发出');
    expect(s.broken_links).toContain('BL2');
    expect(s.projection_eligible).toBe(false);

    log = applyEvent(log, { type: 'RECORD_PROMISE', promised_date_exact: '2026-12-20' });
    expect(deriveState(log).state).toBe('已承诺');
    log = applyEvent(log, { type: 'RECORD_RESULT', result_code: 'paid', at: '2026-12-18T00:00:00Z' });
    s = deriveState(log);
    expect(s.state).toBe('闭环');
    expect(s.projection_eligible).toBe(true);
  });

  it('未发出或沉默不通过投影闸门', () => {
    expect(buildAggCandidate({
      event_id: 'e1', monthly_salt: 's', uid: 'u', first_due_month: '2026-11',
      emitted_at: null, result_code: 'paid', opted_in: true, uploaded_at: '2026-12-01',
      amount_bucket: '<2k', term_bucket: '<14d', client_type_coarse: '个人',
      overdue_bucket: '0-7', blocker_code: '其他', timing_choice: 'now', tone_level: 0,
      action_params: 'no_link', used_pattern_ids: [], relation_damage_score: 1
    }).reject_code).toBe('GATE_NOT_EMITTED');
  });

  it('服务端拒绝未知字段与非法枚举', () => {
    const valid = {
      event_id: 'e1', case_fingerprint: 'a'.repeat(64), contribution_month: '2026-11',
      amount_bucket: '<2k', term_bucket: '<14d', client_type_coarse: '个人',
      overdue_bucket: '0-7', blocker_code: '其他', timing_choice: 'now', tone_level: 0,
      action_params: 'no_link', used_pattern_ids: [], outcome_code: 'right_censored',
      days_to_pay: null, relation_damage_score: 2, emitted_flag: 1, opted_in: 1, uploaded_at: '2026-12-01'
    };
    expect(validateProjectionPayload(valid).ok).toBe(true);
    expect(validateProjectionPayload({ ...valid, display_name: '林老师' }).reject_code).toContain('UNKNOWN_FIELDS');
    expect(validateProjectionPayload({ ...valid, amount_bucket: '999' }).reject_code).toContain('ENUM');
    expect(validateProjectionPayload({ ...valid, outcome_code: 'right_censored', days_to_pay: 3 }).reject_code).toContain('CENSORED_DAYS');
  });
});

describe('基线闸门', () => {
  it('规则包声明 no_auto_send 与白名单版本', () => {
    expect(DEFAULT_RULESET.redlines.no_auto_send).toBe(true);
    expect(DEFAULT_RULESET.baseline_gate.min_n_single).toBe(20);
    expect(DEFAULT_RULESET.baseline_gate.min_n_two_dims).toBe(30);
  });
});
