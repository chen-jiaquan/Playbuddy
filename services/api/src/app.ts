import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { DEFAULT_RULESET } from '@tuoda/core';
import { AuthService } from './auth.js';
import type { AppConfig } from './config.js';
import { registerHooks, type AppContext } from './context.js';
import { AppError } from './errors.js';
import { logWarn, redact } from './logger.js';
import { createOcrProvider, ParseMemoryCache } from './ocr.js';
import { PgStore } from './pg-store.js';
import { createSaltProvider } from './salt.js';
import { createPaymentTicketProvider } from './external.js';
import { createAdminIdp } from './admin-idp.js';
import { IoredisRuntime, MemoryRedisRuntime, type RedisRuntime } from './redis.js';
import { MemoryStore, type Store } from './store.js';
import { registerAdminRoutes } from './routes-admin.js';
import { registerUserRoutes } from './routes-user.js';

export interface BuildOptions {
  store?: Store;
  redis?: RedisRuntime;
  context?: Partial<AppContext>;
  logger?: boolean;
}

export function createContext(config: AppConfig, options: BuildOptions = {}): AppContext {
  const store = options.store ?? (config.storeDriver === 'memory'
    ? new MemoryStore(config.consentPolicyVersion, config.subjectType)
    : new PgStore(config.databaseUrl, config.consentPolicyVersion, config.subjectType));
  if (config.storeDriver === 'pg' && !config.kmsUrl && config.nodeEnv !== 'test') {
    throw new Error('KMS_URL_REQUIRED_FOR_PG: DevSaltProvider is restricted to STORE_DRIVER=memory');
  }
  const redis = options.redis ?? (config.storeDriver === 'memory'
    ? new MemoryRedisRuntime()
    : new IoredisRuntime(config.redisUrl));
  const ctx: AppContext = {
    config,
    auth: new AuthService(config.jwtSecret),
    store,
    ocr: createOcrProvider(config.ocrProvider, config.ocrSelfHostedUrl, config.ocrThirdPartyEndpoint),
    parseCache: new ParseMemoryCache(Math.min(60, config.parseTtlSeconds)),
    salt: createSaltProvider(config.kmsUrl, config.jwtSecret),
    tickets: createPaymentTicketProvider(),
    adminIdp: createAdminIdp(),
    metrics: { requests: 0, parse_requests: 0, projection_accepted: 0, projection_rejected: 0, errors_5xx: 0 },
    redis
  };
  return { ...ctx, ...options.context };
}

export function createApp(config: AppConfig, options: BuildOptions = {}): FastifyInstance {
  const ctx = createContext(config, options);
  const app = Fastify({
    logger: options.logger ? { level: 'info', serializers: { req: () => ({}), res: () => ({}) } } : false,
    bodyLimit: DEFAULT_RULESET.fields.max_image_bytes + 65536
  });
  registerHooks(app, ctx);

  void app.register(cors, { origin: false });
  void app.register(multipart, { limits: { fileSize: DEFAULT_RULESET.fields.max_image_bytes, files: 6 } });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      reply.code(err.statusCode).send({ code: err.code, message: err.message, details: err.details });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) ctx.metrics.errors_5xx++;
    logWarn('http.error', { status, message: redact(message) });
    reply.code(status).send({ code: status >= 500 ? 'INTERNAL_ERROR' : 'VALIDATION_FAILED', message: status >= 500 ? 'internal error' : redact(message) });
  });
  app.setNotFoundHandler((_req, reply) => reply.code(404).send({ code: 'NOT_FOUND', message: 'endpoint not found' }));

  registerUserRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  return app;
}
