import { deriveCaseFingerprint, derivePseudonymId } from './crypto.js';
import { findForbiddenFields } from './redline.js';
import { DEFAULT_RULESET, type Ruleset } from './ruleset.js';
import type {
  ActionParam, AggEventCandidate, AmountBucket, BlockerCode, ClientTypeCoarse,
  OutcomeCode, OverdueBucket, ResultCode, TermBucket, TimingChoice, ToneLevel
} from './types.js';

export interface ProjectionResult {
  ok: boolean;
  reject_code?: string;
  candidate?: AggEventCandidate;
}

export interface ProjectionSource {
  event_id: string;
  monthly_salt: string;
  uid: string;
  first_due_month: string;
  emitted_at: string | null;
  paid_at?: string | null;
  result_code: ResultCode | null;
  opted_in: boolean;
  uploaded_at: string;
  amount_bucket: AmountBucket;
  term_bucket: TermBucket;
  client_type_coarse: ClientTypeCoarse;
  overdue_bucket: OverdueBucket;
  blocker_code: BlockerCode;
  timing_choice: TimingChoice;
  tone_level: ToneLevel;
  action_params: ActionParam;
  used_pattern_ids: string[];
  relation_damage_score: number | null;
}

/** 端侧 ProjectionGate：双闸门 + 白名单 + 精确字段分桶，仅输出 agg_event 候选 */
export function buildAggCandidate(src: ProjectionSource, ruleset: Ruleset = DEFAULT_RULESET): ProjectionResult {
  if (!src.emitted_at) return { ok: false, reject_code: 'GATE_NOT_EMITTED' };
  if (src.result_code !== 'paid' && src.result_code !== 'unpaid_escalated') {
    return { ok: false, reject_code: 'GATE_NOT_CLOSED' };
  }
  if (!src.opted_in) return { ok: false, reject_code: 'GATE_NOT_OPTED_IN' };
  if (!/^\d{4}-\d{2}$/.test(src.first_due_month)) return { ok: false, reject_code: 'GATE_INVALID_MONTH' };
  if (!ruleset.projection_whitelist.includes('case_fingerprint')) {
    return { ok: false, reject_code: 'GATE_RULESET_INVALID' };
  }

  const pseudonymId = derivePseudonymId(src.monthly_salt, src.uid);
  const caseFingerprint = deriveCaseFingerprint(
    src.monthly_salt, pseudonymId, src.first_due_month, src.amount_bucket
  );
  const outcomeCode: OutcomeCode = src.result_code === 'paid' ? 'paid' : 'unpaid_escalated';
  let daysToPay: number | null = null;
  if (outcomeCode === 'paid' && src.paid_at) {
    const days = Math.floor((new Date(src.paid_at).getTime() - new Date(src.emitted_at).getTime()) / 86400000);
    daysToPay = Math.max(0, Math.min(90, Number.isFinite(days) ? days : 0));
  }

  const candidate: AggEventCandidate = {
    event_id: src.event_id,
    case_fingerprint: caseFingerprint,
    contribution_month: src.first_due_month,
    amount_bucket: src.amount_bucket,
    term_bucket: src.term_bucket,
    client_type_coarse: src.client_type_coarse,
    overdue_bucket: src.overdue_bucket,
    blocker_code: src.blocker_code,
    timing_choice: src.timing_choice,
    tone_level: src.tone_level,
    action_params: src.action_params,
    used_pattern_ids: src.used_pattern_ids,
    outcome_code: outcomeCode,
    days_to_pay: daysToPay,
    relation_damage_score: src.relation_damage_score ?? 2,
    emitted_flag: 1,
    opted_in: 1,
    uploaded_at: src.uploaded_at
  };

  const serverValidation = validateProjectionPayload(candidate, ruleset);
  if (!serverValidation.ok) return serverValidation;
  return { ok: true, candidate };
}

/** 服务端二次校验：拒绝未知字段、禁用字段、非法枚举与越界值 */
export function validateProjectionPayload(
  payload: unknown,
  ruleset: Ruleset = DEFAULT_RULESET
): ProjectionResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:NOT_OBJECT' };
  }
  const obj = payload as Record<string, unknown>;
  const whitelist = new Set(ruleset.projection_whitelist);
  const unknown = Object.keys(obj).filter((k) => !whitelist.has(k));
  if (unknown.length > 0) return { ok: false, reject_code: `PROJECTION_REJECTED:UNKNOWN_FIELDS:${unknown.join(',')}` };
  const forbidden = findForbiddenFields(obj, 'agg');
  if (forbidden.length > 0) return { ok: false, reject_code: 'PROJECTION_REJECTED:FORBIDDEN_FIELDS' };

  const enumChecks: Array<[string, string[] | number[]]> = [
    ['amount_bucket', ruleset.buckets.amount_bucket!],
    ['term_bucket', ruleset.buckets.term_bucket!],
    ['client_type_coarse', ruleset.buckets.client_type_coarse!],
    ['overdue_bucket', ruleset.buckets.overdue_bucket!],
    ['blocker_code', ruleset.buckets.blocker_code!],
    ['timing_choice', ruleset.buckets.timing!],
    ['tone_level', ruleset.buckets.tone_level!],
    ['action_params', ruleset.buckets.action_params!],
    ['outcome_code', ruleset.buckets.outcome_code!]
  ];
  for (const [key, allowed] of enumChecks) {
    if (!(allowed as Array<string | number>).includes(obj[key] as string | number)) {
      return { ok: false, reject_code: `PROJECTION_REJECTED:ENUM:${key}` };
    }
  }
  if (obj.emitted_flag !== 1 || obj.opted_in !== 1) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:GATE' };
  }
  if (!/^\d{4}-\d{2}$/.test(String(obj.contribution_month))) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:MONTH_FORMAT' };
  }
  if (typeof obj.case_fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(obj.case_fingerprint)) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:FINGERPRINT' };
  }
  if (obj.days_to_pay !== null && obj.days_to_pay !== undefined) {
    const d = obj.days_to_pay;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 90) {
      return { ok: false, reject_code: 'PROJECTION_REJECTED:DAYS_TO_PAY' };
    }
    if (obj.outcome_code !== 'paid') return { ok: false, reject_code: 'PROJECTION_REJECTED:CENSORED_DAYS' };
  } else if (obj.outcome_code === 'paid') {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:MISSING_DAYS' };
  }
  const score = obj.relation_damage_score;
  if (typeof score !== 'number' || !Number.isInteger(score) || score < 1 || score > 5) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:RELATION_SCORE' };
  }
  if (!Array.isArray(obj.used_pattern_ids) || obj.used_pattern_ids.some((x) => typeof x !== 'string' || x.length > 64)) {
    return { ok: false, reject_code: 'PROJECTION_REJECTED:PATTERN_IDS' };
  }
  return { ok: true, candidate: obj as unknown as AggEventCandidate };
}
