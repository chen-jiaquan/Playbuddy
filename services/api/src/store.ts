import { createHash, randomUUID } from 'node:crypto';
import type { AggEventCandidate, BaselineRawEvent, BaselineSnapshotRecord } from '@tuoda/core';
import type { SaltMeta } from './salt.js';
import type { Platform } from './auth.js';
import { DEFAULT_RULESET } from '@tuoda/core';

export interface Flags {
  community_enabled: boolean;
  projection_enabled: boolean;
  community_tab: string;
  ruleset_version: string;
  admin_enabled: boolean;
  admin_baseline_publish: boolean;
}

export interface ConsentState {
  opted_in: number;
  cloud_sync: number;
  policy_version?: string;
  subject_type?: 'personal' | 'enterprise';
}

export interface Store {
  ready(): Promise<{ db: boolean }>;
  resolveIdentity(platform: Platform, externalSubject: string, appId?: string): Promise<string>;
  deleteAccount(uid: string): Promise<void>;
  getConsent(uid: string): Promise<ConsentState>;
  patchConsent(uid: string, patch: Partial<ConsentState>): Promise<ConsentState>;
  reserveIdempotency(key: string, scope: string, ttlSeconds: number): Promise<boolean>;
  insertAggEvent(payload: AggEventCandidate): Promise<boolean>;
  getAggEventsForBaseline(): Promise<BaselineRawEvent[]>;
  seedSaltMeta(meta: SaltMeta): Promise<void>;
  listSaltMeta(): Promise<SaltMeta[]>;
  markSaltDestroyed(month: string, at: string): Promise<void>;
  getPublishedSnapshots(): Promise<BaselineSnapshotRecord[]>;
  getBaselineBatches(): Promise<Array<{ release_batch: string; released_at: string; status: string; gate_report: unknown }>>;
  getBatchSnapshots(batch: string): Promise<BaselineSnapshotRecord[]>;
  publishBatch(batch: string, releasedAt: string, snapshots: BaselineSnapshotRecord[], gateReport: unknown): Promise<void>;
  offlineBatch(batch: string, reason: string): Promise<void>;
  listCommunityItems(tab: string): Promise<unknown[]>;
  createSubmission(type: 'rule' | 'pattern', body: string, sceneTag?: string): Promise<{ item_id: string; status: string }>;
  moderationQueue(itemType: string): Promise<unknown[]>;
  decideModeration(itemType: 'rule' | 'pattern', itemId: string, decision: 'approved' | 'rejected', reason: string | undefined, reviewerRef: string): Promise<{ review_status: string; reviewers: number; audit_id: string }>;
  adopt(itemType: 'rule' | 'pattern', itemId: string): Promise<{ adopt_count: number }>;
  getFlags(): Promise<Flags>;
  patchFlag(key: string, value: string, reason: string, reviewerRef: string): Promise<{ audit_id: string }>;
  rollbackRuleset(version: string, reason: string, reviewerRef: string): Promise<{ ruleset_version: string; etag: string }>;
  getOperationsMetrics(): Promise<unknown>;
  createReport(itemType: 'rule' | 'pattern', itemId: string, reason: string): Promise<{ report_id: string; status: string }>;
  listReports(status: string): Promise<unknown[]>;
  resolveReport(reportId: string, action: 'dismiss' | 'unpublish', reason: string, reviewerRef: string): Promise<{ status: string; audit_id: string }>;
  unpublishItem(itemId: string, reason: string, reviewerRef: string): Promise<void>;
  listStaff(status: string): Promise<unknown[]>;
  upsertStaff(externalSubject: string, role: string, approverRef: string): Promise<{ reviewer_ref: string; status: string }>;
  patchStaff(reviewerRef: string, patch: { role?: string; status?: string }, approverRef: string, reason: string): Promise<{ reviewer_ref: string; status: string; audit_id: string }>;
  getSystemHealth(): Promise<unknown>;
  patchOcrProvider(provider: string, reviewerRef: string): Promise<{ provider: string; audit_id: string }>;
  getOutbox(): Promise<{ pending: number; failed: number; oldest_created_at: string | null }>;
  retryOutbox(reviewerRef: string): Promise<{ requeued: number; audit_id: string }>;
  getBackups(): Promise<unknown>;
  getAudit(type: string, from?: string, to?: string): Promise<unknown[]>;
  enqueueOutbox(eventType: string, payloadRef: string): Promise<void>;
  putSyncBlob(uid: string, blobId: string, ciphertext: string, nonce: string): Promise<void>;
  getSyncBlob(uid: string, blobId: string): Promise<{ blob_id: string; ciphertext: string; nonce: string; updated_at: string } | null>;
  listSyncBlobIds(uid: string): Promise<string[]>;
  listSyncBlobs(uid: string): Promise<Array<{ blob_id: string; ciphertext: string; nonce: string; updated_at: string }>>;
  deleteSyncBlob(uid: string, blobId: string): Promise<void>;
  deleteSyncBlobs(uid: string): Promise<void>;
  issuePairingCode(uid: string): Promise<{ pairing_code: string; expires_at: string }>;
  pairSyncDevice(uid: string, deviceId: string, publicKey: string, pairingCode: string): Promise<{ device_id: string; paired_at: string } | null>;
  listSyncDevices(uid: string): Promise<Array<{ device_id: string; public_key: string; paired_at: string }>>;
  unpairSyncDevice(uid: string, deviceId: string): Promise<void>;
  putRecoveryEscrow(uid: string, ciphertext: string, nonce: string): Promise<void>;
  getRecoveryEscrow(uid: string): Promise<{ ciphertext: string; nonce: string } | null>;
  getSyncRetention(uid: string): Promise<number>;
  setSyncRetention(uid: string, days: number): Promise<void>;
  putRecoveryBlob(recoveryId: string, blobId: string, ciphertext: string, nonce: string): Promise<void>;
  listRecoveryBlobs(recoveryId: string): Promise<Array<{ blob_id: string; ciphertext: string; nonce: string; updated_at: string }>>;
  deleteRecoveryBlob(recoveryId: string, blobId: string): Promise<void>;
  deleteRecoveryBlobs(recoveryId: string): Promise<void>;
  pruneExpiredSyncBlobs(days: number | null, now?: string): Promise<number>;
}

const nowIso = () => new Date().toISOString();

/** 内存实现：单元测试与本地无数据库开发使用；生产使用 PgStore */
export class MemoryStore implements Store {
  private identities = new Map<string, string>(); // `${platform}:${appId}:${externalSubject}` -> uid
  private readonly policyVersion: string;
  private readonly subjectType: 'personal' | 'enterprise';
  private consents = new Map<string, ConsentState>();
  private idem = new Map<string, number>();
  private agg = new Map<string, AggEventCandidate>();
  private salts = new Map<string, SaltMeta>();
  private batches = new Map<string, { release_batch: string; released_at: string; status: string; gate_report: unknown; offline_reason?: string }>();
  private snapshots = new Map<string, BaselineSnapshotRecord>();
  private rules = new Map<string, Record<string, unknown>>();
  private patterns = new Map<string, Record<string, unknown>>();
  private reviews = new Map<string, Set<string>>();
  private flags: Flags = {
    community_enabled: false, projection_enabled: false, community_tab: 'rules',
    ruleset_version: DEFAULT_RULESET.version, admin_enabled: false, admin_baseline_publish: false
  };
  private audit: Array<Record<string, unknown>> = [];
  private reports = new Map<string, Record<string, unknown>>();
  private staff = new Map<string, Record<string, unknown>>();
  private outbox: Array<{ outbox_id: string; event_type: string; payload_ref: string; created_at: string; published_at: string | null; attempt_count: number }> = [];
  private ocrProvider = 'self_hosted';

  constructor(policyVersion = 'v1-personal', subjectType: 'personal' | 'enterprise' = 'personal') {
    this.policyVersion = policyVersion;
    this.subjectType = subjectType;
  }

  async ready(): Promise<{ db: boolean }> { return { db: true }; }

  async resolveIdentity(platform: Platform, externalSubject: string, appId = ''): Promise<string> {
    const k = `${platform}:${appId}:${externalSubject}`;
    let uid = this.identities.get(k);
    if (!uid) {
      const h = createHash('sha256').update(k).digest('hex');
      uid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
      this.identities.set(k, uid);
      this.consents.set(uid, { opted_in: 0, cloud_sync: 0, policy_version: this.policyVersion, subject_type: this.subjectType });
    }
    return uid;
  }

  async deleteAccount(uid: string): Promise<void> {
    for (const [k, v] of this.identities) if (v === uid) this.identities.delete(k);
    this.consents.delete(uid);
    await this.deleteSyncBlobs(uid);
  }

  async getConsent(uid: string): Promise<ConsentState> {
    return this.consents.get(uid) ?? { opted_in: 0, cloud_sync: 0, policy_version: this.policyVersion, subject_type: this.subjectType };
  }

  async patchConsent(uid: string, patch: Partial<ConsentState>): Promise<ConsentState> {
    const cur = await this.getConsent(uid);
    const next: ConsentState = {
      opted_in: patch.opted_in ?? cur.opted_in,
      cloud_sync: patch.cloud_sync ?? cur.cloud_sync,
      policy_version: cur.policy_version ?? this.policyVersion,
      subject_type: cur.subject_type ?? this.subjectType
    };
    this.consents.set(uid, next);
    return next;
  }

  async reserveIdempotency(key: string, scope: string, ttlSeconds: number): Promise<boolean> {
    const now = Date.now();
    const fullKey = `${scope}:${key}`;
    const exp = this.idem.get(fullKey);
    if (exp && exp > now) return false;
    this.idem.set(fullKey, now + ttlSeconds * 1000);
    return true;
  }

  async insertAggEvent(payload: AggEventCandidate): Promise<boolean> {
    const k = `${payload.case_fingerprint}:${payload.outcome_code}:${payload.contribution_month}`;
    for (const existing of this.agg.values()) {
      if (`${existing.case_fingerprint}:${existing.outcome_code}:${existing.contribution_month}` === k) return false;
    }
    this.agg.set(payload.event_id, payload);
    return true;
  }

  async getAggEventsForBaseline(): Promise<BaselineRawEvent[]> {
    return [...this.agg.values()].map((e) => ({
      contribution_month: e.contribution_month, amount_bucket: e.amount_bucket,
      term_bucket: e.term_bucket, blocker_code: e.blocker_code, overdue_bucket: e.overdue_bucket,
      days_to_pay: e.days_to_pay, outcome_code: e.outcome_code,
      relation_damage_score: e.relation_damage_score
    }));
  }

  async seedSaltMeta(meta: SaltMeta): Promise<void> { this.salts.set(meta.contribution_month, meta); }
  async listSaltMeta(): Promise<SaltMeta[]> { return [...this.salts.values()]; }
  async markSaltDestroyed(month: string, at: string): Promise<void> {
    const m = this.salts.get(month);
    if (m) { m.destroyed_at = at; this.salts.set(month, m); }
  }

  async getPublishedSnapshots(): Promise<BaselineSnapshotRecord[]> {
    return [...this.snapshots.values()].filter((s) => s.status === 'online');
  }
  async getBaselineBatches() { return [...this.batches.values()]; }
  async getBatchSnapshots(batch: string) { return [...this.snapshots.values()].filter((s) => s.release_batch === batch); }

  async publishBatch(batch: string, releasedAt: string, snapshots: BaselineSnapshotRecord[], gateReport: unknown): Promise<void> {
    this.batches.set(batch, { release_batch: batch, released_at: releasedAt, status: 'online', gate_report: gateReport });
    snapshots.forEach((s) => this.snapshots.set(s.snapshot_id, { ...s, status: 'online' }));
    this.audit.push({ audit_id: randomUUID(), reviewer_ref: 'operator', action: 'baseline.publish', target_ref: batch, decided_at: nowIso() });
    await this.enqueueOutbox('baseline.released', batch);
  }

  async offlineBatch(batch: string, reason: string): Promise<void> {
    const b = this.batches.get(batch);
    if (b) { b.status = 'offline'; b.offline_reason = reason; this.batches.set(batch, b); }
    for (const s of this.snapshots.values()) if (s.release_batch === batch) s.status = 'offline';
    this.audit.push({ audit_id: randomUUID(), reviewer_ref: 'operator', action: 'baseline.offline', target_ref: batch, reason, decided_at: nowIso() });
  }

  async listCommunityItems(tab: string): Promise<unknown[]> {
    if (tab === 'rules') return [...this.rules.values()].filter((r) => r.review_status === 'approved');
    if (tab === 'patterns') return [...this.patterns.values()].filter((r) => r.review_status === 'approved');
    return [];
  }

  async createSubmission(type: 'rule' | 'pattern', body: string, sceneTag?: string): Promise<{ item_id: string; status: string }> {
    const id = `${type}-${randomUUID().slice(0, 8)}`;
    const item = {
      [type === 'rule' ? 'rule_id' : 'pattern_id']: id, body, scene_tag: sceneTag ?? null,
      redline_check: 'pass', review_status: 'pending', submitted_at: nowIso(), published_at: null, adopt_count: 0,
      ...(type === 'pattern' ? { blocker_code: '其他', tone_level: 1, reading_preview: '', reply_playbooks: '[]', sample_n: 0 } : {})
    };
    if (type === 'rule') this.rules.set(id, item); else this.patterns.set(id, item);
    return { item_id: id, status: 'pending' };
  }

  async moderationQueue(itemType: string): Promise<unknown[]> {
    const source = itemType === 'patterns' ? this.patterns : this.rules;
    return [...source.values()].filter((r) => r.review_status === 'pending').map((r) => ({
      ...r, reviewers: [...(this.reviews.get(String(r.rule_id ?? r.pattern_id)) ?? [])]
    }));
  }

  async decideModeration(itemType: 'rule' | 'pattern', itemId: string, decision: 'approved' | 'rejected', reason: string | undefined, reviewerRef: string) {
    const source = itemType === 'rule' ? this.rules : this.patterns;
    const item = source.get(itemId);
    if (!item) return { review_status: 'not_found', reviewers: 0, audit_id: '' };
    const key = `${itemType}:${itemId}`;
    const reviewers = this.reviews.get(key) ?? new Set<string>();
    if (reviewers.has(reviewerRef)) return { review_status: 'duplicate_reviewer', reviewers: reviewers.size, audit_id: '' };
    reviewers.add(reviewerRef);
    this.reviews.set(key, reviewers);
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'moderation.decide', target_ref: itemId, reason, decided_at: nowIso() });
    if (decision === 'rejected' || reviewers.size >= 2) {
      item.review_status = decision === 'approved' ? 'approved' : 'rejected';
      if (decision === 'approved') item.published_at = nowIso();
      source.set(itemId, item);
      if (decision === 'approved') await this.enqueueOutbox('community.approved', itemId);
    }
    return { review_status: String(item.review_status), reviewers: reviewers.size, audit_id };
  }

  async adopt(itemType: 'rule' | 'pattern', itemId: string): Promise<{ adopt_count: number }> {
    const source = itemType === 'rule' ? this.rules : this.patterns;
    const item = source.get(itemId);
    if (!item) return { adopt_count: 0 };
    item.adopt_count = Number(item.adopt_count ?? 0) + 1;
    return { adopt_count: Number(item.adopt_count) };
  }

  async getFlags(): Promise<Flags> { return { ...this.flags }; }

  async patchFlag(key: string, value: string, reason: string, reviewerRef: string): Promise<{ audit_id: string }> {
    const allowed = new Set(Object.keys(this.flags));
    if (!allowed.has(key)) throw new Error(`UNKNOWN_FLAG:${key}`);
    (this.flags as unknown as Record<string, unknown>)[key] = value === 'true' ? true : value === 'false' ? false : value;
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'flag.update', target_ref: key, reason, decided_at: nowIso() });
    return { audit_id };
  }

  async rollbackRuleset(version: string, reason: string, reviewerRef: string) {
    this.flags.ruleset_version = version;
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'ruleset.rollback', target_ref: version, reason, decided_at: nowIso() });
    return { ruleset_version: version, etag: `"${version}"` };
  }

  async getOperationsMetrics() {
    return {
      hesitation_median: 42, summary_edit_rate: 0.18,
      moderation_sla_rate: 0.96, opt_in_rate: 0.31, projection_reject_rate: 0.04
    };
  }

  async createReport(itemType: 'rule' | 'pattern', itemId: string, reason: string) {
    const report_id = `report-${randomUUID().slice(0, 8)}`;
    this.reports.set(report_id, {
      report_id, item_type: itemType, item_id: itemId, reason_code: reason.slice(0, 100),
      status: 'pending', created_at: nowIso(), resolved_at: null, resolution: null
    });
    return { report_id, status: 'pending' };
  }

  async listReports(status: string): Promise<unknown[]> {
    return [...this.reports.values()].filter((r) => status === 'all' || r.status === status);
  }

  async resolveReport(reportId: string, action: 'dismiss' | 'unpublish', reason: string, reviewerRef: string) {
    const r = this.reports.get(reportId);
    if (r) { r.status = 'resolved'; r.resolution = action; r.resolved_at = nowIso(); }
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'flag.update', target_ref: reportId, reason, decided_at: nowIso() });
    return { status: 'resolved', audit_id };
  }

  async unpublishItem(itemId: string, reason: string, reviewerRef: string): Promise<void> {
    for (const source of [this.rules, this.patterns]) {
      const item = source.get(itemId);
      if (item) { item.review_status = 'unpublished'; source.set(itemId, item); }
    }
    this.audit.push({ audit_id: randomUUID(), reviewer_ref: reviewerRef, action: 'community.unpublish', target_ref: itemId, reason, decided_at: nowIso() });
  }

  async listStaff(status: string): Promise<unknown[]> {
    return [...this.staff.values()].filter((s) => status === 'all' || s.status === status);
  }

  async upsertStaff(externalSubject: string, role: string, approverRef: string) {
    const reviewer_ref = `staff-${randomUUID().slice(0, 8)}`;
    this.staff.set(reviewer_ref, { reviewer_ref, role, mfa_enabled: true, status: 'pending_approval', approver_ref: approverRef, external_subject: externalSubject });
    this.audit.push({ audit_id: randomUUID(), reviewer_ref: approverRef, action: 'staff.create', target_ref: reviewer_ref, decided_at: nowIso() });
    return { reviewer_ref, status: 'pending_approval' };
  }

  async patchStaff(reviewerRef: string, patch: { role?: string; status?: string }, approverRef: string, reason: string) {
    const s = this.staff.get(reviewerRef);
    if (s) { if (patch.role) s.role = patch.role; if (patch.status) s.status = patch.status; this.staff.set(reviewerRef, s); }
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: approverRef, action: 'staff.update', target_ref: reviewerRef, reason, decided_at: nowIso() });
    return { reviewer_ref: reviewerRef, status: String(s?.status ?? 'unknown'), audit_id };
  }

  async getSystemHealth() {
    return { api: [{ instance: 'local', readyz: true, p95_ms: 12 }], worker: [{ leader: true, lock_ttl: 60 }], ocr: { provider: this.ocrProvider, healthy: true, p95_ms: 0 } };
  }

  async patchOcrProvider(provider: string, reviewerRef: string) {
    const allowed = ['self_hosted', 'tencent_cloud', 'wechat_ocr', 'custom'];
    if (!allowed.includes(provider)) throw new Error('OCR_PROVIDER_NOT_ALLOWED');
    this.ocrProvider = provider;
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'ocr.provider.update', target_ref: provider, decided_at: nowIso() });
    return { provider, audit_id };
  }

  async getOutbox() {
    const pending = this.outbox.filter((o) => !o.published_at);
    return { pending: pending.length, failed: 0, oldest_created_at: pending[0]?.created_at ?? null };
  }

  async retryOutbox(reviewerRef: string) {
    const requeued = this.outbox.filter((o) => !o.published_at).length;
    const audit_id = randomUUID();
    this.audit.push({ audit_id, reviewer_ref: reviewerRef, action: 'outbox.retry', decided_at: nowIso() });
    return { requeued, audit_id };
  }

  async getBackups() { return { last_backup_at: null, retention_days: 30, restore_drill_at: null }; }
  async getAudit(type: string, from?: string, to?: string): Promise<unknown[]> {
    return this.audit.filter((a) => (type === 'all' || String(a.action).startsWith(type))
      && (!from || String(a.decided_at) >= from) && (!to || String(a.decided_at) <= to));
  }

  async enqueueOutbox(eventType: string, payloadRef: string): Promise<void> {
    this.outbox.push({ outbox_id: randomUUID(), event_type: eventType, payload_ref: payloadRef, created_at: nowIso(), published_at: null, attempt_count: 0 });
  }

  private syncBlobs = new Map<string, { blob_id: string; ciphertext: string; nonce: string; updated_at: string }>();
  private syncDevices = new Map<string, { device_id: string; public_key: string; paired_at: string }>();
  private syncPairings = new Map<string, { code_hash: string; expires_at: string }>();
  private syncEscrows = new Map<string, { ciphertext: string; nonce: string }>();
  private syncRetention = new Map<string, number>();
  private recoveryBlobs = new Map<string, { blob_id: string; ciphertext: string; nonce: string; updated_at: string }>();

  async putSyncBlob(uid: string, blobId: string, ciphertext: string, nonce: string): Promise<void> {
    this.syncBlobs.set(`${uid}:${blobId}`, { blob_id: blobId, ciphertext, nonce, updated_at: nowIso() });
  }
  async getSyncBlob(uid: string, blobId: string) {
    return this.syncBlobs.get(`${uid}:${blobId}`) ?? null;
  }
  async listSyncBlobIds(uid: string): Promise<string[]> {
    return [...this.syncBlobs.keys()].filter((k) => k.startsWith(`${uid}:`)).map((k) => k.slice(uid.length + 1));
  }
  async listSyncBlobs(uid: string) {
    return [...this.syncBlobs.entries()]
      .filter(([k]) => k.startsWith(`${uid}:`))
      .map(([, v]) => ({ ...v }));
  }
  async deleteSyncBlob(uid: string, blobId: string): Promise<void> {
    this.syncBlobs.delete(`${uid}:${blobId}`);
  }
  async deleteSyncBlobs(uid: string): Promise<void> {
    for (const k of [...this.syncBlobs.keys()]) if (k.startsWith(`${uid}:`)) this.syncBlobs.delete(k);
  }
  async issuePairingCode(uid: string) {
    const pairing_code = String(Math.floor(100000 + Math.random() * 900000));
    const expires_at = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    this.syncPairings.set(uid, { code_hash: createHash('sha256').update(pairing_code).digest('hex'), expires_at });
    return { pairing_code, expires_at };
  }
  async pairSyncDevice(uid: string, deviceId: string, publicKey: string, pairingCode: string) {
    const p = this.syncPairings.get(uid);
    if (!p || p.expires_at < nowIso() || p.code_hash !== createHash('sha256').update(pairingCode).digest('hex')) return null;
    this.syncPairings.delete(uid);
    const paired_at = nowIso();
    this.syncDevices.set(`${uid}:${deviceId}`, { device_id: deviceId, public_key: publicKey, paired_at });
    return { device_id: deviceId, paired_at };
  }
  async listSyncDevices(uid: string) {
    return [...this.syncDevices.entries()]
      .filter(([k]) => k.startsWith(`${uid}:`))
      .map(([, v]) => ({ ...v }));
  }
  async unpairSyncDevice(uid: string, deviceId: string): Promise<void> {
    this.syncDevices.delete(`${uid}:${deviceId}`);
  }
  async putRecoveryEscrow(uid: string, ciphertext: string, nonce: string): Promise<void> {
    this.syncEscrows.set(uid, { ciphertext, nonce });
  }
  async getRecoveryEscrow(uid: string) {
    return this.syncEscrows.get(uid) ?? null;
  }
  async getSyncRetention(uid: string): Promise<number> {
    return this.syncRetention.get(uid) ?? 90;
  }
  async setSyncRetention(uid: string, days: number): Promise<void> {
    this.syncRetention.set(uid, days);
  }
  async putRecoveryBlob(recoveryId: string, blobId: string, ciphertext: string, nonce: string): Promise<void> {
    this.recoveryBlobs.set(`${recoveryId}:${blobId}`, { blob_id: blobId, ciphertext, nonce, updated_at: nowIso() });
  }
  async listRecoveryBlobs(recoveryId: string) {
    return [...this.recoveryBlobs.entries()]
      .filter(([k]) => k.startsWith(`${recoveryId}:`))
      .map(([, v]) => ({ ...v }));
  }
  async deleteRecoveryBlob(recoveryId: string, blobId: string): Promise<void> {
    this.recoveryBlobs.delete(`${recoveryId}:${blobId}`);
  }
  async deleteRecoveryBlobs(recoveryId: string): Promise<void> {
    for (const k of [...this.recoveryBlobs.keys()]) if (k.startsWith(`${recoveryId}:`)) this.recoveryBlobs.delete(k);
  }
  async pruneExpiredSyncBlobs(days: number | null, now = nowIso()): Promise<number> {
    if (days === null) {
      let pruned = 0;
      for (const uid of new Set([...this.syncBlobs.keys(), ...this.syncRetention.keys()].map((k) => k.split(':')[0] ?? ''))) {
        pruned += await this.pruneExpiredSyncBlobs(await this.getSyncRetention(uid), now);
      }
      const cutoff = new Date(new Date(now).getTime() - 90 * 86400000).toISOString();
      for (const [k, v] of [...this.recoveryBlobs.entries()]) {
        if (v.updated_at < cutoff) { this.recoveryBlobs.delete(k); pruned++; }
      }
      return pruned;
    }
    const cutoff = new Date(new Date(now).getTime() - days * 86400000).toISOString();
    let pruned = 0;
    for (const [k, v] of [...this.syncBlobs.entries()]) {
      if (v.updated_at < cutoff) { this.syncBlobs.delete(k); pruned++; }
    }
    for (const [k, v] of [...this.recoveryBlobs.entries()]) {
      if (v.updated_at < cutoff) { this.recoveryBlobs.delete(k); pruned++; }
    }
    return pruned;
  }
}
