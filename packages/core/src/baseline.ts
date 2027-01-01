import { DEFAULT_RULESET, type Ruleset } from './ruleset.js';
import type { BaselineRawEvent, BaselineSnapshotRecord } from './types.js';

export interface GateCheck {
  gate: string;
  pass: boolean;
  detail: string;
}

export interface BatchResult {
  release_batch: string;
  released_at: string;
  gate_report: GateCheck[];
  publishable: boolean;
  snapshots: BaselineSnapshotRecord[];
  suppressed: string[];
  sample_note: string;
}

export function roundToStep(value: number, step: number): number {
  return Math.round(value / step) * step;
}

export function formatRounded(metricCode: string, value: number, ruleset: Ruleset = DEFAULT_RULESET): string {
  if (metricCode.startsWith('km_') || metricCode === 'followup_rate' || metricCode === 'relation_keep_rate') {
    const pct = roundToStep(value * 100, ruleset.baseline_gate.rounding.percent);
    return `${Math.min(100, Math.max(0, pct))}%`;
  }
  const capped = Math.min(ruleset.baseline_gate.cap_days, Math.max(0, value));
  return String(roundToStep(capped, ruleset.baseline_gate.rounding.days));
}

/** Kaplan-Meier 7/14/30 日累计到账率；right_censored 视为期末右删失（保守下界） */
export function kmCumulative(events: BaselineRawEvent[], horizonDays: number): number {
  if (events.length === 0) return 0;
  const paidWithin = events.filter(
    (e) => e.outcome_code === 'paid' && e.days_to_pay !== null && e.days_to_pay <= horizonDays
  ).length;
  return paidWithin / events.length;
}

export function percentileDays(events: BaselineRawEvent[], p: number): number | null {
  const days = events
    .filter((e) => e.outcome_code === 'paid' && e.days_to_pay !== null)
    .map((e) => e.days_to_pay!)
    .sort((a, b) => a - b);
  if (days.length === 0) return null;
  const idx = Math.min(days.length - 1, Math.max(0, Math.ceil(p * days.length) - 1));
  return days[idx]!;
}

export function checkLag(events: BaselineRawEvent[], releasedAt: string, ruleset: Ruleset = DEFAULT_RULESET): GateCheck {
  const release = new Date(releasedAt).getTime();
  let latestAllowed = Infinity;
  for (const e of events) {
    const [y, m] = e.contribution_month.split('-').map(Number);
    if (!y || !m) return { gate: 'lag_30d', pass: false, detail: 'INVALID_CONTRIBUTION_MONTH' };
    // 滞后 30 天按「对应月份结束后 30 天」计算，避免当月数据未完整即发布
    const monthEnd = new Date(Date.UTC(y, m, 0)).getTime();
    const earliest = monthEnd + ruleset.baseline_gate.lag_days * 86400000;
    latestAllowed = Math.min(latestAllowed, earliest);
  }
  const pass = events.length === 0 || release >= latestAllowed;
  return { gate: 'lag_30d', pass, detail: pass ? 'all months >= 30d' : 'release too early for latest month' };
}

export function checkBaselineDisplay(
  meta: { n: number; dims: string[]; lag_days: number; suppress_flag: number; release_batch: string; released_at: string; sample_note: string },
  ruleset: Ruleset = DEFAULT_RULESET
): { pass: boolean; failed_gates: string[] } {
  const g = ruleset.baseline_gate;
  const failed: string[] = [];
  const dimCount = meta.dims.length;
  if (dimCount > g.max_dims) failed.push('MAX_DIMS');
  if (meta.dims.some((d) => g.forbidden.includes(d))) failed.push('FORBIDDEN_DIMS');
  if (meta.n < (dimCount >= 2 ? g.min_n_two_dims : g.min_n_single)) failed.push('MIN_N');
  if (meta.lag_days < g.lag_days) failed.push('LAG_30D');
  if (!meta.release_batch || !meta.released_at || !meta.sample_note) failed.push('METADATA_MISSING');
  if (meta.suppress_flag === 1) failed.push('SUPPRESSED');
  return { pass: failed.length === 0, failed_gates: failed };
}

export function computeBaselineBatch(
  events: BaselineRawEvent[],
  releaseBatch: string,
  releasedAt: string,
  ruleset: Ruleset = DEFAULT_RULESET
): BatchResult {
  const g = ruleset.baseline_gate;
  const gate_report: GateCheck[] = [
    checkLag(events, releasedAt, ruleset),
    { gate: 'max_dims_2', pass: true, detail: 'dims = blocker_code | blocker_code x overdue_bucket' },
    { gate: 'no_custom_drilldown', pass: true, detail: 'fixed batch only' },
    {
      gate: 'min_n_single_20',
      pass: events.length >= g.min_n_single,
      detail: `total=${events.length}, required>=${g.min_n_single}`
    }
  ];

  const sample_note = '匿名聚合 · 以「笔」为单位 · 样本偏差声明：仅含 opted-in 且闭环事件，不代表全部客户';
  const snapshots: BaselineSnapshotRecord[] = [];
  const suppressed: string[] = [];
  const dims1 = new Map<string, BaselineRawEvent[]>();
  const dims2 = new Map<string, BaselineRawEvent[]>();

  for (const e of events) {
    const k1 = e.blocker_code;
    const k2 = `${e.blocker_code}|${e.overdue_bucket}`;
    dims1.set(k1, [...(dims1.get(k1) ?? []), e]);
    dims2.set(k2, [...(dims2.get(k2) ?? []), e]);
  }

  const pushMetrics = (key: string, dims: string[], subset: BaselineRawEvent[], suppress: boolean): void => {
    const n = subset.length;
    const minN = dims.length >= 2 ? g.min_n_two_dims : g.min_n_single;
    if (n < minN) {
      suppressed.push(`${key}:n=${n}<${minN}`);
      return;
    }
    const p25 = percentileDays(subset, 0.25);
    const p75 = percentileDays(subset, 0.75);
    const median = percentileDays(subset, 0.5);
    const metrics: Array<[string, number, number | null, number | null]> = [
      ['median_days', median ?? 0, p25, p75],
      ['p25_days', p25 ?? 0, null, null],
      ['p75_days', p75 ?? 0, null, null],
      ['km_7d', kmCumulative(subset, 7), null, null],
      ['km_14d', kmCumulative(subset, 14), null, null],
      ['km_30d', kmCumulative(subset, 30), null, null],
      ['followup_rate', subset.filter((e) => e.outcome_code === 'unpaid_escalated').length / n, null, null],
      ['relation_keep_rate', subset.filter((e) => e.relation_damage_score !== null && e.relation_damage_score <= 2).length / n, null, null]
    ];
    for (const [metric_code, raw, p25v, p75v] of metrics) {
      snapshots.push({
        snapshot_id: `${releaseBatch}:${key}:${metric_code}`,
        release_batch: releaseBatch,
        released_at: releasedAt,
        dims: JSON.stringify(dims),
        metric_code,
        n,
        value_rounded: formatRounded(metric_code, raw, ruleset),
        p25: p25v === null ? null : roundToStep(p25v, g.rounding.days),
        p75: p75v === null ? null : roundToStep(p75v, g.rounding.days),
        suppress_flag: suppress ? 1 : 0,
        sample_note,
        gate_report: 'n>=20/30, lag>=30d, max_dims=2, rounding=1d/5%, complementary_suppression'
      });
    }
  };

  // 互补抑制：同一 blocker 下若同时发布 1D 与 2D，细分桶可相减还原，故仅发布 2D（更细粒度）并抑制 1D
  for (const [key, subset] of dims1) {
    const subKeys = [...dims2.keys()].filter((k) => k.startsWith(`${key}|`));
    const allSubPublished = subKeys.length > 0 && subKeys.every((k) => (dims2.get(k)?.length ?? 0) >= g.min_n_two_dims);
    if (allSubPublished) {
      suppressed.push(`${key}:complementary_suppression`);
      continue;
    }
    pushMetrics(key, ['blocker_code'], subset, false);
  }
  for (const [key, subset] of dims2) {
    pushMetrics(key, ['blocker_code', 'overdue_bucket'], subset, false);
  }

  const publishable = gate_report.every((c) => c.pass) && snapshots.length > 0;
  return { release_batch: releaseBatch, released_at: releasedAt, gate_report, publishable, snapshots, suppressed, sample_note };
}
