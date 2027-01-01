import { Redis } from 'ioredis';

export interface RateLimitResult { allowed: boolean; remaining: number; reset_at: number }

export interface RedisRuntime {
  readonly mode: 'redis' | 'memory';
  ping(): Promise<string>;
  acquireLock(key: string, ttlSeconds: number): Promise<boolean>;
  renewLock(key: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(key: string): Promise<void>;
  checkRateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
  reserveIdempotency(key: string, ttlSeconds: number): Promise<boolean>;
  revokeToken(jti: string, ttlSeconds: number): Promise<void>;
  isRevoked(jti: string): Promise<boolean>;
  getCache<T>(key: string): Promise<T | null>;
  setCache(key: string, value: unknown, ttlSeconds: number): Promise<void>;
  deleteCache(key: string): Promise<void>;
  quit(): Promise<void>;
}

function ttlEntry<T>(value: T, ttlSeconds: number): { value: T; expires: number } {
  return { value, expires: Date.now() + ttlSeconds * 1000 };
}

/** 内存实现：仅用于 STORE_DRIVER=memory 的本地开发与测试；支持模拟 Redis 故障 */
export class MemoryRedisRuntime implements RedisRuntime {
  readonly mode = 'memory' as const;
  private readonly kv = new Map<string, { value: unknown; expires: number }>();
  private readonly counts = new Map<string, { count: number; reset: number }>();
  private unavailable = false;

  constructor(options: { unavailable?: boolean } = {}) { this.unavailable = Boolean(options.unavailable); }
  setUnavailable(v: boolean): void { this.unavailable = v; }

  private alive(): void {
    if (this.unavailable) throw new Error('REDIS_UNAVAILABLE');
  }
  private get<T>(key: string): T | null {
    const e = this.kv.get(key);
    if (!e) return null;
    if (e.expires <= Date.now()) { this.kv.delete(key); return null; }
    return e.value as T;
  }

  async ping(): Promise<string> {
    this.alive();
    return 'PONG';
  }
  async acquireLock(key: string, ttlSeconds: number): Promise<boolean> {
    this.alive();
    if (this.get(key)) return false;
    this.kv.set(key, ttlEntry('1', ttlSeconds));
    return true;
  }
  async renewLock(key: string, ttlSeconds: number): Promise<boolean> {
    this.alive();
    if (!this.get(key)) return false;
    this.kv.set(key, ttlEntry('1', ttlSeconds));
    return true;
  }
  async releaseLock(key: string): Promise<void> {
    this.alive();
    this.kv.delete(key);
  }
  async checkRateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    this.alive();
    const now = Date.now();
    const cur = this.counts.get(key);
    const windowMs = windowSeconds * 1000;
    if (!cur || cur.reset <= now) {
      this.counts.set(key, { count: 1, reset: now + windowMs });
      return { allowed: true, remaining: Math.max(0, limit - 1), reset_at: now + windowMs };
    }
    cur.count++;
    this.counts.set(key, cur);
    return { allowed: cur.count <= limit, remaining: Math.max(0, limit - cur.count), reset_at: cur.reset };
  }
  async reserveIdempotency(key: string, ttlSeconds: number): Promise<boolean> {
    this.alive();
    if (this.get(key)) return false;
    this.kv.set(key, ttlEntry('1', ttlSeconds));
    return true;
  }
  async revokeToken(jti: string, ttlSeconds: number): Promise<void> {
    this.alive();
    this.kv.set(`paybuddy:revoked:${jti}`, ttlEntry('1', ttlSeconds));
  }
  async isRevoked(jti: string): Promise<boolean> {
    this.alive();
    return this.get(`paybuddy:revoked:${jti}`) !== null;
  }
  async getCache<T>(key: string): Promise<T | null> {
    this.alive();
    return this.get<T>(`paybuddy:cache:${key}`);
  }
  async setCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    this.alive();
    this.kv.set(`paybuddy:cache:${key}`, ttlEntry(value, ttlSeconds));
  }
  async deleteCache(key: string): Promise<void> {
    this.alive();
    this.kv.delete(`paybuddy:cache:${key}`);
  }
  async quit(): Promise<void> { this.kv.clear(); this.counts.clear(); }
}

/** 生产 ioredis 实现：原子锁 SET NX PX、INCR+EXPIRE 限流、令牌撤销名单与短 TTL 缓存 */
export class IoredisRuntime implements RedisRuntime {
  readonly mode = 'redis' as const;
  private readonly client: Redis;

  constructor(url: string) {
    this.client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
      connectTimeout: 5000,
      retryStrategy: (times) => Math.min(times * 200, 2000)
    });
  }

  async ping(): Promise<string> { return this.client.ping(); }

  async acquireLock(key: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, '1', 'PX', ttlSeconds * 1000, 'NX')) === 'OK';
  }

  async renewLock(key: string, ttlSeconds: number): Promise<boolean> {
    const script = "if redis.call('EXISTS', KEYS[1]) == 1 then return redis.call('PEXPIRE', KEYS[1], ARGV[1]) else return 0 end";
    return (await this.client.eval(script, 1, key, String(ttlSeconds * 1000))) === 1;
  }

  async releaseLock(key: string): Promise<void> { await this.client.del(key); }

  async checkRateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const windowMs = windowSeconds * 1000;
    const script = [
      'local c = redis.call("INCR", KEYS[1])',
      'if c == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[1]) end',
      'local ttl = redis.call("PTTL", KEYS[1])',
      'return {c, ttl}'
    ].join('\n');
    const [count, pttl] = await this.client.eval(script, 1, key, String(windowMs)) as [number, number];
    const resetAt = Date.now() + Math.max(0, Number(pttl));
    return { allowed: count <= limit, remaining: Math.max(0, limit - count), reset_at: resetAt };
  }

  async reserveIdempotency(key: string, ttlSeconds: number): Promise<boolean> {
    return (await this.client.set(key, '1', 'PX', ttlSeconds * 1000, 'NX')) === 'OK';
  }

  async revokeToken(jti: string, ttlSeconds: number): Promise<void> {
    await this.client.set(`paybuddy:revoked:${jti}`, '1', 'PX', ttlSeconds * 1000);
  }

  async isRevoked(jti: string): Promise<boolean> {
    return (await this.client.exists(`paybuddy:revoked:${jti}`)) === 1;
  }

  async getCache<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(`paybuddy:cache:${key}`);
    if (raw === null) return null;
    try { return JSON.parse(raw) as T; } catch { return null; }
  }

  async setCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.client.set(`paybuddy:cache:${key}`, JSON.stringify(value), 'PX', ttlSeconds * 1000);
  }

  async deleteCache(key: string): Promise<void> { await this.client.del(`paybuddy:cache:${key}`); }
  async quit(): Promise<void> { await this.client.quit().catch(() => undefined); }
}
