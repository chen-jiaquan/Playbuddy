// HarmonyOS NEXT 零 I/O 领域内核（P4-02），与 @paybuddy/core v1.0.0 共用 golden-vectors.json。
import { deriveCaseFingerprint, derivePseudonymId, hmacSha256Hex, sha256Hex } from './Crypto';

export class DecisionOutput {
  recommend_timing: string = '';
  tone_cap: number = 0;
  evidence: string[] = [];
  choices: string[] = [];
  ruleset_version: string = '1.0.0';
  baseline_ref: string = 'G1-PROVISIONAL-2026-11';
}

export class PayBuddyCore {
  static readonly RULESET_VERSION = '1.0.0';
  static readonly BASELINE_REF = 'G1-PROVISIONAL-2026-11';
  static readonly OVER_CAP_WARNING = '这一档超出该客户关系资本上限，发出后关系损伤风险明显升高。';
  static readonly WAIT3_BLOCKERS: string[] = ['走流程', '最近忙', '承诺又拖'];
  static readonly NOW_BLOCKERS: string[] = ['验收未过', '无回应'];
  static readonly WAIT3_OVERDUE: string[] = ['0-7', '8-30'];
  static readonly NOW_OVERDUE: string[] = ['31-90', '90+'];
  static readonly TONE_CAP: Record<string, number> = { low: 0, mid: 1, high: 2 };
  static readonly PROJECTION_WHITELIST: string[] = [
    'event_id', 'case_fingerprint', 'contribution_month', 'first_due_month', 'amount_bucket',
    'term_bucket', 'overdue_bucket', 'blocker_code', 'client_type_coarse', 'timing_choice',
    'tone_level', 'action_params', 'used_pattern_ids', 'relation_damage_score', 'days_to_pay',
    'outcome_code', 'emitted_flag', 'opted_in', 'uploaded_at'
  ];
  static readonly FORBIDDEN_KEYS: string[] = [
    'client', 'client_name', 'amount', 'amount_exact', 'delivery', 'delivery_text',
    'due_date', 'due_date_exact', 'promise', 'promise_text', 'rendered_text', 'message',
    'image', 'screenshot', 'chat_record', 'uid', 'openid', 'phone'
  ];
  static readonly REDLINE_PATTERNS: RegExp[] = [
    /欠款人|老赖|黑名单|避雷/, /律师函|起诉|法院|法务介入/, /再不付|最后通牒|后果自负/,
    /曝光|朋友圈|群发/, /\d{4}[-/年]\d{1,2}[-/月]\d{1,2}/, /[¥￥]\s*\d/
  ];

  static sha256Hex(input: string): string { return sha256Hex(input); }
  static hmacSha256Hex(key: string, input: string): string { return hmacSha256Hex(key, input); }
  static derivePseudonymId(salt: string, uid: string): string { return derivePseudonymId(salt, uid); }
  static deriveCaseFingerprint(salt: string, pseudo: string, month: string, bucket: string): string {
    return deriveCaseFingerprint(salt, pseudo, month, bucket);
  }

  static amountToBucket(raw: string): string {
    const m = raw.match(/(\d[\d,]*(?:\.\d+)?)/);
    if (!m) return '未知';
    const digits = Number(m[1].replace(/,/g, ''));
    const yuan = raw.includes('万') ? digits * 10000 : digits;
    if (yuan < 2000) return '<2k';
    if (yuan < 10000) return '2k-1w';
    if (yuan < 50000) return '1w-5w';
    return '>5w';
  }

  static overdueToBucket(days: number): string {
    if (days <= 7) return '0-7';
    if (days <= 30) return '8-30';
    if (days <= 90) return '31-90';
    return '90+';
  }

  static inferBlocker(text: string): string {
    if (/走流程|流程|审批|财务/.test(text)) return '走流程';
    if (/验收|没过|不合格|修改/.test(text)) return '验收未过';
    if (/承诺|又拖|下周|再等等|尽快|说过/.test(text)) return '承诺又拖';
    if (/忙|出差|开会|没空/.test(text)) return '最近忙';
    if (/无回应|已读不回|没回|不回/.test(text)) return '无回应';
    return '其他';
  }

  static toneCapFor(tier: string): number {
    const cap = PayBuddyCore.TONE_CAP[tier];
    if (cap === undefined) throw new Error(`INVALID_RELATION_TIER:${tier}`);
    return cap;
  }

  static pickTiming(blocker: string, overdueBucket: string): string[] {
    if (blocker === '无回应' && !PayBuddyCore.WAIT3_OVERDUE.includes(overdueBucket)) return ['now', 'no_response_escalate'];
    if (PayBuddyCore.NOW_BLOCKERS.includes(blocker)) return ['now', 'acceptance_dispute'];
    if (PayBuddyCore.WAIT3_BLOCKERS.includes(blocker) && PayBuddyCore.WAIT3_OVERDUE.includes(overdueBucket)) {
      return ['wait3', 'promise_window'];
    }
    if (PayBuddyCore.NOW_OVERDUE.includes(overdueBucket)) return ['now', 'overdue_threshold'];
    return ['wait3', 'default_wait3'];
  }

  static decide(blocker: string, overdueBucket: string, tier: string): DecisionOutput {
    const picked = PayBuddyCore.pickTiming(blocker, overdueBucket);
    const out = new DecisionOutput();
    out.recommend_timing = picked[0];
    out.tone_cap = PayBuddyCore.toneCapFor(tier);
    out.evidence = [
      `RULE:${picked[1]}`, `BLOCKER:${blocker}`, `OVERDUE:${overdueBucket}`,
      `CAPITAL_TIER:${tier}`, `PRIOR:${PayBuddyCore.BASELINE_REF}`, `RULESET:${PayBuddyCore.RULESET_VERSION}`
    ];
    out.choices = ['now', 'wait3'];
    return out;
  }

  static checkRedline(text: string): boolean {
    return !PayBuddyCore.REDLINE_PATTERNS.some((p: RegExp) => p.test(text));
  }

  static findForbiddenFields(payload: Record<string, Object>): string[] {
    return Object.keys(payload).filter((k: string) =>
      PayBuddyCore.FORBIDDEN_KEYS.includes(k) || k.startsWith('local_')
    ).sort();
  }

  static validateProjectionPayload(payload: Record<string, Object>): boolean {
    return Object.keys(payload).every((k: string) => PayBuddyCore.PROJECTION_WHITELIST.includes(k)) &&
      payload['opted_in'] === 1 && payload['emitted_flag'] === 1 &&
      (payload['outcome_code'] === 'paid' || payload['outcome_code'] === 'unpaid_escalated') &&
      PayBuddyCore.findForbiddenFields(payload).length === 0;
  }

  static deriveState(emitted: boolean, promiseDate: string | null, resultCode: string | null): string {
    if (resultCode === 'paid' || resultCode === 'unpaid_escalated') return 'closed';
    if (resultCode === 'still_open') return 'still_open';
    if (promiseDate !== null) return 'promised';
    return emitted ? 'emitted' : 'generated';
  }

  static detectBrokenLinks(emitted: boolean, promiseDate: string | null, resultCode: string | null, today: string): string[] {
    const links: string[] = [];
    if (!emitted && promiseDate !== null && resultCode === null) links.push('BL1');
    if (emitted && promiseDate === null && resultCode === null) links.push('BL2');
    if (promiseDate !== null && promiseDate < today && resultCode === null) links.push('BL3');
    return links;
  }
}
