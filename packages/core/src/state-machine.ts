import { DEFAULT_RULESET, type Ruleset } from './ruleset.js';
import type { ResultCode, StateEvent, StateSnapshot, TrackState } from './types.js';

export interface DecisionLogLike {
  emitted_at: string | null;
  promised_date_exact: string | null;
  result_code: ResultCode | null;
  closed_at: string | null;
}

export function deriveState(log: DecisionLogLike, ruleset: Ruleset = DEFAULT_RULESET): StateSnapshot {
  const broken_links: string[] = [];
  let state: TrackState = '待判断';
  if (log.emitted_at) state = '已发出';
  if (log.promised_date_exact) state = '已承诺';
  if (log.result_code && ruleset.state_machine.closing_results.includes(log.result_code)) state = '闭环';

  if (log.emitted_at && !log.promised_date_exact && !log.result_code) {
    broken_links.push('BL2'); // 发了没承诺日
  }
  if (log.result_code === 'unpaid_escalated') {
    broken_links.push('BL3'); // 承诺又拖 → 升档重发
  }
  if (!log.emitted_at && log.result_code === null && log.closed_at === null) {
    broken_links.push('BL1'); // 已生成但未发出
  }

  return {
    state,
    emitted_at: log.emitted_at,
    promised_date_exact: log.promised_date_exact,
    result_code: log.result_code,
    closed_at: log.closed_at,
    broken_links,
    projection_eligible: log.emitted_at !== null && log.result_code !== null
      && ruleset.state_machine.closing_results.includes(log.result_code)
  };
}

export function applyEvent(log: DecisionLogLike, event: StateEvent, ruleset: Ruleset = DEFAULT_RULESET): DecisionLogLike {
  const next: DecisionLogLike = { ...log };
  switch (event.type) {
    case 'CONFIRM_SUMMARY':
      break; // 进入「已生成」；日志中 emitted_at 仍为 NULL
    case 'MARK_EMITTED':
      next.emitted_at = event.at;
      break;
    case 'RECORD_PROMISE':
      if (!next.emitted_at) throw new Error('STATE_INVALID: emitted_at required before promise');
      next.promised_date_exact = event.promised_date_exact;
      break;
    case 'RECORD_RESULT':
      if (!next.emitted_at) throw new Error('STATE_INVALID: emitted_at required before result');
      if (!ruleset.state_machine.closing_results.includes(event.result_code)) {
        next.result_code = event.result_code; // still_open 保持未闭环
        next.closed_at = null;
        break;
      }
      next.result_code = event.result_code;
      next.closed_at = event.at;
      break;
    case 'REOPEN':
      next.result_code = null;
      next.closed_at = null;
      next.emitted_at = event.at;
      next.promised_date_exact = null;
      break;
  }
  return next;
}

/** BL1 断链①：生成未发 → 降一档重看 / 换时机 */
export function detectGeneratedNotEmitted(log: DecisionLogLike): boolean {
  return log.emitted_at === null && log.result_code === null && log.closed_at === null;
}

/** BL2 断链②：发了没承诺日（含「尽快」等无具体日期回复） */
export function detectEmittedNoPromiseDate(log: DecisionLogLike): boolean {
  return log.emitted_at !== null && log.promised_date_exact === null && log.result_code === null;
}
