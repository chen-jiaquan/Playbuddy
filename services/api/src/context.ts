import type { FastifyInstance } from 'fastify';
import { AuthService } from './auth.js';
import type { RedisRuntime } from './redis.js';
import type { PaymentTicketProvider } from './external.js';
import type { AdminIdp } from './admin-idp.js';
import { AppError, fail } from './errors.js';
import type { AppConfig } from './config.js';
import type { OcrProvider, ParseMemoryCache } from './ocr.js';
import type { SaltProvider } from './salt.js';
import type { Store } from './store.js';

export interface Metrics {
  requests: number;
  parse_requests: number;
  projection_accepted: number;
  projection_rejected: number;
  errors_5xx: number;
}

export interface AppContext {
  config: AppConfig;
  auth: AuthService;
  store: Store;
  ocr: OcrProvider;
  parseCache: ParseMemoryCache;
  salt: SaltProvider;
  tickets: PaymentTicketProvider;
  adminIdp: AdminIdp;
  metrics: Metrics;
  redis: RedisRuntime;
}

export function prometheusMetrics(m: Metrics): string {
  return [
    '# HELP tuoda_requests_total Total HTTP requests',
    '# TYPE tuoda_requests_total counter',
    `tuoda_requests_total ${m.requests}`,
    '# TYPE tuoda_parse_requests_total counter',
    `tuoda_parse_requests_total ${m.parse_requests}`,
    '# TYPE tuoda_projection_accepted_total counter',
    `tuoda_projection_accepted_total ${m.projection_accepted}`,
    '# TYPE tuoda_projection_rejected_total counter',
    `tuoda_projection_rejected_total ${m.projection_rejected}`,
    '# TYPE tuoda_errors_5xx_total counter',
    `tuoda_errors_5xx_total ${m.errors_5xx}`
  ].join('\n') + '\n';
}

/** Redis 快速去重 + Store 持久幂等记录双保险 */
export async function reserveIdempotency(ctx: AppContext, key: string, scope: string, ttlSeconds: number): Promise<boolean> {
  const fullKey = `tuoda:idem:${scope}:${key}`;
  if (!await ctx.redis.reserveIdempotency(fullKey, ttlSeconds)) return false;
  return ctx.store.reserveIdempotency(key, scope, ttlSeconds);
}

/** 公开端点不得被过期的访问令牌阻断，否则客户端无法完成静默登录与刷新 */
const PUBLIC_V1_PATHS = new Set([
  '/v1/auth/silent',
  '/v1/auth/refresh',
  '/v1/capabilities',
  '/v1/ruleset',
  '/v1/baseline',
  '/v1/community/items'
]);

export function registerHooks(app: FastifyInstance, ctx: AppContext): void {
  app.addHook('onRequest', async (request, reply) => {
    ctx.metrics.requests++;
    if (!request.url.startsWith('/v1/') && !request.url.startsWith('/admin/v1/')) return;
    const auth = request.headers.authorization;
    let uid = '';
    let jti = '';
    const v1Path = request.url.split('?')[0] || request.url;
    if (auth?.startsWith('Bearer ') && request.url.startsWith('/v1/')) {
      try {
        const claims = await ctx.auth.verifyAccess(auth.slice(7));
        uid = claims.uid;
        jti = claims.jti;
        if (jti && await ctx.redis.isRevoked(jti)) return fail(401, 'UNAUTHORIZED', 'token revoked');
      } catch (err) {
        if (err instanceof AppError) {
          if (!PUBLIC_V1_PATHS.has(v1Path)) throw err;
          // 公开端点（含静默登录/刷新）不得被过期或已撤销的令牌阻断，按匿名处理
          uid = '';
          jti = '';
        }
        // 刷新令牌等由路由层自行校验；此处仅拦截有效访问令牌的撤销状态
      }
    }
    const isParse = /^\/v1\/parse\//.test(request.url);
    const limit = isParse ? ctx.config.parseRateLimitPerMin : ctx.config.rateLimitPerMin;
    const key = `${isParse ? 'parse' : 'api'}:${request.ip}:${uid || 'anon'}`;
    const result = await ctx.redis.checkRateLimit(key, limit, ctx.config.rateLimitWindowSeconds);
    reply.header('X-RateLimit-Remaining', String(result.remaining));
    reply.header('X-RateLimit-Reset', String(Math.ceil(result.reset_at / 1000)));
    if (!result.allowed) {
      reply.header('Retry-After', String(Math.max(1, Math.ceil((result.reset_at - Date.now()) / 1000))));
      return fail(429, 'RATE_LIMITED', 'rate limit exceeded');
    }
  });
  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    if (request.url.startsWith('/v1/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });
}
