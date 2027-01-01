export interface AppConfig {
  nodeEnv: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  jwtSecret: string;
  kmsUrl: string;
  parseTtlSeconds: number;
  ocrProvider: 'self_hosted' | 'tencent_cloud' | 'wechat_ocr' | 'custom';
  ocrSelfHostedUrl: string;
  ocrThirdPartyEndpoint: string;
  workerLockTtl: number;
  rulesVersion: string;
  communityEnabled: boolean;
  projectionEnabled: boolean;
  adminEnabled: boolean;
  adminBaselinePublish: boolean;
  otelEndpoint: string;
  adminIpAllowlist: string[];
  storeDriver: 'pg' | 'memory';
  wechatAppId: string;
  subjectType: 'personal' | 'enterprise';
  consentPolicyVersion: string;
  rateLimitPerMin: number;
  parseRateLimitPerMin: number;
  rateLimitWindowSeconds: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    nodeEnv: env.NODE_ENV ?? 'development',
    port: Number(env.PORT ?? 8080),
    databaseUrl: env.DATABASE_URL ?? 'postgres://tuoda:tuoda@postgres:5432/tuoda',
    redisUrl: env.REDIS_URL ?? 'redis://redis:6379',
    jwtSecret: env.JWT_SECRET ?? 'dev-only-secret-change-me-at-least-32-bytes',
    kmsUrl: env.KMS_URL ?? '',
    parseTtlSeconds: Number(env.PARSE_TTL_SECONDS ?? 60),
    ocrProvider: (env.OCR_PROVIDER ?? 'self_hosted') as AppConfig['ocrProvider'],
    ocrSelfHostedUrl: env.OCR_SELF_HOSTED_URL ?? '',
    ocrThirdPartyEndpoint: env.OCR_THIRD_PARTY_ENDPOINT ?? '',
    workerLockTtl: Number(env.WORKER_LOCK_TTL ?? 60),
    rulesVersion: env.RULES_VERSION ?? '1.0.0',
    communityEnabled: env.COMMUNITY_ENABLED === 'true',
    projectionEnabled: env.PROJECTION_ENABLED === 'true',
    adminEnabled: env.ADMIN_ENABLED === 'true',
    adminBaselinePublish: env.ADMIN_BASELINE_PUBLISH === 'true',
    otelEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '',
    adminIpAllowlist: (env.ADMIN_IP_ALLOWLIST ?? '127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16')
      .split(',').map((s) => s.trim()).filter(Boolean),
    storeDriver: env.STORE_DRIVER === 'memory' ? 'memory' : 'pg',
    wechatAppId: env.WECHAT_APPID ?? '',
    subjectType: env.SUBJECT_TYPE === 'enterprise' ? 'enterprise' : 'personal',
    consentPolicyVersion: env.CONSENT_POLICY_VERSION ?? 'v1-personal',
    rateLimitPerMin: Number(env.RATE_LIMIT_PER_MIN ?? 120),
    parseRateLimitPerMin: Number(env.PARSE_RATE_LIMIT_PER_MIN ?? 30),
    rateLimitWindowSeconds: Number(env.RATE_LIMIT_WINDOW_SECONDS ?? 60)
  };
}
