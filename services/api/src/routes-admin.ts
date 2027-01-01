import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { computeBaselineBatch, DEFAULT_RULESET } from '@paybuddy/core';
import { ROLE_SCOPES, slaFor } from './admin-idp.js';
import { fail } from './errors.js';
import { reserveIdempotency, type AppContext } from './context.js';
import { invalidateBaselineCache } from './jobs.js';

function adminGuard(ctx: AppContext, scope: string) {
  return async (req: FastifyRequest): Promise<{ reviewer_ref: string; role: string; scopes: string[] }> => {
    if (!ctx.config.adminEnabled) return fail(403, 'FEATURE_DISABLED', 'admin is disabled');
    const ip = req.ip;
    if (!isAllowedAdminIp(ip, ctx.config.adminIpAllowlist)) return fail(403, 'FORBIDDEN', 'admin IP not allowlisted');
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return fail(401, 'UNAUTHORIZED', 'admin token required');
    const claims = await ctx.auth.verifyAdmin(header.slice(7));
    const scopes = ROLE_SCOPES[claims.role as keyof typeof ROLE_SCOPES] ?? [];
    if (!scopes.includes(scope)) return fail(403, 'FORBIDDEN', `missing scope: ${scope}`);
    return { reviewer_ref: claims.reviewer_ref, role: claims.role, scopes };
  };
}

function isAllowedAdminIp(ip: string, allowlist: string[]): boolean {
  if (allowlist.includes('*')) return true;
  if (allowlist.includes(ip)) return true;
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return false;
  const ipNum = ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
  for (const cidr of allowlist) {
    const [net, bitsStr] = cidr.split('/');
    if (!net || !bitsStr) continue;
    const np = net.split('.').map(Number);
    if (np.length !== 4 || np.some((n) => Number.isNaN(n))) continue;
    const bits = Number(bitsStr);
    if (bits < 0 || bits > 32) continue;
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    const netNum = ((np[0]! << 24) | (np[1]! << 16) | (np[2]! << 8) | np[3]!) >>> 0;
    if ((ipNum & mask) === (netNum & mask)) return true;
  }
  return false;
}

function requireIdem(req: FastifyRequest): string {
  const key = req.headers['idempotency-key'];
  if (typeof key !== 'string' || key.length < 8 || key.length > 128) return fail(400, 'VALIDATION_FAILED', 'Idempotency-Key required');
  return key;
}

const loginSchema = z.object({ sso_code: z.string().min(4), mfa_code: z.string().min(4) });
const decisionSchema = z.object({ item_type: z.enum(['rule', 'pattern']), item_id: z.string().min(1), decision: z.enum(['approved', 'rejected']), reason: z.string().max(500).optional() });
const flagSchema = z.object({ key: z.string().min(1), value: z.string().min(1), reason: z.string().min(2).max(500) });
const rollbackSchema = z.object({ target_version: z.string().min(1), reason: z.string().min(2).max(500) });
const reportResolveSchema = z.object({ action: z.enum(['dismiss', 'unpublish']), reason: z.string().min(2).max(500) });
const staffCreateSchema = z.object({ external_subject: z.string().min(4), role: z.enum(['reviewer', 'operator', 'auditor', 'admin']), approver_ref: z.string().min(2) });
const staffPatchSchema = z.object({ role: z.enum(['reviewer', 'operator', 'auditor', 'admin']).optional(), status: z.enum(['active', 'disabled']).optional(), approver_ref: z.string().min(2), reason: z.string().min(2) });
const ocrSchema = z.object({ provider: z.enum(['self_hosted', 'tencent_cloud', 'wechat_ocr', 'custom']), reason: z.string().max(500).optional() });

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.post('/admin/v1/auth/login', async (req) => {
    if (!ctx.config.adminEnabled) return fail(403, 'FEATURE_DISABLED', 'admin is disabled');
    if (!isAllowedAdminIp(req.ip, ctx.config.adminIpAllowlist)) return fail(403, 'FORBIDDEN', 'admin IP not allowlisted');
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'sso_code and mfa_code required');
    const identity = await ctx.adminIdp.introspect(parsed.data.sso_code, parsed.data.mfa_code);
    const admin_token = await ctx.auth.issueAdminToken(identity.reviewer_ref, identity.role, identity.scopes);
    return { admin_token, expires_in: 900, scopes: identity.scopes, idp_mode: ctx.adminIdp.mode };
  });

  app.get('/admin/v1/moderation/queue', { preHandler: adminGuard(ctx, 'review.read') }, async (req) => {
    const itemType = String((req.query as Record<string, string>).item_type ?? 'rules');
    const items = await ctx.store.moderationQueue(itemType) as Array<Record<string, unknown>>;
    const enriched = items.map((item) => ({
      ...item,
      ...slaFor(item.submitted_at ?? item.created_at),
      reviewers: Array.isArray(item.reviewers) ? item.reviewers : []
    }));
    return { items: enriched, total: enriched.length, sla_hours: 24 };
  });

  app.post('/admin/v1/moderation/decisions', { preHandler: adminGuard(ctx, 'review.decide') }, async (req) => {
    const guard = await adminGuard(ctx, 'review.decide')(req);
    const parsed = decisionSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid decision payload');
    if (parsed.data.decision === 'rejected' && !parsed.data.reason) return fail(400, 'VALIDATION_FAILED', 'reject reason required');
    const idem = requireIdem(req);
    if (!await reserveIdempotency(ctx, idem, 'moderation.decide', DEFAULT_RULESET.idempotency_ttl_seconds)) {
      return fail(409, 'IDEMPOTENCY_CONFLICT', 'duplicate decision request');
    }
    const result = await ctx.store.decideModeration(
      parsed.data.item_type, parsed.data.item_id, parsed.data.decision, parsed.data.reason, guard.reviewer_ref
    );
    if (result.reviewers === 0) return fail(404, 'NOT_FOUND', 'item not found');
    return result;
  });

  app.get('/admin/v1/baseline/batches', { preHandler: adminGuard(ctx, 'baseline.read') }, async () => ({
    batches: await ctx.store.getBaselineBatches()
  }));

  app.get('/admin/v1/baseline/batches/:batch', { preHandler: adminGuard(ctx, 'baseline.read') }, async (req) => {
    const { batch } = req.params as { batch: string };
    const rows = await ctx.store.getBatchSnapshots(batch);
    const meta = (await ctx.store.getBaselineBatches()).find((b) => b.release_batch === batch);
    return { dims: rows[0]?.dims ?? '[]', metrics: rows, gate_report: meta?.gate_report ?? null };
  });

  app.post('/admin/v1/baseline/batches/:batch/publish', { preHandler: adminGuard(ctx, 'baseline.publish') }, async (req, reply) => {
    const { batch } = req.params as { batch: string };
    const idem = requireIdem(req);
    if (!await reserveIdempotency(ctx, idem, 'baseline.publish', DEFAULT_RULESET.idempotency_ttl_seconds)) {
      return fail(409, 'IDEMPOTENCY_CONFLICT', 'duplicate publish request');
    }
    const events = await ctx.store.getAggEventsForBaseline();
    const result = computeBaselineBatch(events, batch, new Date().toISOString(), DEFAULT_RULESET);
    if (!result.publishable) return fail(422, 'BASELINE_GATE_FAILED', 'baseline gate failed', { failed_gates: result.gate_report.filter((g) => !g.pass) });
    await ctx.store.publishBatch(batch, result.released_at, result.snapshots, result.gate_report);
    await invalidateBaselineCache(ctx);
    reply.code(201);
    return { release_batch: batch, status: 'online', gate_report: result.gate_report };
  });

  app.post('/admin/v1/baseline/batches/:batch/offline', { preHandler: adminGuard(ctx, 'baseline.publish') }, async (req, reply) => {
    const { batch } = req.params as { batch: string };
    const body = req.body as { reason?: string };
    if (!body?.reason) return fail(400, 'VALIDATION_FAILED', 'reason required');
    requireIdem(req);
    await ctx.store.offlineBatch(batch, body.reason);
    await invalidateBaselineCache(ctx);
    reply.code(204);
    return null;
  });

  app.get('/admin/v1/flags', { preHandler: adminGuard(ctx, 'system.read') }, async () => ctx.store.getFlags());
  app.patch('/admin/v1/flags', { preHandler: adminGuard(ctx, 'flags.write') }, async (req) => {
    const parsed = flagSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid flag payload');
    const guard = await adminGuard(ctx, 'flags.write')(req);
    requireIdem(req);
    return ctx.store.patchFlag(parsed.data.key, parsed.data.value, parsed.data.reason, guard.reviewer_ref);
  });

  app.post('/admin/v1/ruleset/rollback', { preHandler: adminGuard(ctx, 'flags.write') }, async (req) => {
    const parsed = rollbackSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid rollback payload');
    const guard = await adminGuard(ctx, 'flags.write')(req);
    requireIdem(req);
    const result = await ctx.store.rollbackRuleset(parsed.data.target_version, parsed.data.reason, guard.reviewer_ref);
    await invalidateBaselineCache(ctx);
    return result;
  });

  app.get('/admin/v1/operations/metrics', { preHandler: adminGuard(ctx, 'operations.read') }, async () => ctx.store.getOperationsMetrics());
  app.get('/admin/v1/operations/reports', { preHandler: adminGuard(ctx, 'operations.read') }, async (req) => {
    const status = String((req.query as Record<string, string>).status ?? 'pending');
    return { reports: await ctx.store.listReports(status) };
  });
  app.post('/admin/v1/operations/reports/:report_id/resolve', { preHandler: adminGuard(ctx, 'operations.write') }, async (req) => {
    const parsed = reportResolveSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid resolve payload');
    const guard = await adminGuard(ctx, 'operations.write')(req);
    requireIdem(req);
    const { report_id } = req.params as { report_id: string };
    return ctx.store.resolveReport(report_id, parsed.data.action, parsed.data.reason, guard.reviewer_ref);
  });
  app.post('/admin/v1/community/items/:item_id/unpublish', { preHandler: adminGuard(ctx, 'operations.write') }, async (req, reply) => {
    const guard = await adminGuard(ctx, 'operations.write')(req);
    const body = req.body as { reason?: string };
    if (!body?.reason) return fail(400, 'VALIDATION_FAILED', 'reason required');
    requireIdem(req);
    const { item_id } = req.params as { item_id: string };
    await ctx.store.unpublishItem(item_id, body.reason, guard.reviewer_ref);
    reply.code(204);
    return null;
  });

  app.get('/admin/v1/roles', { preHandler: adminGuard(ctx, 'system.read') }, async () => ({ roles: ROLE_SCOPES }));
  app.get('/admin/v1/staff', { preHandler: adminGuard(ctx, 'staff.read') }, async (req) => ({
    staff: await ctx.store.listStaff(String((req.query as Record<string, string>).status ?? 'all'))
  }));
  app.post('/admin/v1/staff', { preHandler: adminGuard(ctx, 'staff.write') }, async (req) => {
    const parsed = staffCreateSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid staff payload');
    const guard = await adminGuard(ctx, 'staff.write')(req);
    if (guard.reviewer_ref === parsed.data.approver_ref) return fail(403, 'FORBIDDEN', 'dual approval required');
    requireIdem(req);
    return ctx.store.upsertStaff(parsed.data.external_subject, parsed.data.role, parsed.data.approver_ref);
  });
  app.patch('/admin/v1/staff/:reviewer_ref', { preHandler: adminGuard(ctx, 'staff.write') }, async (req) => {
    const parsed = staffPatchSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid staff patch');
    const guard = await adminGuard(ctx, 'staff.write')(req);
    if (guard.reviewer_ref === parsed.data.approver_ref) return fail(403, 'FORBIDDEN', 'dual approval required');
    requireIdem(req);
    const { reviewer_ref } = req.params as { reviewer_ref: string };
    return ctx.store.patchStaff(reviewer_ref, { role: parsed.data.role, status: parsed.data.status }, parsed.data.approver_ref, parsed.data.reason);
  });

  app.get('/admin/v1/system/health', { preHandler: adminGuard(ctx, 'system.read') }, async () => ctx.store.getSystemHealth());
  app.get('/admin/v1/system/ocr', { preHandler: adminGuard(ctx, 'system.read') }, async () => ({ provider: ctx.config.ocrProvider }));
  app.patch('/admin/v1/system/ocr', { preHandler: adminGuard(ctx, 'system.read') }, async (req) => {
    const parsed = ocrSchema.safeParse(req.body);
    if (!parsed.success) return fail(400, 'VALIDATION_FAILED', 'invalid ocr provider');
    const guard = await adminGuard(ctx, 'system.read')(req);
    requireIdem(req);
    return ctx.store.patchOcrProvider(parsed.data.provider, guard.reviewer_ref);
  });
  app.get('/admin/v1/system/outbox', { preHandler: adminGuard(ctx, 'system.read') }, async () => ctx.store.getOutbox());
  app.post('/admin/v1/system/outbox/retry', { preHandler: adminGuard(ctx, 'outbox.retry') }, async (req) => {
    const guard = await adminGuard(ctx, 'outbox.retry')(req);
    requireIdem(req);
    return ctx.store.retryOutbox(guard.reviewer_ref);
  });
  app.get('/admin/v1/system/backups', { preHandler: adminGuard(ctx, 'system.read') }, async () => ctx.store.getBackups());

  app.get('/admin/v1/audit', { preHandler: adminGuard(ctx, 'audit.read') }, async (req) => {
    const q = req.query as Record<string, string>;
    return { records: await ctx.store.getAudit(q.type ?? 'all', q.from, q.to) };
  });
  app.get('/admin/v1/salts', { preHandler: adminGuard(ctx, 'audit.read') }, async (req) => {
    const month = (req.query as Record<string, string>).contribution_month;
    const rows = await ctx.store.listSaltMeta();
    return { rows: month ? rows.filter((r) => r.contribution_month === month) : rows };
  });
}
