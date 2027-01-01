export type BlockerCode = '走流程' | '最近忙' | '承诺又拖' | '验收未过' | '无回应' | '其他';
export type AmountBucket = '<2k' | '2k-1w' | '1w-5w' | '>5w';
export type TermBucket = '<14d' | '14-30d' | '31-60d' | '>60d';
export type OverdueBucket = '0-7' | '8-30' | '31-90' | '90+';
export type ClientTypeCoarse = '个人' | '小微' | '企业';
export type RelationCapitalTier = 'low' | 'mid' | 'high';
export type TimingChoice = 'wait3' | 'now';
export type ToneLevel = 0 | 1 | 2;
export type ResultCode = 'paid' | 'unpaid_escalated' | 'still_open';
export type OutcomeCode = 'paid' | 'unpaid_escalated' | 'right_censored';
export type ActionParam = 'with_payment_link' | 'with_receipt' | 'no_link';
export type SummaryFieldKey = 'client' | 'amount' | 'delivery' | 'dueDate' | 'promise' | 'blocker';
export type TrackState = '待判断' | '已生成' | '已发出' | '已承诺' | '闭环';

export interface SummaryField {
  key: SummaryFieldKey;
  label: string;
  value: string;
  confidence: number;
  user_confirmed?: boolean;
}

export interface CaptureResult {
  source_channel: 'image_ocr' | 'text_paste' | 'quick' | 'archive' | 'payment_link';
  fields: SummaryField[];
  low_conf_fields: SummaryFieldKey[];
  valid: boolean;
  errors: string[];
}

export interface LocalClientInput {
  relation_capital_tier: RelationCapitalTier;
  client_type_coarse: ClientTypeCoarse;
}

export interface LocalCaseInput {
  amount_bucket: AmountBucket;
  term_bucket: TermBucket;
  overdue_bucket: OverdueBucket;
  blocker_code: BlockerCode;
  first_due_month?: string;
  overdue_days?: number;
}

export interface DecisionInput {
  local_case: LocalCaseInput;
  local_client: LocalClientInput;
  personal_closed_cases?: number;
  personal_relation_cost_avg?: number;
  baseline?: BaselineLookupInput | null;
}

export interface TimingCompare {
  choice: TimingChoice;
  km_7d_range: [number, number];
  relation_cost: number;
  n: number;
  source_tag: 'anonymous_baseline' | 'provisional_prior';
  sample_note: string;
}

export interface ToneVariant {
  tone_level: ToneLevel;
  name: string;
  tag: string;
  relation_cost: number;
  body_template: string;
  reading_preview: string;
  feel: string;
  over_cap: boolean;
  source_tag: 'ruleset' | 'community';
}

export interface DecisionResult {
  recommend_timing: TimingChoice;
  reason: string;
  evidence: string[];
  n: number;
  tone_cap: ToneLevel;
  over_cap_warning: string;
  timing_compare: TimingCompare[];
  tone_variants: ToneVariant[];
  reply_playbooks: Array<{ trigger: string; reply: string; source_tag: 'ruleset' | 'community' }>;
  relation_capital_hint: string;
  ruleset_version: string;
  baseline_ref: string;
}

export interface RenderToneInput {
  client: string;
  amount: string;
  delivery: string;
  due_date: string;
  overdue_days: number;
  promise_text?: string;
}

export interface RenderedTone {
  text: string;
  reading_preview: string;
  lines: number;
  over_cap: boolean;
  warning?: string;
}

export interface StateSnapshot {
  state: TrackState;
  emitted_at: string | null;
  promised_date_exact: string | null;
  result_code: ResultCode | null;
  closed_at: string | null;
  broken_links: string[];
  projection_eligible: boolean;
}

export type StateEvent =
  | { type: 'CONFIRM_SUMMARY' }
  | { type: 'MARK_EMITTED'; at: string }
  | { type: 'RECORD_PROMISE'; promised_date_exact: string }
  | { type: 'RECORD_RESULT'; result_code: ResultCode; at: string }
  | { type: 'REOPEN'; at: string };

export interface AggEventCandidate {
  event_id: string;
  case_fingerprint: string;
  contribution_month: string;
  amount_bucket: AmountBucket;
  term_bucket: TermBucket;
  client_type_coarse: ClientTypeCoarse;
  overdue_bucket: OverdueBucket;
  blocker_code: BlockerCode;
  timing_choice: TimingChoice;
  tone_level: ToneLevel;
  action_params: ActionParam;
  used_pattern_ids: string[];
  outcome_code: OutcomeCode;
  days_to_pay: number | null;
  relation_damage_score: number;
  emitted_flag: 1;
  opted_in: 1;
  uploaded_at: string;
}

export interface BaselineLookupInput {
  release_batch: string;
  released_at: string;
  released_month: string;
  blocker_code: BlockerCode;
  overdue_bucket: OverdueBucket;
  dims: string[];
  now: { median_days: number; p25: number | null; p75: number | null; km_7d: number; n: number; relation_cost?: number };
  wait3: { median_days: number; p25: number | null; p75: number | null; km_7d: number; n: number; relation_cost?: number };
  sample_note: string;
}

export interface BaselineRawEvent {
  contribution_month: string;
  amount_bucket: AmountBucket;
  term_bucket: TermBucket;
  blocker_code: BlockerCode;
  overdue_bucket: OverdueBucket;
  days_to_pay: number | null;
  outcome_code: OutcomeCode;
  relation_damage_score: number | null;
}

export interface BaselineSnapshotRecord {
  snapshot_id: string;
  release_batch: string;
  released_at: string;
  dims: string;
  metric_code: string;
  n: number;
  value_rounded: string;
  p25: number | null;
  p75: number | null;
  suppress_flag: number;
  status?: string;
  sample_note: string;
  gate_report: string;
}
