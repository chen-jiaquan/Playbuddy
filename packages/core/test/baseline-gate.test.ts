import { describe, expect, it } from 'vitest';
import {
  checkBaselineDisplay, computeBaselineBatch, formatRounded, kmCumulative,
  percentileDays, roundToStep, type BaselineRawEvent
} from '../src/index.js';

function makeEvents(n: number, month = '2026-08'): BaselineRawEvent[] {
  return Array.from({ length: n }, (_, i) => ({
    contribution_month: month,
    amount_bucket: '2k-1w',
    term_bucket: '14-30d',
    blocker_code: '走流程',
    overdue_bucket: i % 2 === 0 ? '0-7' : '8-30',
    days_to_pay: i % 3 === 0 ? null : (i % 20) + 1,
    outcome_code: i % 3 === 0 ? 'right_censored' : 'paid',
    relation_damage_score: (i % 5) + 1
  }));
}

describe('匿名聚合与发布闸门', () => {
  it('KM 与分位数、取整口径正确', () => {
    expect(kmCumulative(makeEvents(10), 7)).toBeCloseTo(0.4, 5);
    expect(percentileDays(makeEvents(10), 0.5)).toBe(5);
    expect(roundToStep(63, 5)).toBe(65);
    expect(formatRounded('km_7d', 0.634)).toBe('65%');
    expect(formatRounded('median_days', 180)).toBe('90');
  });

  it('滞后不足 30 天批任务拒绝发布', () => {
    const r = computeBaselineBatch(makeEvents(40), '2026-09', '2026-09-10');
    expect(r.publishable).toBe(false);
    expect(r.gate_report.find((g) => g.gate === 'lag_30d')?.pass).toBe(false);
  });

  it('n>=20 单维、n>=30 两维与互补抑制生效', () => {
    const r = computeBaselineBatch(makeEvents(80), '2026-09', '2026-09-10'.replace('2026-09-10', '2026-10-01'));
    expect(r.publishable).toBe(true);
    expect(r.snapshots.length).toBeGreaterThan(0);
    expect(r.snapshots.every((s) => s.n >= 20)).toBe(true);
    expect(r.suppressed.some((s) => s.includes('complementary_suppression'))).toBe(true);
    expect(r.snapshots.every((s) => s.sample_note.includes('匿名聚合'))).toBe(true);
  });

  it('展示闸门拒绝下钻与样本不足', () => {
    const base = { dims: ['blocker_code'], lag_days: 30, suppress_flag: 0,
      release_batch: 'B1', released_at: '2026-10-01', sample_note: '匿名聚合' };
    expect(checkBaselineDisplay({ ...base, n: 20 }).pass).toBe(true);
    expect(checkBaselineDisplay({ ...base, n: 19 }).failed_gates).toContain('MIN_N');
    expect(checkBaselineDisplay({ ...base, n: 35, dims: ['blocker_code', 'overdue_bucket', 'city'] }).failed_gates).toContain('MAX_DIMS');
    expect(checkBaselineDisplay({ ...base, n: 35, dims: ['custom'] }).failed_gates).toContain('FORBIDDEN_DIMS');
  });
});
