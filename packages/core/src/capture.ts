import { DEFAULT_RULESET, type Ruleset } from './ruleset.js';
import type { AmountBucket, BlockerCode, CaptureResult, OverdueBucket, SummaryField, SummaryFieldKey, TermBucket } from './types.js';

export function amountToBucket(amountText: string): AmountBucket {
  const digits = amountText.replace(/[,，\s¥￥元块]/g, '');
  const match = digits.match(/\d+(?:\.\d+)?/);
  const value = match ? Number(match[0]) : 0;
  const hasWan = /万|w/i.test(amountText);
  const yuan = hasWan ? value * 10000 : value;
  if (yuan < 2000) return '<2k';
  if (yuan < 10000) return '2k-1w';
  if (yuan < 50000) return '1w-5w';
  return '>5w';
}

export function termToBucket(dueDateText: string, now = new Date()): TermBucket {
  const m = dueDateText.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  const y = m ? Number(m[1]) : now.getFullYear();
  const mo = m ? Number(m[2]) - 1 : now.getMonth();
  const d = m ? Number(m[3]) : Number((dueDateText.match(/(\d{1,2})\s*日/) ?? [])[1] ?? now.getDate());
  const due = new Date(y, mo, d);
  if (Number.isNaN(due.getTime())) return '14-30d';
  const days = Math.round((due.getTime() - now.getTime()) / 86400000);
  if (days < 14) return '<14d';
  if (days <= 30) return '14-30d';
  if (days <= 60) return '31-60d';
  return '>60d';
}

export function overdueToBucket(days: number): OverdueBucket {
  if (days <= 7) return '0-7';
  if (days <= 30) return '8-30';
  if (days <= 90) return '31-90';
  return '90+';
}

export function inferBlocker(text: string): BlockerCode {
  if (/走流程|流程|审批|财务/.test(text)) return '走流程';
  if (/验收|没过|不合格|修改/.test(text)) return '验收未过';
  if (/承诺|又拖|下周|再等等|尽快|说过/.test(text)) return '承诺又拖';
  if (/忙|出差|开会|没空/.test(text)) return '最近忙';
  if (/无回应|已读不回|没回|不回/.test(text)) return '无回应';
  return '其他';
}

export interface RawCaptureField {
  key: SummaryFieldKey;
  value: string;
  confidence?: number;
  user_confirmed?: boolean;
}

/** SummaryValidator：6 字段核对与置信度闸门；用户改过即 conf=0 视为已核对 */
export function validateCapture(
  input: RawCaptureField[] | Record<string, string>,
  sourceChannel: CaptureResult['source_channel'],
  ruleset: Ruleset = DEFAULT_RULESET
): CaptureResult {
  const threshold = ruleset.fields.low_confidence_threshold;
  const confirmedConfidence = ruleset.fields.user_confirmed_confidence;
  const fields: SummaryField[] = [];
  const seen = new Set<string>();

  const entries: RawCaptureField[] = Array.isArray(input)
    ? input
    : Object.entries(input).map(([key, value]) => ({ key: key as SummaryFieldKey, value }));

  for (const item of entries) {
    if (!ruleset.fields.summary_fields.includes(item.key) || seen.has(item.key)) continue;
    seen.add(item.key);
    const label = ruleset.fields.labels[item.key] ?? item.key;
    const value = String(item.value ?? '').trim();
    const confidence = item.user_confirmed
      ? confirmedConfidence
      : Math.max(0, Math.min(1, item.confidence ?? 0.5));
    fields.push({ key: item.key, label, value, confidence, user_confirmed: item.user_confirmed });
  }

  for (const key of ruleset.fields.summary_fields) {
    if (!seen.has(key)) {
      fields.push({
        key: key as SummaryFieldKey,
        label: ruleset.fields.labels[key] ?? key,
        value: '',
        confidence: 0.4
      });
    }
  }

  const errors: string[] = [];
  for (const key of ruleset.fields.required) {
    const field = fields.find((f) => f.key === key);
    if (!field || !field.value) errors.push(`REQUIRED_FIELD_MISSING:${key}`);
  }

  const low_conf_fields = fields
    .filter((f) => f.value !== '' && !f.user_confirmed && f.confidence > 0 && f.confidence < threshold)
    .map((f) => f.key);

  return {
    source_channel: sourceChannel,
    fields,
    low_conf_fields,
    valid: errors.length === 0,
    errors
  };
}

export function fieldValue(fields: SummaryField[], key: SummaryFieldKey): string {
  return fields.find((f) => f.key === key)?.value ?? '';
}
