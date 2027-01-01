import { createHash, randomBytes } from 'node:crypto';
import { DEFAULT_RULESET } from '@paybuddy/core';
import { fail } from './errors.js';

export interface SaltMeta {
  contribution_month: string;
  created_at: string;
  destroy_after: string;
  destroyed_at: string | null;
  kms_key_ref: string;
}

export interface SaltProvider {
  readonly mode: 'kms' | 'dev';
  getSalt(month: string): Promise<string>;
  ensureSalt(month: string): Promise<SaltMeta>;
  destroyExpired(now?: Date): Promise<SaltMeta[]>;
  listMeta(): Promise<SaltMeta[]>;
}

export function destroyAfter(month: string): string {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) throw new Error('INVALID_MONTH');
  const days = DEFAULT_RULESET.baseline_gate.lag_days;
  const monthEnd = Date.UTC(y, m, 0);
  return new Date(monthEnd + days * 86400000).toISOString().slice(0, 10);
}

/** 开发/测试盐托管：确定性派生，仅用于 STORE_DRIVER=memory 或 KMS_URL 为空时且投影关闭 */
export class DevSaltProvider implements SaltProvider {
  readonly mode = 'dev' as const;
  private readonly meta = new Map<string, SaltMeta>();

  constructor(private readonly secret: string, seedMeta: SaltMeta[] = []) {
    seedMeta.forEach((m) => this.meta.set(m.contribution_month, m));
  }

  async getSalt(month: string): Promise<string> {
    const m = this.meta.get(month);
    if (!m || m.destroyed_at) return fail(503, 'DEPENDENCY_UNAVAILABLE', 'monthly salt unavailable or destroyed');
    return createHash('sha256').update(`paybuddy-dev-salt:${this.secret}:${month}`).digest('hex');
  }

  async ensureSalt(month: string): Promise<SaltMeta> {
    const existing = this.meta.get(month);
    if (existing) return existing;
    const created: SaltMeta = {
      contribution_month: month,
      created_at: new Date().toISOString(),
      destroy_after: destroyAfter(month),
      destroyed_at: null,
      kms_key_ref: `dev://paybuddy/salt/${month}`
    };
    this.meta.set(month, created);
    return created;
  }

  async destroyExpired(now = new Date()): Promise<SaltMeta[]> {
    const destroyed: SaltMeta[] = [];
    for (const m of this.meta.values()) {
      if (!m.destroyed_at && m.destroy_after <= now.toISOString().slice(0, 10)) {
        m.destroyed_at = now.toISOString();
        destroyed.push(m);
      }
    }
    return destroyed;
  }

  async listMeta(): Promise<SaltMeta[]> {
    return [...this.meta.values()];
  }
}

/** 生产 KMS/Vault 适配器：协议见 docs/spec/ops-readiness.md；盐仅内存短暂驻留 */
export class KmsSaltProvider implements SaltProvider {
  readonly mode = 'kms' as const;
  private readonly cache = new Map<string, string>();

  constructor(private readonly kmsUrl: string, private readonly token: string) {}

  private async call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    const res = await fetch(`${this.kmsUrl.replace(/\/$/, '')}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) }
    });
    if (!res.ok) return fail(503, 'DEPENDENCY_UNAVAILABLE', 'kms request failed');
    return await res.json() as Record<string, unknown>;
  }

  async getSalt(month: string): Promise<string> {
    const cached = this.cache.get(month);
    if (cached) return cached;
    const body = await this.call(`/v1/salts/${encodeURIComponent(month)}/retrieve`);
    if (typeof body.salt !== 'string' || body.salt.length < 32) {
      return fail(503, 'DEPENDENCY_UNAVAILABLE', 'kms salt missing or destroyed');
    }
    this.cache.set(month, body.salt);
    setTimeout(() => this.cache.delete(month), 60000).unref?.();
    return body.salt;
  }

  async ensureSalt(month: string): Promise<SaltMeta> {
    const body = await this.call(`/v1/salts/${encodeURIComponent(month)}`, {
      method: 'POST', body: JSON.stringify({ length_bytes: 32, destroy_after: destroyAfter(month) })
    });
    return {
      contribution_month: month,
      created_at: String(body.created_at ?? new Date().toISOString()),
      destroy_after: destroyAfter(month),
      destroyed_at: body.destroyed_at ? String(body.destroyed_at) : null,
      kms_key_ref: String(body.kms_key_ref ?? `kms://${month}`)
    };
  }

  async destroyExpired(now = new Date()): Promise<SaltMeta[]> {
    const body = await this.call('/v1/salts/destroy-expired', {
      method: 'POST', body: JSON.stringify({ now: now.toISOString() })
    });
    const destroyed = (body.destroyed ?? []) as SaltMeta[];
    for (const m of destroyed) this.cache.delete(m.contribution_month);
    return destroyed;
  }

  async listMeta(): Promise<SaltMeta[]> {
    const body = await this.call('/v1/salts');
    return (body.rows ?? []) as SaltMeta[];
  }
}

export function createSaltProvider(kmsUrl: string, secret: string, seedMeta: SaltMeta[] = []): SaltProvider {
  return kmsUrl ? new KmsSaltProvider(kmsUrl, process.env.KMS_TOKEN ?? '') : new DevSaltProvider(secret, seedMeta);
}

export function randomSaltHex(): string {
  return randomBytes(32).toString('hex');
}
