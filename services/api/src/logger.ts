// 统一脱敏 stdout 日志：禁止记录请求体、OCR 原文、uid 与个案实体
const REDACTIONS: RegExp[] = [
  /¥\s*\d+(?:\.\d+)?/g,
  /\d+\s*[元块万]/g,
  /\d{1,2}\s*月\s*\d{1,2}\s*日/g,
  /\d{1,2}\/\d{1,2}/g,
  /老师|总|工作室|公司|科技/g
];

export function redact(text: string): string {
  return REDACTIONS.reduce((acc, re) => acc.replace(re, '[REDACTED]'), text);
}

export function logInfo(event: string, fields: Record<string, unknown> = {}): void {
  if (process.env.PAYBUDDY_QUIET_LOGS === '1') return;
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (typeof v === 'string') safe[k] = redact(v);
    else if (typeof v === 'number' || typeof v === 'boolean') safe[k] = v;
  }
  process.stdout.write(`${JSON.stringify({ level: 'info', event, ...safe })}\n`);
}

export function logWarn(event: string, fields: Record<string, unknown> = {}): void {
  logInfo(event, { ...fields, level: 'warn' });
}
