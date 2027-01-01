import { DEFAULT_RULESET, RULES_VERSION, amountToBucket, inferBlocker, type Ruleset } from '@paybuddy/core';
import { fail } from './errors.js';
import { logInfo } from './logger.js';

export interface OcrField {
  key: string;
  label: string;
  value: string;
  confidence: number;
}

export interface OcrResult {
  fields: OcrField[];
  provider: string;
  ruleset_version: string;
}

export interface OcrProvider {
  readonly id: 'self_hosted' | 'tencent_cloud' | 'wechat_ocr' | 'custom';
  recognize(input: { imageBytes: Uint8Array; mimeType: string }): Promise<OcrResult>;
}

/** 默认自部署 OCR（deploy/ocr/server.py）：multipart 上传，仅返回文本行+置信度；
 *  6 字段归一化与低把握标记由 Parse 模块完成，全程内存处理、不落盘、不记请求体 */
export class SelfHostedOcrProvider implements OcrProvider {
  readonly id = 'self_hosted' as const;
  constructor(private readonly endpoint: string) {}

  async recognize(input: { imageBytes: Uint8Array; mimeType: string }, ruleset: Ruleset = DEFAULT_RULESET): Promise<OcrResult> {
    if (!this.endpoint) return fail(503, 'DEPENDENCY_UNAVAILABLE', 'OCR_SELF_HOSTED_URL is not configured');
    const started = Date.now();
    try {
      const form = new FormData();
      form.append('image', new Blob([Buffer.from(input.imageBytes)], { type: input.mimeType }), 'capture.jpg');
      const url = this.endpoint.endsWith('/ocr') ? this.endpoint : `${this.endpoint.replace(/\/$/, '')}/ocr`;
      const res = await fetch(url, { method: 'POST', body: form });
      if (!res.ok) return fail(502, 'DEPENDENCY_UNAVAILABLE', 'self hosted OCR unavailable');
      const data = await res.json() as { provider?: string; lines?: Array<{ text: string; confidence: number }> };
      if (!Array.isArray(data.lines)) return fail(502, 'DEPENDENCY_UNAVAILABLE', 'invalid OCR response');
      const lines = data.lines;
      const text = lines.map((l) => l.text).join('\n');
      const avgConf = lines.length > 0
        ? lines.reduce((sum, l) => sum + (Number(l.confidence) || 0), 0) / lines.length
        : 0.4;
      const fields = parseTextFields(text, ruleset).map((f) => ({
        ...f,
        confidence: f.value ? Math.min(f.confidence, avgConf) : 0.4
      }));
      logInfo('ocr.recognize', { provider: data.provider ?? this.id, duration_ms: Date.now() - started, field_count: fields.length });
      return { fields, provider: data.provider ?? this.id, ruleset_version: RULES_VERSION };
    } catch (err) {
      if (err && typeof err === 'object' && 'statusCode' in err) throw err;
      return fail(502, 'DEPENDENCY_UNAVAILABLE', 'self hosted OCR unreachable');
    }
  }
}

/** 第三方适配器准入白名单：需满足 4.9 四条红线后由环境配置启用，凭据来自 Docker secrets / Vault */
export class ExternalOcrProvider implements OcrProvider {
  constructor(
    readonly id: 'tencent_cloud' | 'wechat_ocr' | 'custom',
    private readonly endpoint: string
  ) {}

  async recognize(): Promise<OcrResult> {
    if (!this.endpoint) return fail(503, 'DEPENDENCY_UNAVAILABLE', 'third-party OCR endpoint not configured');
    // 适配器须实现各自签名协议，统一输出 6 字段 + confidence + ruleset_version
    return fail(501, 'DEPENDENCY_UNAVAILABLE', `adapter ${this.id} requires vendor SDK configuration`);
  }
}

export function createOcrProvider(
  provider: string,
  selfHostedUrl: string,
  thirdPartyEndpoint: string
): OcrProvider {
  switch (provider) {
    case 'self_hosted': return new SelfHostedOcrProvider(selfHostedUrl);
    case 'tencent_cloud':
    case 'wechat_ocr':
    case 'custom': return new ExternalOcrProvider(provider, thirdPartyEndpoint);
    default: return fail(400, 'VALIDATION_FAILED', `unsupported OCR provider: ${provider}`);
  }
}

/** 粘贴文字的一次性启发式抽取：仅返回 6 字段与置信度，不持久化 */
export function parseTextFields(text: string, ruleset: Ruleset): OcrField[] {
  const labels: Record<string, string> = {
    client: '客户称呼', amount: '金额', delivery: '交付内容',
    dueDate: '账期日期', promise: '对方承诺', blocker: '当前卡点'
  };
  const client = text.match(/^([\u4e00-\u9fa5A-Za-z0-9]{1,12}(?:老师|总|工作室|公司|科技))/m)?.[1] ?? '';
  const amount = (text.match(/[¥￥]\s*\d[\d,]*(?:\.\d+)?\s*(?:元|块|万)?/)
    ?? text.match(/\d[\d,]{3,}(?:\.\d+)?\s*(?:元|块|万)?/)
    ?? text.match(/[¥￥]?\s*\d[\d,]*(?:\.\d+)?\s*(?:元|块|万)/))?.[0]?.trim() ?? '';
  const dueDate = text.match(/\d{1,2}\s*月\s*\d{1,2}\s*日|\d{4}[-/]\d{1,2}[-/]\d{1,2}/)?.[0] ?? '';
  const promise = text.match(/[「“"]([^」”"]{2,40})[」”"]/)?.[1] ?? '';
  const delivery = text.match(/(?:关于|就)([\u4e00-\u9fa5A-Za-z0-9]{2,20})(?:的|这笔)/)?.[1] ?? '';
  const blocker = client || amount ? inferBlocker(text) : '其他';
  const values: Record<string, string> = { client, amount, delivery, dueDate, promise, blocker };
  return ruleset.fields.summary_fields.map((key) => ({
    key,
    label: labels[key] ?? key,
    value: values[key] ?? '',
    confidence: values[key] ? (key === 'promise' || key === 'delivery' ? 0.78 : 0.92) : 0.4
  }));
}

/** 内存 TTL 缓存，上限规则包 parse_ttl_seconds(60)，禁写磁盘 */
export class ParseMemoryCache {
  private readonly store = new Map<string, { expiresAt: number; fields: OcrField[] }>();
  constructor(private readonly ttlSeconds = 60) {}

  set(key: string, fields: OcrField[]): void {
    const ttl = Math.min(this.ttlSeconds, 60) * 1000;
    this.store.set(key, { expiresAt: Date.now() + ttl, fields });
    setTimeout(() => this.store.delete(key), ttl).unref?.();
  }

  get(key: string): OcrField[] | undefined {
    const hit = this.store.get(key);
    if (!hit || hit.expiresAt < Date.now()) return undefined;
    return hit.fields;
  }

  get size(): number { return this.store.size; }

  prune(): number {
    let removed = 0;
    for (const [k, v] of this.store.entries()) {
      if (v.expiresAt < Date.now()) { this.store.delete(k); removed++; }
    }
    return removed;
  }
}

export function amountBucketFromFields(fields: OcrField[]): string {
  const amount = fields.find((f) => f.key === 'amount')?.value ?? '';
  return amountToBucket(amount);
}
