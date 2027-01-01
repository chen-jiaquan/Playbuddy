import { createHash } from 'node:crypto';
import { fail } from './errors.js';

export interface AdminIdentity {
  reviewer_ref: string;
  role: 'reviewer' | 'operator' | 'auditor' | 'admin';
  mfa: true;
  scopes: string[];
}

export interface AdminIdp {
  readonly mode: 'oidc' | 'dev';
  introspect(ssoCode: string, mfaCode: string): Promise<AdminIdentity>;
}

export const ROLE_SCOPES: Record<AdminIdentity['role'], string[]> = {
  reviewer: ['review.read', 'review.decide', 'system.read'],
  operator: ['review.read', 'baseline.publish', 'flags.write', 'operations.write', 'system.read', 'outbox.retry'],
  auditor: ['review.read', 'baseline.read', 'operations.read', 'staff.read', 'system.read', 'audit.read'],
  admin: ['staff.write', 'system.read', 'audit.read']
};

function normalizeRole(input: unknown): AdminIdentity['role'] {
  const role = String(input ?? '');
  if (role === 'reviewer' || role === 'operator' || role === 'auditor' || role === 'admin') return role;
  return 'reviewer';
}

/** 企业 IdP/OIDC 令牌内省：要求 active=true 且 mfa=true，角色由 group claim 决定 */
export function createOidcAdminIdp(options: {
  introspectUrl: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}): AdminIdp {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    mode: 'oidc',
    async introspect(ssoCode, mfaCode) {
      const res = await fetchImpl(options.introspectUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: ssoCode,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          mfa_code: mfaCode
        }).toString()
      }).catch(() => fail(502, 'DEPENDENCY_UNAVAILABLE', 'IdP introspection unreachable'));
      if (!res.ok) return fail(401, 'UNAUTHORIZED', 'IdP introspection failed');
      const body = await res.json().catch(() => ({})) as {
        active?: boolean; mfa?: boolean; sub?: string; reviewer_ref?: string; role?: string; groups?: string[];
      };
      if (body.active !== true || body.mfa !== true) return fail(401, 'UNAUTHORIZED', 'MFA required');
      const role = normalizeRole(body.role ?? body.groups?.find((g) => g in ROLE_SCOPES));
      return {
        reviewer_ref: String(body.reviewer_ref ?? body.sub ?? ''),
        role, mfa: true, scopes: ROLE_SCOPES[role]
      };
    }
  };
}

/** 仅开发态使用：按 sso_code 确定性映射角色；生产 storeDriver=pg 时禁用 */
export function createDevAdminIdp(env: NodeJS.ProcessEnv = process.env): AdminIdp {
  return {
    mode: 'dev',
    async introspect(ssoCode, mfaCode) {
      const hash = createHash('sha256').update(`${ssoCode}:${mfaCode}`).digest('hex');
      const devRole = /auditor/i.test(ssoCode) ? 'auditor'
        : /operator/i.test(ssoCode) ? 'operator'
        : /admin/i.test(ssoCode) ? 'admin' : 'reviewer';
      const role = normalizeRole(env.ADMIN_DEV_ROLE ?? devRole);
      return { reviewer_ref: `ops-${hash.slice(0, 6)}`, role, mfa: true, scopes: ROLE_SCOPES[role] };
    }
  };
}

export function createAdminIdp(env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch): AdminIdp {
  if (env.ADMIN_OIDC_INTROSPECT_URL && env.ADMIN_OIDC_CLIENT_ID && env.ADMIN_OIDC_CLIENT_SECRET) {
    return createOidcAdminIdp({
      introspectUrl: env.ADMIN_OIDC_INTROSPECT_URL,
      clientId: env.ADMIN_OIDC_CLIENT_ID,
      clientSecret: env.ADMIN_OIDC_CLIENT_SECRET,
      fetchImpl
    });
  }
  if (env.STORE_DRIVER === 'pg') {
    return {
      mode: 'dev',
      async introspect() { return fail(503, 'DEPENDENCY_UNAVAILABLE', 'ADMIN_OIDC_INTROSPECT_URL required for pg store'); }
    };
  }
  return createDevAdminIdp(env);
}

/** 24h 双人复核 SLA 计时：返回剩余小时与是否超时 */
export function slaFor(submittedAt: unknown, now = new Date(), slaHours = 24): {
  submitted_at: string | null; sla_remaining_hours: number; sla_breached: boolean;
} {
  if (!submittedAt) return { submitted_at: null, sla_remaining_hours: slaHours, sla_breached: false };
  const submitted = Date.parse(String(submittedAt));
  if (Number.isNaN(submitted)) return { submitted_at: null, sla_remaining_hours: slaHours, sla_breached: false };
  const remaining = Math.round(((submitted + slaHours * 3600000 - now.getTime()) / 3600000) * 10) / 10;
  return { submitted_at: String(submittedAt), sla_remaining_hours: remaining, sla_breached: remaining < 0 };
}
