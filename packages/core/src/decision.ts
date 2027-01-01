import { DEFAULT_RULESET, type Ruleset } from './ruleset.js';
import type {
  DecisionInput, DecisionResult, RenderToneInput, RenderedTone,
  TimingChoice, TimingCompare, ToneLevel, ToneVariant
} from './types.js';

export interface PriorRow {
  now: { km_7d_range: [number, number]; relation_cost: number; n: number };
  wait3: { km_7d_range: [number, number]; relation_cost: number; n: number };
  source_tag: 'anonymous_baseline' | 'provisional_prior';
  sample_note: string;
  baseline_ref: string;
}

const RELATION_CAPITAL_HINTS: Record<string, string> = {
  low: '历史合作中关系余量偏紧，建议不超过「轻提醒」；选高档会给出显式风险提示。',
  mid: '关系资本中上，建议不超过「事务重申」；选高档会给出显式风险提示但不禁止。',
  high: '关系资本充足，可按事实分寸选择，仍建议避免带追责感的措辞。'
};

export function toneCapFor(tier: string, ruleset: Ruleset = DEFAULT_RULESET): ToneLevel {
  const cap = ruleset.decision.tone_cap_map[tier];
  if (cap === undefined || cap < 0 || cap > 2) throw new Error(`INVALID_RELATION_TIER:${tier}`);
  return cap as ToneLevel;
}

export function pickTiming(input: DecisionInput, ruleset: Ruleset = DEFAULT_RULESET): { timing: TimingChoice; rule: string } {
  const { blocker_code, overdue_bucket } = input.local_case;
  const d = ruleset.decision;
  if (blocker_code === '无回应' && !d.wait3_overdue_buckets.includes(overdue_bucket)) {
    return { timing: 'now', rule: 'no_response_escalate' };
  }
  if (d.now_blockers.includes(blocker_code)) {
    return { timing: 'now', rule: 'acceptance_dispute' };
  }
  if (d.wait3_blockers.includes(blocker_code) && d.wait3_overdue_buckets.includes(overdue_bucket)) {
    return { timing: 'wait3', rule: 'promise_window' };
  }
  if (d.now_overdue_buckets.includes(overdue_bucket)) {
    return { timing: 'now', rule: 'overdue_threshold' };
  }
  return { timing: 'wait3', rule: 'default_wait3' };
}

/** 个人回款结果只做缓慢收缩，不做在线重拟合 */
export function slowContraction(
  priorCost: number,
  personalCostAvg: number,
  closedCases: number,
  ruleset: Ruleset = DEFAULT_RULESET
): number {
  const cfg = ruleset.decision.slow_contraction;
  const weight = Math.min(cfg.max_personal_weight, Math.max(0, closedCases) * cfg.weight_per_closed_case);
  return Math.round((priorCost * (1 - weight) + personalCostAvg * weight) * 10) / 10;
}

export function lookupPrior(input: DecisionInput, ruleset: Ruleset = DEFAULT_RULESET): PriorRow {
  const { blocker_code, overdue_bucket } = input.local_case;
  if (input.baseline) {
    const b = input.baseline;
    const km = (choice: 'now' | 'wait3') => b[choice];
    return {
      now: {
        km_7d_range: [Math.round(km('now').km_7d * 20) / 20, Math.round(km('now').km_7d * 20) / 20],
        relation_cost: km('now').relation_cost ?? 2,
        n: km('now').n
      },
      wait3: {
        km_7d_range: [Math.round(km('wait3').km_7d * 20) / 20, Math.round(km('wait3').km_7d * 20) / 20],
        relation_cost: km('wait3').relation_cost ?? 2,
        n: km('wait3').n
      },
      source_tag: 'anonymous_baseline',
      sample_note: `匿名聚合 · ${b.release_batch} · 以「笔」为单位 · ${b.sample_note}`,
      baseline_ref: b.release_batch
    };
  }
  const row = ruleset.cold_start_priors.rows.find(
    (r) => r.blocker_code === blocker_code && r.overdue_bucket === overdue_bucket
  ) ?? ruleset.cold_start_priors.rows.find((r) => r.blocker_code === '其他' && r.overdue_bucket === overdue_bucket)
    ?? ruleset.cold_start_priors.rows[0];
  if (!row) throw new Error('PRIOR_ROW_MISSING');
  const decimals = (v: number) => Math.round(v * 20) / 20;
  return {
    now: { km_7d_range: [decimals(row.now.km_7d_range[0]), decimals(row.now.km_7d_range[1])], relation_cost: row.now.relation_cost, n: row.now.n },
    wait3: { km_7d_range: [decimals(row.wait3.km_7d_range[0]), decimals(row.wait3.km_7d_range[1])], relation_cost: row.wait3.relation_cost, n: row.wait3.n },
    source_tag: 'provisional_prior',
    sample_note: ruleset.cold_start_priors.sample_note,
    baseline_ref: ruleset.cold_start_priors.baseline_ref
  };
}

export function decide(input: DecisionInput, ruleset: Ruleset = DEFAULT_RULESET): DecisionResult {
  const { timing, rule } = pickTiming(input, ruleset);
  const prior = lookupPrior(input, ruleset);
  const tone_cap = toneCapFor(input.local_client.relation_capital_tier, ruleset);

  const compare: TimingCompare[] = (['now', 'wait3'] as TimingChoice[]).map((choice) => {
    const raw = prior[choice];
    let relationCost = raw.relation_cost;
    if (input.personal_relation_cost_avg !== undefined && input.personal_closed_cases) {
      relationCost = slowContraction(
        raw.relation_cost, input.personal_relation_cost_avg, input.personal_closed_cases, ruleset
      );
    }
    return {
      choice,
      km_7d_range: raw.km_7d_range,
      relation_cost: relationCost,
      n: raw.n,
      source_tag: prior.source_tag,
      sample_note: prior.sample_note
    };
  });

  const toneTemplates = ruleset.tones.templates[input.local_case.blocker_code] ?? ruleset.tones.templates['其他']!;
  const tone_variants: ToneVariant[] = ruleset.tones.levels.map((level) => {
    const tpl = toneTemplates[String(level.level)] ?? toneTemplates['1']!;
    return {
      tone_level: level.level as ToneLevel,
      name: level.name,
      tag: level.tag,
      relation_cost: level.relation_cost,
      body_template: tpl.body,
      reading_preview: tpl.reading_preview,
      feel: tpl.feel,
      over_cap: level.level > tone_cap,
      source_tag: 'ruleset'
    };
  });

  const evidence = [
    `RULE:${rule}`,
    `BLOCKER:${input.local_case.blocker_code}`,
    `OVERDUE:${input.local_case.overdue_bucket}`,
    `CAPITAL_TIER:${input.local_client.relation_capital_tier}`,
    `PRIOR:${prior.baseline_ref}`,
    `RULESET:${ruleset.version}`
  ];

  return {
    recommend_timing: timing,
    reason: ruleset.decision.reason_templates[rule] ?? ruleset.decision.reason_templates.default_wait3!,
    evidence,
    n: Math.min(prior.now.n, prior.wait3.n),
    tone_cap,
    over_cap_warning: ruleset.decision.over_cap_warning,
    timing_compare: compare,
    tone_variants,
    reply_playbooks: ruleset.tones.reply_playbooks.map((p) => ({ ...p, source_tag: 'ruleset' })),
    relation_capital_hint: RELATION_CAPITAL_HINTS[input.local_client.relation_capital_tier] ?? '',
    ruleset_version: ruleset.version,
    baseline_ref: prior.baseline_ref
  };
}

/** ToneRenderer：占位符仅在本机内存渲染，出口唯一为 ClipboardPort.writeText */
export function renderTone(
  variant: ToneVariant,
  input: RenderToneInput,
  ruleset: Ruleset = DEFAULT_RULESET
): RenderedTone {
  const promise = input.promise_text?.trim() || '会尽快安排';
  let text = variant.body_template
    .replace(/\{client\}/g, input.client)
    .replace(/\{amount\}/g, input.amount)
    .replace(/\{delivery\}/g, input.delivery)
    .replace(/\{due_date\}/g, input.due_date)
    .replace(/\{overdue_days\}/g, String(input.overdue_days))
    .replace(/\{promise_text\}/g, promise);
  const leftover = text.match(/\{[a-z_]+\}/g);
  if (leftover) throw new Error(`UNRESOLVED_PLACEHOLDER:${leftover.join(',')}`);
  text = text.replace(/\r/g, '').trim();
  return {
    text,
    reading_preview: variant.reading_preview,
    lines: text.split('\n').length,
    over_cap: variant.over_cap,
    warning: variant.over_cap ? ruleset.decision.over_cap_warning : undefined
  };
}
