import { DEFAULT_RULESET, type RedlineRule, type Ruleset } from './ruleset.js';

export interface RedlineHit {
  id: string;
  name: string;
  matched: string;
  index: number;
}

export interface RedlineResult {
  pass: boolean;
  hits: RedlineHit[];
  suggestions: string[];
}

const FORBIDDEN_KEYS = new Set([
  'local_client_id', 'local_case_id', 'local_decision_log', 'local_user_adoption',
  'display_name', 'client_name', 'client', 'amount_exact', 'delivery_text',
  'due_date_exact', 'promise_text', 'generated_text', 'promised_date_exact',
  'summary_edit_count', 'openid', 'external_subject', 'pseudonym_id',
  'image', 'image_bytes', 'screenshot', 'chat_history', 'uid',
  'auto_send', 'send_message', 'push_message_to_contact', 'sync_chat_history', 'upload_local_case' // forbidden identifiers
]);

export function checkRedline(text: string, ruleset: Ruleset = DEFAULT_RULESET): RedlineResult {
  const hits: RedlineHit[] = [];
  for (const rule of ruleset.redline_checks) {
    const excludedSpans: Array<[number, number]> = [];
    if (rule.exclude_pattern) {
      const ex = new RegExp(rule.exclude_pattern, 'g');
      for (const m of text.matchAll(ex)) {
        if (m.index !== undefined) excludedSpans.push([m.index, m.index + m[0].length]);
      }
    }
    const re = new RegExp(rule.pattern, 'g');
    for (const m of text.matchAll(re)) {
      if (m.index === undefined) continue;
      const end = m.index + m[0].length;
      if (excludedSpans.some(([s, e]) => m.index! >= s && end <= e)) continue;
      hits.push({ id: rule.id, name: rule.name, matched: m[0], index: m.index });
    }
  }
  return {
    pass: hits.length === 0,
    hits,
    suggestions: hits.length === 0
      ? []
      : ['仅保留匿名自述规则或句式模板；删去称呼、金额、日期、截图与原项目描述后重新提交。']
  };
}

/** 递归扫描出站对象：禁止任何域一字段或身份标识进入 agg_/community_ 请求 */
export function findForbiddenFields(payload: unknown, context: 'agg' | 'community' = 'agg', path = '$'): string[] {
  const violations: string[] = [];
  const walk = (value: unknown, cur: string): void => {
    if (value === null || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${cur}[${i}]`));
      return;
    }
    if (typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        const next = `${cur}.${key}`;
        const forbidden = FORBIDDEN_KEYS.has(key) || (context === 'community' && key === 'case_fingerprint');
        if (forbidden) violations.push(next);
        walk(child, next);
      }
      return;
    }
    if (typeof value === 'string') {
      if (/(data:image|blob:)/i.test(value)) violations.push(`${cur} (image payload)`);
    }
  };
  walk(payload, path);
  return violations;
}

/** 静态扫描：全系统不允许出现代发/读取聊天记录/上传个案的标识符 */
export function scanNoAutoSend(source: string): string[] {
  const forbidden = ['auto_send', 'send_message', 'push_message_to_contact', 'sync_chat_history', 'upload_local_case'];
  return forbidden.filter((token) => new RegExp(`\\b${token}\\b`, 'i').test(source));
}

export function getRedlineRule(id: string, ruleset: Ruleset = DEFAULT_RULESET): RedlineRule | undefined {
  return ruleset.redline_checks.find((r) => r.id === id);
}
