import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  DEFAULT_RULESET, RULES_VERSION, checkRedline, deriveCaseFingerprint,
  derivePseudonymId, validateProjectionPayload, type AggEventCandidate
} from '@tuoda/core';
import { parseTextFields } from './ocr.js';
import { resolveExternalSubject, type Platform } from './auth.js';
import { fail } from './errors.js';
import { logInfo } from './logger.js';
import { reserveIdempotency, type AppContext } from './context.js';

const silentSchema = z.object({ platform: z.enum(['wechat', 'android', 'ios', 'harmonyos']), credential: z.string().min(8).max(512) });
const consentSchema = z.object({ opted_in: z.number().int().min(0).max(1).optional(), cloud_sync: z.number().int().min(0).max(1).optional() });
const textSchema = z.object({ text: z.string().min(1).max(4000) });
const submissionSchema = z.object({ type: z.enum(['rule', 'pattern']), body: z.string().min(4).max(1000), scene_tag: z.string().max(32).optional() });
const adoptionSchema = z.object({ item_type: z.enum(['rule', 'pattern']), item_id: z.string().min(1).max(64) });
const ticketSchema = z.object({ amount: z.string().min(1).max(32), delivery: z.string().max(200), client_alias: z.string().max(40).optional() });

async function requireUser(req: FastifyRequest, ctx: AppContext) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) return fail(401, 'UNAUTHORIZED', 'bearer token required');
  return ctx.auth.verifyAccess(authHeader.slice(7));
}

async function requireCloudSync(req: FastifyRequest, ctx: AppContext): Promise<string> {
  const claims = await requireUser(req, ctx);
  const consent = await ctx.store.getConsent(claims.uid);
  if (consent.cloud_sync !== 1) return fail(403, 'FORBIDDEN', 'explicit cloud_sync consent required');
  return claims.uid;
}

/** 图片上传鉴权：优先 Bearer；wx.uploadFile 无法透传自定义 header 时回退短时 upload_token */
async function requireImageParseUser(req: FastifyRequest, ctx: AppContext, formTicket = ''): Promise<{ uid: string }> {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) return ctx.auth.verifyAccess(authHeader.slice(7));
  const q = req.query as Record<string, string | undefined>;
  const ticket = formTicket || q.upload_token;
  if (ticket) return ctx.auth.verifyUploadTicket(ticket);
  return fail(401, 'UNAUTHORIZED', 'bearer token or upload_token required');
}

const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BLOB_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const RECOVERY_ID_RE = /^[A-Za-z0-9_-]{43}$/; // base64url(SHA-256(256-bit recovery key))

function requireIdempotency(req: FastifyRequest): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) {
    return fail(400, 'VALIDATION_FAILED', 'Idempotency-Key header required');
  }
  return key;
}

export function registerUserRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/readyz', async (_req, reply) => {
    const db = await ctx.store.ready().catch(() => ({ db: false }));
    const redis = await ctx.redis.ping().then(() => true).catch(() => false);
    const ok = db.db && redis;
    if (!ok) reply.code(503);
    return { status: ok ? 'ready' : 'degraded', db: db.db, redis };
  });
  app.get('/metrics', async (_req, reply) => {
    reply.type('text/plain; version=0.0.4');
    return prometheusMetricsText(ctx);
  });

  app.get('/v1/capabilities', async () => ({
    ruleset_version: RULES_VERSION,
    community_enabled: ctx.config.communityEnabled,
    projection_enabled: ctx.config.projectionEnabled,
    admin_enabled: ctx.config.adminEnabled,
    ocr_provider: ctx.config.ocrProvider,
    parse_ttl_seconds: Math.min(60, ctx.config.parseTtlSeconds),
    channels: ['image_ocr', 'text_paste', 'quick', 'archive', 'payment_link'],
    forbidden_capabilities: ['auto_send', 'send_message', 'sync_chat_history', 'upload_local_case']
  }));

  app.post('/v1/auth/silent', async (req) => {
    const parsed = silentSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid auth payload', parsed.error.flatten());
    const externalSubject = await resolveExternalSubject(parsed.data.platform as Platform, parsed.data.credential);
    const platform = parsed.data.platform as Platform;
    const appId = platform === 'wechat' ? ctx.config.wechatAppId : '';
    const uid = await ctx.store.resolveIdentity(platform, externalSubject, appId);
    const tokens = await ctx.auth.issueTokens(uid, parsed.data.platform as Platform);
    return { uid, access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_in: tokens.expires_in, capabilities: [ctx.config.communityEnabled ? 'community' : 'core', ctx.config.projectionEnabled ? 'projection' : 'local_only'] };
  });

  app.post('/v1/auth/refresh', async (req) => {
    const body = req.body as { refresh_token?: string };
    if (!body?.refresh_token) return fail(400, 'VALIDATION_FAILED', 'refresh_token required');
    const claims = await ctx.auth.verifyRefresh(body.refresh_token);
    return ctx.auth.issueTokens(claims.uid, claims.platform);
  });

  app.delete('/v1/account', async (req, reply) => {
    const claims = await requireUser(req, ctx);
    if (claims.jti) await ctx.redis.revokeToken(claims.jti, 900);
    await ctx.store.deleteAccount(claims.uid);
    reply.code(204);
    return null;
  });

  app.get('/v1/consent', async (req) => {
    const claims = await requireUser(req, ctx);
    return ctx.store.getConsent(claims.uid);
  });

  app.patch('/v1/consent', async (req) => {
    const claims = await requireUser(req, ctx);
    const parsed = consentSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid consent payload');
    return ctx.store.patchConsent(claims.uid, parsed.data);
  });

  app.post('/v1/parse/text', async (req) => {
    const claims = await requireUser(req, ctx);
    ctx.metrics.parse_requests++;
    const parsed = textSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'text length must be 1..4000');
    const cacheKey = createHash('sha256').update(`${claims.uid}:${parsed.data.text}`).digest('hex');
    const cached = ctx.parseCache.get(cacheKey);
    const fields = cached ?? parseTextFields(parsed.data.text, DEFAULT_RULESET);
    ctx.parseCache.set(cacheKey, fields);
    logInfo('parse.text', { source: 'text_paste', field_count: fields.length });
    return { source: 'text_paste', fields, ruleset_version: RULES_VERSION, ttl_seconds: Math.min(60, ctx.config.parseTtlSeconds) };
  });

  app.post('/v1/parse/upload-ticket', async (req) => {
    const claims = await requireUser(req, ctx);
    return ctx.auth.issueUploadTicket(claims.uid);
  });

  app.post('/v1/parse/image', async (req) => {
    ctx.metrics.parse_requests++;
    if (!req.isMultipart()) return fail(400, 'VALIDATION_FAILED', 'multipart/form-data required');
    const q = req.query as Record<string, string | undefined>;
    const fastAuth = req.headers.authorization?.startsWith('Bearer ') || Boolean(q.upload_token);
    const preClaims = fastAuth ? await requireImageParseUser(req, ctx) : null;
    const parts = req.parts();
    const images: Uint8Array[] = [];
    let mimeType = 'image/jpeg';
    let formTicket = '';
    for await (const part of parts) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (buf.length > DEFAULT_RULESET.fields.max_image_bytes) return fail(413, 'VALIDATION_FAILED', 'image exceeds 5MB');
        images.push(new Uint8Array(buf));
        mimeType = part.mimetype || mimeType;
      } else if (part.fieldname === 'upload_token' && typeof part.value === 'string') {
        formTicket = part.value;
      }
    }
    const claims = preClaims ?? await requireImageParseUser(req, ctx, formTicket);
    if (images.length === 0 || images.length > 6) return fail(400, 'VALIDATION_FAILED', '1..6 images required');
    const cacheKey = createHash('sha256').update(`${claims.uid}:${Buffer.concat(images.map((b) => Buffer.from(b))).subarray(0, 4096)}`).digest('hex');
    const cached = ctx.parseCache.get(cacheKey);
    if (cached) return { source: 'image_ocr', fields: cached, ruleset_version: RULES_VERSION, ttl_seconds: Math.min(60, ctx.config.parseTtlSeconds) };
    const result = await ctx.ocr.recognize({ imageBytes: images[0]!, mimeType });
    ctx.parseCache.set(cacheKey, result.fields);
    return { source: 'image_ocr', fields: result.fields, provider: result.provider, ruleset_version: RULES_VERSION, ttl_seconds: Math.min(60, ctx.config.parseTtlSeconds) };
  });

  app.get('/v1/ruleset', async (req, reply) => {
    const etag = `"${RULES_VERSION}"`;
    if (req.headers['if-none-match'] === etag) { reply.code(304); return null; }
    const cached = await ctx.redis.getCache<{ version: string; etag: string; ruleset: unknown }>('ruleset');
    if (cached && cached.etag === etag) {
      reply.header('ETag', etag);
      reply.header('Cache-Control', 'public, max-age=3600');
      return cached;
    }
    const body = { version: RULES_VERSION, etag, ruleset: DEFAULT_RULESET };
    await ctx.redis.setCache('ruleset', body, 3600);
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'public, max-age=3600');
    return body;
  });

  app.get('/v1/baseline', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const allowedDims = new Set(['blocker_code', 'overdue_bucket']);
    const keys = Object.keys(q).filter((k) => !['blocker_code', 'overdue_bucket', 'baseline_ref'].includes(k));
    if (keys.length > 0) return fail(400, 'VALIDATION_FAILED', 'custom filters and drill-down are forbidden', keys);
    for (const [k, v] of Object.entries(q)) {
      if (!allowedDims.has(k)) continue;
      if (!v) return fail(400, 'VALIDATION_FAILED', 'invalid dimension');
      const allowed = DEFAULT_RULESET.buckets[k === 'blocker_code' ? 'blocker_code' : 'overdue_bucket'] as string[];
      if (!allowed.includes(v)) {
        return fail(400, 'VALIDATION_FAILED', `invalid enum for ${k}`);
      }
    }
    const cacheKey = `baseline:${q.baseline_ref ?? ''}:${q.blocker_code ?? ''}:${q.overdue_bucket ?? ''}`;
    const batches = await ctx.store.getBaselineBatches();
    const online = batches.filter((b) => b.status === 'online');
    const activeBatch = q.baseline_ref
      ? batches.find((b) => b.release_batch === q.baseline_ref && b.status === 'online')
      : online[0];
    if (q.baseline_ref && !activeBatch) return fail(404, 'NOT_FOUND', 'baseline_ref is offline or missing');
    const etag = `"${activeBatch?.release_batch ?? 'provisional'}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'public, max-age=300');
    if (req.headers['if-none-match'] === etag) { reply.code(304); return null; }
    const cached = await ctx.redis.getCache<Record<string, unknown>>(cacheKey);
    if (cached && cached.release_batch === (activeBatch?.release_batch ?? null)) return cached;
    const all = (await ctx.store.getPublishedSnapshots()).filter((s) => s.status !== 'offline');
    const rows = all.filter((s) => {
      if (activeBatch && s.release_batch !== activeBatch.release_batch) return false;
      const dims = typeof s.dims === 'string' ? safeJsonArray(s.dims) : s.dims;
      return (!q.blocker_code || dims.includes(`blocker_code:${q.blocker_code}`) || dims.includes(q.blocker_code))
        && (!q.overdue_bucket || dims.includes(`overdue_bucket:${q.overdue_bucket}`) || dims.includes(q.overdue_bucket));
    });
    const body = {
      release_batch: activeBatch?.release_batch ?? null,
      n: rows.reduce((sum, s) => sum + Number(s.n || 0), 0),
      items: rows,
      sample_note: rows[0]?.sample_note ?? '当前无已发布批次；G1 决策卡使用待校准群体先验',
      etag
    };
    await ctx.redis.setCache(cacheKey, body, 300);
    return body;
  });

  app.get('/v1/community/items', async (req) => {
    if (!ctx.config.communityEnabled) return fail(403, 'FEATURE_DISABLED', 'community is disabled');
    const tab = String((req.query as Record<string, string>).tab ?? 'rules');
    if (!['rules', 'patterns', 'benchmark', 'honor'].includes(tab)) return fail(400, 'VALIDATION_FAILED', 'invalid tab');
    if (tab === 'benchmark') {
      const rows = (await ctx.store.getPublishedSnapshots()).filter((s) => s.status !== 'offline');
      return { tab, items: rows.map((s) => ({
        snapshot_id: s.snapshot_id, release_batch: s.release_batch, dims: s.dims,
        metric_code: s.metric_code, n: s.n, value_rounded: s.value_rounded,
        sample_note: s.sample_note
      })) };
    }
    if (tab === 'honor') {
      // P5-02 正向履约荣誉：仅已闭环匿名聚合指标（followup_rate / relation_keep_rate），无个体排名与负向公示
      const rows = (await ctx.store.getPublishedSnapshots()).filter((s) =>
        s.status === 'online' && ['followup_rate', 'relation_keep_rate'].includes(s.metric_code) && Number(s.n) >= 20
      );
      return { tab, items: rows.map((s) => ({
        honor_tag: s.metric_code === 'followup_rate' ? '按期履约' : '关系维系良好',
        release_batch: s.release_batch, dims: s.dims, n: s.n,
        value_rounded: s.value_rounded, sample_note: s.sample_note,
        individual_ranking: false
      })) };
    }
    return { tab, items: await ctx.store.listCommunityItems(tab) };
  });

  app.post('/v1/community/reports', async (req, reply) => {
    await requireUser(req, ctx);
    const parsed = z.object({
      item_type: z.enum(['rule', 'pattern']), item_id: z.string().min(1).max(64),
      reason: z.string().min(4).max(300)
    }).safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid report payload');
    const report = await ctx.store.createReport(parsed.data.item_type, parsed.data.item_id, parsed.data.reason);
    reply.code(201);
    return report;
  });

  app.post('/v1/community/submissions', async (req) => {
    if (!ctx.config.communityEnabled) return fail(403, 'FEATURE_DISABLED', 'community is disabled');
    await requireUser(req, ctx);
    const parsed = submissionSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid submission');
    const check = checkRedline(parsed.data.body, DEFAULT_RULESET);
    if (!check.pass) return { status: 'rejected', hits: check.hits, suggestions: check.suggestions };
    const created = await ctx.store.createSubmission(parsed.data.type, parsed.data.body, parsed.data.scene_tag);
    return { status: created.status, item_id: created.item_id, hits: [] };
  });

  app.post('/v1/community/adoptions', async (req) => {
    if (!ctx.config.communityEnabled) return fail(403, 'FEATURE_DISABLED', 'community is disabled');
    await requireUser(req, ctx);
    const parsed = adoptionSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid adoption');
    return ctx.store.adopt(parsed.data.item_type, parsed.data.item_id);
  });

  app.post('/v1/projections', async (req, reply) => {
    const claims = await requireUser(req, ctx);
    if (!ctx.config.projectionEnabled) return fail(403, 'FEATURE_DISABLED', 'projection is disabled');
    const consent = await ctx.store.getConsent(claims.uid);
    if (consent.opted_in !== 1) {
      ctx.metrics.projection_rejected++;
      return fail(422, 'PROJECTION_REJECTED', 'opted_in=1 required', { code: 'GATE_NOT_OPTED_IN' });
    }
    const validation = validateProjectionPayload(req.body, DEFAULT_RULESET);
    if (!validation.ok || !validation.candidate) {
      ctx.metrics.projection_rejected++;
      return fail(422, 'PROJECTION_REJECTED', 'projection payload rejected', { code: validation.reject_code });
    }
    const idem = requireIdempotency(req);
    if (!await reserveIdempotency(ctx, idem, 'projection', DEFAULT_RULESET.idempotency_ttl_seconds)) {
      reply.code(204);
      return null;
    }
    const payload = validation.candidate;
    const month = payload.contribution_month;
    // 服务端用当月 KMS 盐重算指纹，不信任客户端传入的 case_fingerprint
    await ctx.salt.ensureSalt(month);
    const salt = await ctx.salt.getSalt(month);
    const pseudonymId = derivePseudonymId(salt, claims.uid);
    const serverFingerprint = deriveCaseFingerprint(salt, pseudonymId, month, payload.amount_bucket);
    const candidate: AggEventCandidate = { ...payload, case_fingerprint: serverFingerprint };
    const inserted = await ctx.store.insertAggEvent(candidate);
    if (inserted) {
      ctx.metrics.projection_accepted++;
      await ctx.store.enqueueOutbox('agg_event.closed', candidate.event_id);
    }
    logInfo('projection.result', { inserted, month, outcome: candidate.outcome_code });
    reply.code(204);
    return null;
  });

  app.post('/v1/payment-tickets', async (req) => {
    await requireUser(req, ctx);
    const parsed = ticketSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid payment ticket payload');
    return ctx.tickets.createTicket(parsed.data);
  });

  // ---------- P3-04 E2EE 跨设备同步：服务端仅存不可读密文与公钥 ----------
  app.get('/v1/sync/blobs', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    return {
      blobs: await ctx.store.listSyncBlobs(uid),
      retention_days: await ctx.store.getSyncRetention(uid)
    };
  });

  app.put('/v1/sync/blobs/:blob_id', async (req, reply) => {
    const uid = await requireCloudSync(req, ctx);
    const blobId = String((req.params as Record<string, string>).blob_id);
    if (!BLOB_ID_RE.test(blobId)) return fail(400, 'VALIDATION_FAILED', 'invalid blob_id');
    const parsed = z.object({ ciphertext: z.string().min(16).max(262144), nonce: z.string().min(16).max(24) }).safeParse(req.body);
    if (!parsed.success || !B64_RE.test(parsed.data.ciphertext) || !B64_RE.test(parsed.data.nonce)) {
      return fail(400, 'VALIDATION_FAILED', 'invalid ciphertext envelope');
    }
    await ctx.store.putSyncBlob(uid, blobId, parsed.data.ciphertext, parsed.data.nonce);
    reply.code(204);
    return null;
  });

  app.get('/v1/sync/blobs/:blob_id', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    const blobId = String((req.params as Record<string, string>).blob_id);
    const blob = BLOB_ID_RE.test(blobId) ? await ctx.store.getSyncBlob(uid, blobId) : null;
    if (!blob) return fail(404, 'NOT_FOUND', 'blob not found');
    return blob;
  });

  app.delete('/v1/sync/blobs/:blob_id', async (req, reply) => {
    const uid = await requireCloudSync(req, ctx);
    const blobId = String((req.params as Record<string, string>).blob_id);
    if (BLOB_ID_RE.test(blobId)) await ctx.store.deleteSyncBlob(uid, blobId);
    reply.code(204);
    return null;
  });

  // ---------- 换机/重装 E2EE 恢复：按恢复密钥指纹命名空间隔离，与 uid 解耦 ----------
  app.get('/v1/sync/recovery-blobs', async (req) => {
    await requireUser(req, ctx);
    const recoveryId = String((req.query as Record<string, string | undefined>).recovery_id ?? '');
    if (!RECOVERY_ID_RE.test(recoveryId)) return fail(400, 'VALIDATION_FAILED', 'invalid recovery_id');
    return { blobs: await ctx.store.listRecoveryBlobs(recoveryId) };
  });

  app.put('/v1/sync/recovery-blobs/:blob_id', async (req, reply) => {
    await requireUser(req, ctx);
    const recoveryId = String(req.headers['x-recovery-id'] ?? '');
    if (!RECOVERY_ID_RE.test(recoveryId)) return fail(400, 'VALIDATION_FAILED', 'invalid recovery_id');
    const blobId = String((req.params as Record<string, string>).blob_id);
    if (!BLOB_ID_RE.test(blobId)) return fail(400, 'VALIDATION_FAILED', 'invalid blob_id');
    const parsed = z.object({ ciphertext: z.string().min(16).max(262144), nonce: z.string().min(16).max(24) }).safeParse(req.body);
    if (!parsed.success || !B64_RE.test(parsed.data.ciphertext) || !B64_RE.test(parsed.data.nonce)) {
      return fail(400, 'VALIDATION_FAILED', 'invalid ciphertext envelope');
    }
    await ctx.store.putRecoveryBlob(recoveryId, blobId, parsed.data.ciphertext, parsed.data.nonce);
    reply.code(204);
    return null;
  });

  app.delete('/v1/sync/recovery-blobs/:blob_id', async (req, reply) => {
    await requireUser(req, ctx);
    const recoveryId = String(req.headers['x-recovery-id'] ?? '');
    if (!RECOVERY_ID_RE.test(recoveryId)) return fail(400, 'VALIDATION_FAILED', 'invalid recovery_id');
    const blobId = String((req.params as Record<string, string>).blob_id);
    if (BLOB_ID_RE.test(blobId)) await ctx.store.deleteRecoveryBlob(recoveryId, blobId);
    reply.code(204);
    return null;
  });

  app.post('/v1/sync/pairing-code', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    return ctx.store.issuePairingCode(uid);
  });

  app.get('/v1/sync/devices', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    return { devices: await ctx.store.listSyncDevices(uid) };
  });

  app.post('/v1/sync/devices', async (req, reply) => {
    const uid = await requireCloudSync(req, ctx);
    const parsed = z.object({
      device_id: z.string().min(4).max(64),
      public_key: z.string().min(40).max(48),
      pairing_code: z.string().regex(/^\d{6}$/)
    }).safeParse(req.body);
    if (!parsed.success || !B64_RE.test(parsed.data.public_key)) {
      return fail(400, 'VALIDATION_FAILED', 'invalid pairing payload');
    }
    const paired = await ctx.store.pairSyncDevice(uid, parsed.data.device_id, parsed.data.public_key, parsed.data.pairing_code);
    if (!paired) return fail(403, 'FORBIDDEN', 'invalid or expired pairing code');
    reply.code(201);
    return paired;
  });

  app.delete('/v1/sync/devices/:device_id', async (req, reply) => {
    const uid = await requireCloudSync(req, ctx);
    const deviceId = String((req.params as Record<string, string>).device_id);
    await ctx.store.unpairSyncDevice(uid, deviceId);
    reply.code(204);
    return null;
  });

  app.put('/v1/sync/recovery-key', async (req, reply) => {
    const uid = await requireCloudSync(req, ctx);
    const parsed = z.object({ ciphertext: z.string().min(16).max(2048), nonce: z.string().min(16).max(24) }).safeParse(req.body);
    if (!parsed.success || !B64_RE.test(parsed.data.ciphertext) || !B64_RE.test(parsed.data.nonce)) {
      return fail(400, 'VALIDATION_FAILED', 'invalid recovery escrow envelope');
    }
    await ctx.store.putRecoveryEscrow(uid, parsed.data.ciphertext, parsed.data.nonce);
    reply.code(204);
    return null;
  });

  app.get('/v1/sync/recovery-key', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    return await ctx.store.getRecoveryEscrow(uid) ?? { ciphertext: null, nonce: null };
  });

  app.get('/v1/sync/retention', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    return { retention_days: await ctx.store.getSyncRetention(uid), allowed: [90, 180, 365] };
  });

  app.put('/v1/sync/retention', async (req) => {
    const uid = await requireCloudSync(req, ctx);
    const parsed = z.object({ retention_days: z.number().int().refine((d) => [90, 180, 365].includes(d)) }).safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'retention_days must be 90/180/365');
    await ctx.store.setSyncRetention(uid, parsed.data.retention_days);
    return { retention_days: parsed.data.retention_days };
  });
}

function prometheusMetricsText(ctx: AppContext): string {
  return [
    '# TYPE tuoda_requests_total counter',
    `tuoda_requests_total ${ctx.metrics.requests}`,
    `tuoda_parse_requests_total ${ctx.metrics.parse_requests}`,
    `tuoda_projection_accepted_total ${ctx.metrics.projection_accepted}`,
    `tuoda_projection_rejected_total ${ctx.metrics.projection_rejected}`,
    `tuoda_errors_5xx_total ${ctx.metrics.errors_5xx}`
  ].join('\n') + '\n';
}

function safeJsonArray(value: string): string[] {
  try { const v = JSON.parse(value); return Array.isArray(v) ? v.map(String) : [value]; } catch { return [value]; }
}
