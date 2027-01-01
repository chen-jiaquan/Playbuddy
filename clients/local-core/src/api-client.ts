import { findForbiddenFields, hmacSha256Hex, validateProjectionPayload, type AggEventCandidate } from '@paybuddy/core';

export interface ApiClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  accessToken?: string;
}

export class ApiClient {
  private token: string | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: ApiClientOptions) {
    this.token = options.accessToken;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (this.token) headers.set('Authorization', `Bearer ${this.token}`);
    const res = await this.fetchImpl(`${this.options.baseUrl.replace(/\/$/, '')}${path}`, { ...init, headers, cache: 'no-store' });
    if (res.status === 204) return undefined as T;
    const body = await res.json().catch(() => ({})) as T & { code?: string; message?: string };
    if (!res.ok) throw new Error(`${body.code ?? 'HTTP_ERROR'}: ${body.message ?? res.status}`);
    return body;
  }

  async silentAuth(platform: 'wechat' | 'android' | 'ios' | 'harmonyos', credential: string) {
    const res = await this.request<{ uid: string; access_token: string; refresh_token: string; expires_in: number }>(
      '/v1/auth/silent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ platform, credential }) }
    );
    this.token = res.access_token;
    return res;
  }

  capabilities() { return this.request<Record<string, unknown>>('/v1/capabilities'); }
  getRuleset(etag?: string) { return this.request<{ version: string; etag: string; ruleset: unknown }>('/v1/ruleset', etag ? { headers: { 'If-None-Match': etag } } : {}); }
  getBaseline(params?: { blocker_code?: string; overdue_bucket?: string }) {
    const q = new URLSearchParams(params as Record<string, string>).toString();
    return this.request<{ release_batch: string | null; n: number; items: unknown[]; sample_note: string }>(`/v1/baseline${q ? `?${q}` : ''}`);
  }
  parseText(text: string) {
    return this.request<{ source: string; fields: Array<{ key: string; label: string; value: string; confidence: number }>; ruleset_version: string }>(
      '/v1/parse/text', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) }
    );
  }
  patchConsent(opted_in: 0 | 1, cloud_sync: 0 | 1) {
    return this.request<{ opted_in: number; cloud_sync: number }>(
      '/v1/consent', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ opted_in, cloud_sync }) }
    );
  }
  createPaymentTicket(amount: string, delivery: string) {
    return this.request<{ ticket_id: string; qr_payload: string; expires_at: string }>(
      '/v1/payment-tickets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount, delivery }) }
    );
  }
  deleteAccount() { return this.request<void>('/v1/account', { method: 'DELETE' }); }

  /** 出站前二次自检：任何域一字段都会阻断请求，返回 422 的端点契约不会收到 local_* */
  async postProjection(candidate: AggEventCandidate, idempotencyKey?: string): Promise<void> {
    const validation = validateProjectionPayload(candidate);
    if (!validation.ok) throw new Error(validation.reject_code ?? 'PROJECTION_REJECTED');
    const violations = findForbiddenFields(candidate, 'agg');
    if (violations.length > 0) throw new Error(`PROJECTION_FORBIDDEN:${violations.join(',')}`);
    // 客户端不持有月度盐，case_fingerprint 由服务端按 KMS 盐重算；出站对 fingerprint 占位，服务端覆盖
    const outbound = { ...candidate, case_fingerprint: hmacSha256Hex('client-local-placeholder', candidate.event_id) };
    await this.request<void>('/v1/projections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey ?? candidate.event_id },
      body: JSON.stringify(outbound)
    });
  }
}
