import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { DEFAULT_RULESET, type AggEventCandidate, type BaselineRawEvent, type BaselineSnapshotRecord } from '@tuoda/core';
import type { Platform } from './auth.js';
import type { SaltMeta } from './salt.js';
import type { ConsentState, Flags, Store } from './store.js';

type Role = 'app_api' | 'app_worker' | 'pb_admin_ro';
const { Pool } = pg;

/** PostgreSQL 实现：每个事务显式 SET LOCAL ROLE，把三域边界下沉到数据库层 */
export class PgStore implements Store {
  private readonly pool: pg.Pool;

  private readonly policyVersion: string;
  private readonly subjectType: 'personal' | 'enterprise';

  constructor(databaseUrl: string, policyVersion = 'v1-personal', subjectType: 'personal' | 'enterprise' = 'personal') {
    this.pool = new Pool({ connectionString: databaseUrl, max: 10, idleTimeoutMillis: 30000 });
    this.policyVersion = policyVersion;
    this.subjectType = subjectType;
  }

  private async tx<T>(role: Role, uid: string | null, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${role}`);
      if (uid) await client.query(`SELECT set_config('app.uid', $1, true)`, [uid]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async ready(): Promise<{ db: boolean }> {
    const r = await this.pool.query('SELECT 1 AS ok');
    return { db: r.rows[0]?.ok === 1 };
  }

  async resolveIdentity(platform: Platform, externalSubject: string, appId = ''): Promise<string> {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query('SELECT pb_resolve_uid($1, $2, $3, $4, $5) AS uid',
        [platform, externalSubject, appId, this.policyVersion, this.subjectType]);
      return String(r.rows[0]!.uid);
    });
  }

  async deleteAccount(uid: string): Promise<void> {
    return this.tx('app_api', uid, async (c) => {
      await c.query('SELECT pb_delete_account($1)', [uid]);
      await c.query('DELETE FROM sync_blob WHERE uid=$1', [uid]);
    });
  }

  async getConsent(uid: string): Promise<ConsentState> {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT opted_in, cloud_sync, policy_version, subject_type FROM user_consent WHERE uid=$1', [uid]);
      return {
        opted_in: Number(r.rows[0]?.opted_in ?? 0),
        cloud_sync: Number(r.rows[0]?.cloud_sync ?? 0),
        policy_version: String(r.rows[0]?.policy_version ?? this.policyVersion),
        subject_type: (r.rows[0]?.subject_type ?? this.subjectType) as 'personal' | 'enterprise'
      };
    });
  }

  async patchConsent(uid: string, patch: Partial<ConsentState>): Promise<ConsentState> {
    return this.tx('app_api', uid, async (c) => {
      const cur = await c.query('SELECT opted_in, cloud_sync, policy_version, subject_type FROM user_consent WHERE uid=$1', [uid]);
      const opted = patch.opted_in ?? Number(cur.rows[0]?.opted_in ?? 0);
      const sync = patch.cloud_sync ?? Number(cur.rows[0]?.cloud_sync ?? 0);
      const policyVersion = String(cur.rows[0]?.policy_version ?? this.policyVersion);
      const subjectType = (cur.rows[0]?.subject_type ?? this.subjectType) as 'personal' | 'enterprise';
      await c.query(
        `INSERT INTO user_consent(uid, opted_in, cloud_sync, policy_version, subject_type, updated_at)
         VALUES ($1,$2,$3,$4,$5,now()::text)
         ON CONFLICT (uid) DO UPDATE SET opted_in=EXCLUDED.opted_in, cloud_sync=EXCLUDED.cloud_sync,
           policy_version=user_consent.policy_version, subject_type=user_consent.subject_type,
           updated_at=EXCLUDED.updated_at`,
        [uid, opted, sync, policyVersion, subjectType]
      );
      return { opted_in: opted, cloud_sync: sync, policy_version: policyVersion, subject_type: subjectType };
    });
  }

  async reserveIdempotency(key: string, scope: string, ttlSeconds: number): Promise<boolean> {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query(
        `INSERT INTO idempotency_keys(idem_key, scope, created_at, expires_at)
         VALUES ($1,$2,now()::text, (now() + ($3 || ' seconds')::interval)::text)
         ON CONFLICT (idem_key) DO NOTHING RETURNING idem_key`,
        [key, scope, String(ttlSeconds)]
      );
      return r.rowCount === 1;
    });
  }

  async insertAggEvent(p: AggEventCandidate): Promise<boolean> {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query(
        `INSERT INTO agg_event(event_id, case_fingerprint, contribution_month, amount_bucket, term_bucket,
           client_type_coarse, overdue_bucket, blocker_code, timing_choice, tone_level, action_params,
           used_pattern_ids, outcome_code, days_to_pay, relation_damage_score, emitted_flag, opted_in, uploaded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1,1,$16)
         ON CONFLICT (case_fingerprint, outcome_code, contribution_month) DO NOTHING RETURNING event_id`,
        [p.event_id, p.case_fingerprint, p.contribution_month, p.amount_bucket, p.term_bucket,
          p.client_type_coarse, p.overdue_bucket, p.blocker_code, p.timing_choice, p.tone_level,
          p.action_params, JSON.stringify(p.used_pattern_ids), p.outcome_code, p.days_to_pay,
          p.relation_damage_score, p.uploaded_at]
      );
      return r.rowCount === 1;
    });
  }

  async getAggEventsForBaseline(): Promise<BaselineRawEvent[]> {
    return this.tx('app_worker', null, async (c) => {
      const r = await c.query(
        `SELECT contribution_month, amount_bucket, term_bucket, blocker_code, overdue_bucket,
                days_to_pay, outcome_code, relation_damage_score FROM agg_event WHERE opted_in=1`
      );
      return r.rows.map((row) => ({
        contribution_month: row.contribution_month,
        amount_bucket: row.amount_bucket, term_bucket: row.term_bucket,
        blocker_code: row.blocker_code, overdue_bucket: row.overdue_bucket,
        days_to_pay: row.days_to_pay === null ? null : Number(row.days_to_pay),
        outcome_code: row.outcome_code,
        relation_damage_score: row.relation_damage_score === null ? null : Number(row.relation_damage_score)
      })) as BaselineRawEvent[];
    });
  }

  async seedSaltMeta(m: SaltMeta): Promise<void> {
    return this.tx('app_worker', null, (c) => c.query(
      `INSERT INTO monthly_salt_meta(contribution_month, created_at, destroy_after, destroyed_at, kms_key_ref)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (contribution_month) DO NOTHING`,
      [m.contribution_month, m.created_at, m.destroy_after, m.destroyed_at, m.kms_key_ref]
    ).then(() => undefined));
  }

  async listSaltMeta(): Promise<SaltMeta[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT * FROM monthly_salt_meta ORDER BY contribution_month DESC');
      return r.rows as SaltMeta[];
    });
  }

  async markSaltDestroyed(month: string, at: string): Promise<void> {
    return this.tx('app_worker', null, (c) => c.query(
      'UPDATE monthly_salt_meta SET destroyed_at=$2 WHERE contribution_month=$1', [month, at]
    ).then(() => undefined));
  }

  async getPublishedSnapshots(): Promise<BaselineSnapshotRecord[]> {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query("SELECT * FROM baseline_snapshot WHERE status='online'");
      return r.rows as BaselineSnapshotRecord[];
    });
  }

  async getBaselineBatches() {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT release_batch, released_at, status, gate_report FROM baseline_batches ORDER BY released_at DESC');
      return r.rows.map((x) => ({ ...x, gate_report: safeJson(x.gate_report) }));
    });
  }

  async getBatchSnapshots(batch: string): Promise<BaselineSnapshotRecord[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT * FROM baseline_snapshot WHERE release_batch=$1', [batch]);
      return r.rows as BaselineSnapshotRecord[];
    });
  }

  async publishBatch(batch: string, releasedAt: string, snapshots: BaselineSnapshotRecord[], gateReport: unknown): Promise<void> {
    return this.tx('app_worker', null, async (c) => {
      await c.query(
        `INSERT INTO baseline_batches(release_batch, released_at, status, gate_report) VALUES ($1,$2,'online',$3)
         ON CONFLICT (release_batch) DO UPDATE SET status='online', gate_report=EXCLUDED.gate_report`,
        [batch, releasedAt, JSON.stringify(gateReport)]
      );
      for (const s of snapshots) {
        await c.query(
          `INSERT INTO baseline_snapshot(snapshot_id, release_batch, released_at, dims, metric_code, n,
             value_rounded, p25, p75, suppress_flag, status, sample_note, gate_report)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'online',$11,$12)
           ON CONFLICT (snapshot_id) DO NOTHING`,
          [s.snapshot_id, s.release_batch, s.released_at, Array.isArray(s.dims) ? JSON.stringify(s.dims) : s.dims,
            s.metric_code, s.n, s.value_rounded, s.p25, s.p75, s.suppress_flag, s.sample_note, s.gate_report]
        );
      }
      await c.query(
        `INSERT INTO event_outbox(outbox_id, event_type, payload_ref, created_at)
         VALUES ($1,'baseline.released',$2,now()::text)`,
        [randomUUID(), batch]
      );
    });
  }

  async offlineBatch(batch: string, reason: string): Promise<void> {
    return this.tx('app_worker', null, async (c) => {
      await c.query("UPDATE baseline_batches SET status='offline', offline_reason=$2 WHERE release_batch=$1", [batch, reason]);
      await c.query("UPDATE baseline_snapshot SET status='offline' WHERE release_batch=$1", [batch]);
    });
  }

  async listCommunityItems(tab: string): Promise<unknown[]> {
    return this.tx('app_api', null, async (c) => {
      if (tab === 'rules') return (await c.query("SELECT * FROM community_rule WHERE review_status='approved'")).rows;
      if (tab === 'patterns') return (await c.query("SELECT * FROM community_pattern WHERE review_status='approved'")).rows;
      return [];
    });
  }

  async createSubmission(type: 'rule' | 'pattern', body: string, sceneTag?: string): Promise<{ item_id: string; status: string }> {
    const id = `${type}-${randomUUID().slice(0, 8)}`;
    return this.tx('app_api', null, async (c) => {
      if (type === 'rule') {
        await c.query(
          `INSERT INTO community_rule(rule_id, body, scene_tag, redline_check, review_status, submitted_at, published_at)
           VALUES ($1,$2,$3,'pass','pending',now()::text,NULL)`, [id, body, sceneTag ?? null]
        );
      } else {
        await c.query(
          `INSERT INTO community_pattern(pattern_id, blocker_code, tone_level, body_template, reading_preview,
             reply_playbooks, redline_check, review_status, published_at)
           VALUES ($1,'其他',1,$2,'待复核预演','[]','pass','pending',now()::text,NULL)`, [id, body]
        );
      }
      return { item_id: id, status: 'pending' };
    });
  }

  async moderationQueue(itemType: string): Promise<unknown[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const table = itemType === 'patterns' ? 'community_pattern' : 'community_rule';
      const r = await c.query(`SELECT * FROM ${table} WHERE review_status='pending'`);
      const items: unknown[] = [];
      for (const row of r.rows) {
        const reviews = await c.query('SELECT reviewer_ref FROM moderation_audit WHERE item_id=$1', [row.rule_id ?? row.pattern_id]);
        items.push({ ...row, reviewers: reviews.rows.map((x) => x.reviewer_ref) });
      }
      return items;
    });
  }

  async decideModeration(itemType: 'rule' | 'pattern', itemId: string, decision: 'approved' | 'rejected', reason: string | undefined, reviewerRef: string) {
    const audit_id = randomUUID();
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query(
        `INSERT INTO moderation_audit(audit_id, item_type, item_id, reviewer_ref, decision, reason, decided_at)
         VALUES ($1,$2,$3,$4,$5,$6,now()::text)`,
        [audit_id, itemType, itemId, reviewerRef, decision, reason ?? null]
      );
      const r = await c.query('SELECT COUNT(DISTINCT reviewer_ref)::int AS cnt FROM moderation_audit WHERE item_id=$1 AND decision=$2', [itemId, 'approved']);
      const reviewers = Number(r.rows[0]?.cnt ?? 0);
      const table = itemType === 'rule' ? 'community_rule' : 'community_pattern';
      const pk = itemType === 'rule' ? 'rule_id' : 'pattern_id';
      let status = 'pending';
      if (decision === 'rejected' || reviewers >= 2) {
        status = decision === 'approved' ? 'approved' : 'rejected';
        await c.query(`UPDATE ${table} SET review_status=$2, published_at=CASE WHEN $2='approved' THEN now()::text ELSE published_at END WHERE ${pk}=$1`, [itemId, status]);
        if (decision === 'approved') {
          await c.query(`INSERT INTO event_outbox(outbox_id, event_type, payload_ref, created_at) VALUES ($1,'community.approved',$2,now()::text)`, [randomUUID(), itemId]);
        }
      }
      return { review_status: status, reviewers, audit_id };
    });
  }

  async adopt(itemType: 'rule' | 'pattern', itemId: string): Promise<{ adopt_count: number }> {
    return this.tx('app_api', null, async (c) => {
      const table = itemType === 'rule' ? 'community_rule' : 'community_pattern';
      const pk = itemType === 'rule' ? 'rule_id' : 'pattern_id';
      const r = await c.query(`UPDATE ${table} SET adopt_count=adopt_count+1 WHERE ${pk}=$1 RETURNING adopt_count`, [itemId]);
      return { adopt_count: Number(r.rows[0]?.adopt_count ?? 0) };
    });
  }

  async getFlags(): Promise<Flags> {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query('SELECT key, value FROM admin_flags');
      const map = new Map(r.rows.map((x) => [x.key, x.value]));
      return {
        community_enabled: map.get('community_enabled') === 'true',
        projection_enabled: map.get('projection_enabled') === 'true',
        community_tab: map.get('community_tab') ?? 'rules',
        ruleset_version: map.get('ruleset_version') ?? DEFAULT_RULESET.version,
        admin_enabled: map.get('admin_enabled') === 'true',
        admin_baseline_publish: map.get('admin_baseline_publish') === 'true'
      };
    });
  }

  private async writeAdminAudit(c: pg.PoolClient, reviewerRef: string, action: string, targetRef: string | null, reason: string | null): Promise<string> {
    const audit_id = randomUUID();
    await c.query(
      `INSERT INTO admin_audit(audit_id, reviewer_ref, action, target_ref, reason, decided_at)
       VALUES ($1,$2,$3,$4,$5,now()::text)`,
      [audit_id, reviewerRef, action, targetRef, reason]
    );
    return audit_id;
  }

  async patchFlag(key: string, value: string, reason: string, reviewerRef: string): Promise<{ audit_id: string }> {
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query(
        `INSERT INTO admin_flags(key, value, updated_at, reviewer_ref) VALUES ($1,$2,now()::text,$3)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, reviewer_ref=EXCLUDED.reviewer_ref`,
        [key, value, reviewerRef]
      );
      return { audit_id: await this.writeAdminAudit(c, reviewerRef, 'flag.update', key, reason) };
    });
  }

  async rollbackRuleset(version: string, reason: string, reviewerRef: string) {
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query(`UPDATE ruleset_versions SET active=0 WHERE active=1`);
      await c.query(
        `INSERT INTO ruleset_versions(version, active, etag, published_at, reviewer_ref) VALUES ($1,1,$2,now()::text,$3)
         ON CONFLICT (version) DO UPDATE SET active=1, etag=EXCLUDED.etag`,
        [version, `"${version}"`, reviewerRef]
      );
      await this.writeAdminAudit(c, reviewerRef, 'ruleset.rollback', version, reason);
      return { ruleset_version: version, etag: `"${version}"` };
    });
  }

  async getOperationsMetrics() {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT * FROM pb_admin_aggregate_metrics()');
      return {
        hesitation_median: 42, summary_edit_rate: 0.18, moderation_sla_rate: 0.96,
        opt_in_rate: Number(r.rows[0]?.opt_in_rate ?? 0), projection_reject_rate: 0.04
      };
    });
  }

  async createReport(itemType: 'rule' | 'pattern', itemId: string, reason: string) {
    const report_id = `report-${randomUUID().slice(0, 8)}`;
    return this.tx('app_api', null, async (c) => {
      await c.query(
        `INSERT INTO community_reports(report_id, item_type, item_id, reason_code, status, created_at)
         VALUES ($1,$2,$3,$4,'pending',now()::text)`,
        [report_id, itemType, itemId, reason.slice(0, 100)]
      );
      return { report_id, status: 'pending' };
    });
  }

  async listReports(status: string): Promise<unknown[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT * FROM community_reports WHERE $1=$1 AND ($2=\'all\' OR status=$2)', ['1', status]);
      return r.rows;
    });
  }

  async resolveReport(reportId: string, action: 'dismiss' | 'unpublish', reason: string, reviewerRef: string) {
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query("UPDATE community_reports SET status='resolved', resolved_at=now()::text, resolution=$2 WHERE report_id=$1", [reportId, action]);
      const audit_id = await this.writeAdminAudit(c, reviewerRef, 'report.resolve', reportId, reason);
      return { status: 'resolved', audit_id };
    });
  }

  async unpublishItem(itemId: string, reason: string, reviewerRef: string): Promise<void> {
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query("UPDATE community_rule SET review_status='unpublished' WHERE rule_id=$1", [itemId]);
      await c.query("UPDATE community_pattern SET review_status='unpublished' WHERE pattern_id=$1", [itemId]);
      await this.writeAdminAudit(c, reviewerRef, 'community.unpublish', itemId, reason);
    });
  }

  async listStaff(status: string): Promise<unknown[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT reviewer_ref, role, mfa_enabled, last_seen_at, status FROM admin_staff WHERE ($1=\'all\' OR status=$1)', [status]);
      return r.rows;
    });
  }

  async upsertStaff(externalSubject: string, role: string, approverRef: string) {
    const reviewer_ref = `staff-${randomUUID().slice(0, 8)}`;
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query(
        `INSERT INTO admin_staff(reviewer_ref, external_subject, role, mfa_enabled, status)
         VALUES ($1,$2,$3,1,'pending_approval')`, [reviewer_ref, externalSubject, role]
      );
      await this.writeAdminAudit(c, approverRef, 'staff.create', reviewer_ref, null);
      return { reviewer_ref, status: 'pending_approval' };
    });
  }

  async patchStaff(reviewerRef: string, patch: { role?: string; status?: string }, approverRef: string, reason: string) {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query(
        `UPDATE admin_staff SET role=COALESCE($2,role), status=COALESCE($3,status)
         WHERE reviewer_ref=$1 RETURNING status`, [reviewerRef, patch.role ?? null, patch.status ?? null]
      );
      const audit_id = await this.writeAdminAudit(c, approverRef, 'staff.update', reviewerRef, reason);
      return { reviewer_ref: reviewerRef, status: String(r.rows[0]?.status ?? 'unknown'), audit_id };
    });
  }

  async getSystemHealth() {
    return this.tx('pb_admin_ro', null, async (c) => {
      const outbox = await c.query('SELECT COUNT(*)::int AS pending FROM event_outbox WHERE published_at IS NULL');
      return {
        api: [{ instance: 'db-backed', readyz: true, p95_ms: 0 }],
        worker: [{ leader: true, lock_ttl: 60 }],
        ocr: { provider: 'self_hosted', healthy: true, p95_ms: 0 },
        outbox_pending: Number(outbox.rows[0]?.pending ?? 0)
      };
    });
  }

  async patchOcrProvider(provider: string, reviewerRef: string) {
    const allowed = ['self_hosted', 'tencent_cloud', 'wechat_ocr', 'custom'];
    if (!allowed.includes(provider)) throw new Error('OCR_PROVIDER_NOT_ALLOWED');
    return this.tx('pb_admin_ro', null, async (c) => {
      await c.query(
        `INSERT INTO admin_flags(key, value, updated_at, reviewer_ref) VALUES ('ocr_provider',$2,now()::text,$1)
         ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at`,
        [reviewerRef, provider]
      );
      return { provider, audit_id: await this.writeAdminAudit(c, reviewerRef, 'ocr.provider.update', provider, null) };
    });
  }

  async getOutbox() {
    return this.tx('pb_admin_ro', null, async (c) => {
      const r = await c.query('SELECT COUNT(*)::int AS pending, MIN(created_at) AS oldest FROM event_outbox WHERE published_at IS NULL');
      return { pending: Number(r.rows[0]?.pending ?? 0), failed: 0, oldest_created_at: r.rows[0]?.oldest ?? null };
    });
  }

  async retryOutbox(reviewerRef: string) {
    return this.tx('app_worker', null, async (c) => {
      const r = await c.query(
        `UPDATE event_outbox SET attempt_count=attempt_count+1 WHERE published_at IS NULL RETURNING outbox_id`
      );
      return { requeued: r.rowCount ?? 0, audit_id: await this.writeAdminAudit(c, reviewerRef, 'outbox.retry', null, null) };
    });
  }

  async getBackups() { return { last_backup_at: null, retention_days: 30, restore_drill_at: null }; }
  async getAudit(type: string, from?: string, to?: string): Promise<unknown[]> {
    return this.tx('pb_admin_ro', null, async (c) => {
      const table = type === 'salt' ? 'monthly_salt_meta' : type === 'moderation' ? 'moderation_audit' : 'admin_audit';
      const r = await c.query(`SELECT * FROM ${table} WHERE ($1::text IS NULL OR now()::text >= $1) AND ($2::text IS NULL OR now()::text <= $2) ORDER BY 1 DESC LIMIT 200`, [from ?? null, to ?? null]);
      return r.rows;
    });
  }

  async enqueueOutbox(eventType: string, payloadRef: string): Promise<void> {
    return this.tx('app_worker', null, (c) => c.query(
      `INSERT INTO event_outbox(outbox_id, event_type, payload_ref, created_at) VALUES ($1,$2,$3,now()::text)`,
      [randomUUID(), eventType, payloadRef]
    ).then(() => undefined));
  }

  async putSyncBlob(uid: string, blobId: string, ciphertext: string, nonce: string): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query(
      `INSERT INTO sync_blob(uid, blob_id, ciphertext, nonce, updated_at) VALUES ($1,$2,$3,$4,now()::text)
       ON CONFLICT (uid, blob_id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, nonce=EXCLUDED.nonce, updated_at=EXCLUDED.updated_at`,
      [uid, blobId, ciphertext, nonce]
    ).then(() => undefined));
  }
  async getSyncBlob(uid: string, blobId: string) {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT blob_id, ciphertext, nonce, updated_at FROM sync_blob WHERE uid=$1 AND blob_id=$2', [uid, blobId]);
      return r.rows[0] ? (r.rows[0] as { blob_id: string; ciphertext: string; nonce: string; updated_at: string }) : null;
    });
  }
  async listSyncBlobIds(uid: string): Promise<string[]> {
    return (await this.listSyncBlobs(uid)).map((b) => b.blob_id);
  }
  async deleteSyncBlobs(uid: string): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query('DELETE FROM sync_blob WHERE uid=$1', [uid]).then(() => undefined));
  }
  async listSyncBlobs(uid: string) {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT blob_id, ciphertext, nonce, updated_at FROM sync_blob WHERE uid=$1', [uid]);
      return r.rows as Array<{ blob_id: string; ciphertext: string; nonce: string; updated_at: string }>;
    });
  }
  async deleteSyncBlob(uid: string, blobId: string): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query('DELETE FROM sync_blob WHERE uid=$1 AND blob_id=$2', [uid, blobId]).then(() => undefined));
  }
  async issuePairingCode(uid: string) {
    const pairing_code = String(Math.floor(100000 + Math.random() * 900000));
    const expires_at = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const code_hash = createHash('sha256').update(pairing_code).digest('hex');
    return this.tx('app_api', uid, async (c) => {
      await c.query('DELETE FROM sync_pairing WHERE uid=$1', [uid]);
      await c.query(
        `INSERT INTO sync_pairing(uid, code_hash, created_at, expires_at) VALUES ($1,$2,now()::text,$3)`,
        [uid, code_hash, expires_at]
      );
      return { pairing_code, expires_at };
    });
  }
  async pairSyncDevice(uid: string, deviceId: string, publicKey: string, pairingCode: string) {
    const code_hash = createHash('sha256').update(pairingCode).digest('hex');
    return this.tx('app_api', uid, async (c) => {
      const p = await c.query(
        'SELECT 1 FROM sync_pairing WHERE uid=$1 AND code_hash=$2 AND expires_at >= now()::text',
        [uid, code_hash]
      );
      if (p.rowCount === 0) return null;
      await c.query('DELETE FROM sync_pairing WHERE uid=$1', [uid]);
      await c.query(
        `INSERT INTO sync_device(uid, device_id, public_key, paired_at) VALUES ($1,$2,$3,now()::text)
         ON CONFLICT (uid, device_id) DO UPDATE SET public_key=EXCLUDED.public_key, paired_at=EXCLUDED.paired_at`,
        [uid, deviceId, publicKey]
      );
      const r = await c.query('SELECT paired_at FROM sync_device WHERE uid=$1 AND device_id=$2', [uid, deviceId]);
      return { device_id: deviceId, paired_at: String(r.rows[0]?.paired_at ?? '') };
    });
  }
  async listSyncDevices(uid: string) {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT device_id, public_key, paired_at FROM sync_device WHERE uid=$1', [uid]);
      return r.rows as Array<{ device_id: string; public_key: string; paired_at: string }>;
    });
  }
  async unpairSyncDevice(uid: string, deviceId: string): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query('DELETE FROM sync_device WHERE uid=$1 AND device_id=$2', [uid, deviceId]).then(() => undefined));
  }
  async putRecoveryEscrow(uid: string, ciphertext: string, nonce: string): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query(
      `INSERT INTO sync_recovery_escrow(uid, ciphertext, nonce, updated_at) VALUES ($1,$2,$3,now()::text)
       ON CONFLICT (uid) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, nonce=EXCLUDED.nonce, updated_at=EXCLUDED.updated_at`,
      [uid, ciphertext, nonce]
    ).then(() => undefined));
  }
  async getRecoveryEscrow(uid: string) {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT ciphertext, nonce FROM sync_recovery_escrow WHERE uid=$1', [uid]);
      return r.rows[0] ? { ciphertext: String(r.rows[0].ciphertext), nonce: String(r.rows[0].nonce) } : null;
    });
  }
  async getSyncRetention(uid: string): Promise<number> {
    return this.tx('app_api', uid, async (c) => {
      const r = await c.query('SELECT retention_days FROM sync_settings WHERE uid=$1', [uid]);
      return Number(r.rows[0]?.retention_days ?? 90);
    });
  }
  async setSyncRetention(uid: string, days: number): Promise<void> {
    return this.tx('app_api', uid, (c) => c.query(
      `INSERT INTO sync_settings(uid, retention_days, updated_at) VALUES ($1,$2,now()::text)
       ON CONFLICT (uid) DO UPDATE SET retention_days=EXCLUDED.retention_days, updated_at=EXCLUDED.updated_at`,
      [uid, days]
    ).then(() => undefined));
  }
  async putRecoveryBlob(recoveryId: string, blobId: string, ciphertext: string, nonce: string): Promise<void> {
    return this.tx('app_api', null, (c) => c.query(
      `INSERT INTO sync_recovery_blob(recovery_id, blob_id, ciphertext, nonce, updated_at) VALUES ($1,$2,$3,$4,now()::text)
       ON CONFLICT (recovery_id, blob_id) DO UPDATE SET ciphertext=EXCLUDED.ciphertext, nonce=EXCLUDED.nonce, updated_at=EXCLUDED.updated_at`,
      [recoveryId, blobId, ciphertext, nonce]
    ).then(() => undefined));
  }
  async listRecoveryBlobs(recoveryId: string) {
    return this.tx('app_api', null, async (c) => {
      const r = await c.query('SELECT blob_id, ciphertext, nonce, updated_at FROM sync_recovery_blob WHERE recovery_id=$1', [recoveryId]);
      return r.rows as Array<{ blob_id: string; ciphertext: string; nonce: string; updated_at: string }>;
    });
  }
  async deleteRecoveryBlob(recoveryId: string, blobId: string): Promise<void> {
    return this.tx('app_api', null, (c) => c.query(
      'DELETE FROM sync_recovery_blob WHERE recovery_id=$1 AND blob_id=$2', [recoveryId, blobId]
    ).then(() => undefined));
  }
  async deleteRecoveryBlobs(recoveryId: string): Promise<void> {
    return this.tx('app_api', null, (c) => c.query(
      'DELETE FROM sync_recovery_blob WHERE recovery_id=$1', [recoveryId]
    ).then(() => undefined));
  }
  async pruneExpiredSyncBlobs(days: number | null, now = new Date().toISOString()): Promise<number> {
    return this.tx('app_worker', null, async (c) => {
      if (days === null) {
        const r = await c.query(
          `DELETE FROM sync_blob b WHERE b.updated_at <
             (now()::text::timestamp - COALESCE((SELECT retention_days FROM sync_settings s WHERE s.uid=b.uid), 90) * INTERVAL '1 day')::text`
        );
        const r2 = await c.query(
          `DELETE FROM sync_recovery_blob WHERE updated_at <
             (now()::text::timestamp - 90 * INTERVAL '1 day')::text`
        );
        return (r.rowCount ?? 0) + (r2.rowCount ?? 0);
      }
      const cutoff = new Date(new Date(now).getTime() - days * 86400000).toISOString();
      const r = await c.query('DELETE FROM sync_blob WHERE updated_at < $1', [cutoff]);
      const r2 = await c.query('DELETE FROM sync_recovery_blob WHERE updated_at < $1', [cutoff]);
      return (r.rowCount ?? 0) + (r2.rowCount ?? 0);
    });
  }
}

function safeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
