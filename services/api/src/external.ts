import { createHash, randomUUID } from 'node:crypto';
import { fail } from './errors.js';

export interface ExternalIdentityProvider {
  readonly mode: 'wechat_code2session' | 'dev_placeholder';
  resolve(platform: string, credential: string): Promise<string>;
}

export interface PaymentTicketProvider {
  readonly mode: 'wechat_pay' | 'dev_placeholder';
  createTicket(input: { amount: string; delivery: string; client_alias?: string }): Promise<{
    ticket_id: string; qr_payload: string; expires_at: string; mode: 'wechat_pay' | 'dev_placeholder';
  }>;
}

export interface ExternalOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
}

/** 微信 code2session 适配器：凭据来自环境/secret；未配置时仅开发态确定性模拟 */
export function createExternalIdentityProvider(options: ExternalOptions = {}): ExternalIdentityProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    mode: env.WECHAT_APPID && env.WECHAT_SECRET ? 'wechat_code2session' : 'dev_placeholder',
    async resolve(platform, credential) {
      if (typeof credential !== 'string' || credential.length < 8 || credential.length > 512) {
        return fail(400, 'VALIDATION_FAILED', 'invalid credential');
      }
      if (platform === 'wechat' && env.WECHAT_APPID && env.WECHAT_SECRET) {
        const url = 'https://api.weixin.qq.com/sns/jscode2session'
          + `?appid=${encodeURIComponent(env.WECHAT_APPID)}`
          + `&secret=${encodeURIComponent(env.WECHAT_SECRET)}`
          + `&js_code=${encodeURIComponent(credential)}&grant_type=authorization_code`;
        const res = await fetchImpl(url).catch(() => fail(502, 'DEPENDENCY_UNAVAILABLE', 'wechat code2session unreachable'));
        const body = await res.json().catch(() => ({})) as { openid?: string; errcode?: number };
        if (!body.openid) return fail(401, 'UNAUTHORIZED', 'wechat code2session failed');
        return body.openid;
      }
      if (platform === 'wechat') return `wx-dev:${createHash('sha256').update(credential).digest('hex').slice(0, 32)}`;
      return `${platform}:${credential}`;
    }
  };
}

/** 微信支付收款单适配器：仅生成展示/保存用的收款单，绝不代发；未配置商户号时返回 dev_placeholder */
export function createPaymentTicketProvider(options: ExternalOptions = {}): PaymentTicketProvider {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const configured = Boolean(env.WECHAT_PAY_MCH_ID && env.WECHAT_PAY_CERT_SERIAL && env.WECHAT_PAY_TICKET_ENDPOINT);
  return {
    mode: configured ? 'wechat_pay' : 'dev_placeholder',
    async createTicket(input) {
      const ticket_id = `ticket-${randomUUID()}`;
      const expires_at = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      if (!configured) {
        return {
          ticket_id, expires_at, mode: 'dev_placeholder',
          qr_payload: `dev://paybuddy/payment-ticket/${ticket_id}?amount=${encodeURIComponent(input.amount)}`
        };
      }
      // 出站仅含金额、交付描述与可选别名；不含客户原文与生成文案
      const res = await fetchImpl(env.WECHAT_PAY_TICKET_ENDPOINT!, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Mch-Id': env.WECHAT_PAY_MCH_ID!,
          'X-Cert-Serial': env.WECHAT_PAY_CERT_SERIAL!,
          Authorization: `Bearer ${env.WECHAT_PAY_TOKEN ?? ''}`
        },
        body: JSON.stringify({ ticket_id, amount: input.amount, delivery: input.delivery, expires_at })
      }).catch(() => fail(502, 'DEPENDENCY_UNAVAILABLE', 'wechat pay endpoint unreachable'));
      if (!res.ok) return fail(502, 'DEPENDENCY_UNAVAILABLE', 'wechat pay ticket failed');
      const body = await res.json().catch(() => ({})) as { qr_payload?: string };
      if (!body.qr_payload) return fail(502, 'DEPENDENCY_UNAVAILABLE', 'wechat pay ticket payload missing');
      return { ticket_id, qr_payload: body.qr_payload, expires_at, mode: 'wechat_pay' };
    }
  };
}
