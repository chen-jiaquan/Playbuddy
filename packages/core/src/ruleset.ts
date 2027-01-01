import rawRuleset from './data/ruleset.json' with { type: 'json' };

export interface RedlineRule {
  id: string;
  name: string;
  pattern: string;
  exclude_pattern?: string;
}

export interface Ruleset {
  version: string;
  product: string;
  generated_at: string;
  description: string;
  redlines: {
    no_auto_send: boolean;
    forbidden_fields: string[];
  };
  fields: {
    summary_fields: string[];
    labels: Record<string, string>;
    required: string[];
    low_confidence_threshold: number;
    user_confirmed_confidence: number;
    max_text_length: number;
    max_image_bytes: number;
  };
  buckets: Record<string, string[] | number[]>;
  decision: {
    tone_cap_map: Record<string, number>;
    promise_window_days: number;
    wait3_overdue_buckets: string[];
    wait3_blockers: string[];
    now_blockers: string[];
    now_overdue_buckets: string[];
    priority: string[];
    slow_contraction: {
      description: string;
      weight_per_closed_case: number;
      max_personal_weight: number;
      cold_start_weight: number;
    };
    over_cap_warning: string;
    reason_templates: Record<string, string>;
  };
  cold_start_priors: {
    locked: boolean;
    provisional: boolean;
    baseline_ref: string;
    source_document: string;
    sample_note: string;
    unit: string;
    note: string;
    rows: Array<{
      blocker_code: string;
      overdue_bucket: string;
      now: { km_7d_range: [number, number]; relation_cost: number; n: number };
      wait3: { km_7d_range: [number, number]; relation_cost: number; n: number };
    }>;
  };
  tones: {
    levels: Array<{ level: number; name: string; tag: string; relation_cost: number }>;
    placeholders: string[];
    templates: Record<string, Record<string, { body: string; reading_preview: string; feel: string }>>;
    reply_playbooks: Array<{ trigger: string; reply: string }>;
  };
  redline_checks: RedlineRule[];
  projection_whitelist: string[];
  baseline_gate: {
    min_n_single: number;
    min_n_two_dims: number;
    max_dims: number;
    lag_days: number;
    rounding: { days: number; percent: number };
    cap_days: number;
    refresh: string;
    suppression: string;
    forbidden: string[];
    presentation: string[];
  };
  state_machine: {
    tracks: string[];
    broken_links: Array<{ id: string; code: string; state: string; detect: string; remedy: string }>;
    closing_results: string[];
    silence_is_open: boolean;
  };
  idempotency_ttl_seconds: number;
  parse_ttl_seconds: number;
}

export const RULES_VERSION: string = rawRuleset.version;
export const DEFAULT_RULESET = rawRuleset as unknown as Ruleset;

export function loadRuleset(input?: unknown): Ruleset {
  const candidate = (input ?? DEFAULT_RULESET) as Ruleset;
  if (!candidate || typeof candidate.version !== 'string') {
    throw new Error('INVALID_RULESET: version is required');
  }
  if (!Array.isArray(candidate.redline_checks) || candidate.redline_checks.length === 0) {
    throw new Error('INVALID_RULESET: redline_checks is required');
  }
  if (!Array.isArray(candidate.projection_whitelist) || candidate.projection_whitelist.length === 0) {
    throw new Error('INVALID_RULESET: projection_whitelist is required');
  }
  if (candidate.redlines?.no_auto_send !== true) {
    throw new Error('INVALID_RULESET: no_auto_send must be true');
  }
  for (const rule of candidate.redline_checks) {
    new RegExp(rule.pattern);
    if (rule.exclude_pattern) new RegExp(rule.exclude_pattern);
  }
  return candidate;
}
