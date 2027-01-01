-- ============================================================
-- 数据库角色最小权限与行级安全（RLS）
-- 应用连接使用 owner 账号，连接初始化时 SET ROLE app_api / app_worker / pb_admin_ro；
-- 生产需为 owner 与角色配置强密码并经 Docker secrets / Vault 注入。
-- 严禁授予 pb_admin_ro 对 identity_map / agg_event 明细的 SELECT 权限。
-- ============================================================

DO $$ BEGIN CREATE ROLE app_api NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE app_worker NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE pb_admin_ro NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;

-- ---------- app_api：在线请求最小权限 ----------
GRANT USAGE ON SCHEMA public TO app_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_consent TO app_api;
GRANT INSERT ON agg_event TO app_api;
GRANT SELECT ON community_rule, community_pattern, baseline_snapshot, baseline_batches, admin_flags, ruleset_versions TO app_api;
GRANT INSERT ON community_rule, community_pattern, event_outbox, community_reports TO app_api;
GRANT UPDATE ON community_pattern, community_rule TO app_api; -- 仅 adopt_count 原子自增
GRANT INSERT, SELECT, UPDATE, DELETE ON idempotency_keys TO app_api;
GRANT SELECT ON monthly_salt_meta TO app_api;
-- E2EE 同步：仅密文与公钥，按 uid 行级隔离；pb_admin_ro 不得访问
GRANT SELECT, INSERT, UPDATE, DELETE ON sync_blob, sync_device, sync_pairing,
  sync_recovery_escrow, sync_settings, sync_recovery_blob TO app_api;

-- ---------- app_worker：离线批任务 ----------
GRANT USAGE ON SCHEMA public TO app_worker;
GRANT SELECT ON agg_event, user_consent, monthly_salt_meta, event_outbox TO app_worker;
GRANT INSERT, UPDATE ON baseline_snapshot, baseline_batches, community_pattern, monthly_salt_meta, event_outbox TO app_worker;
GRANT SELECT, DELETE ON sync_blob, sync_recovery_blob TO app_worker; -- 仅按留存策略清理过期密文，不可读内容索引

-- ---------- pb_admin_ro：白名单运维表只读 + 审计写入（禁读 identity_map / agg_event） ----------
GRANT USAGE ON SCHEMA public TO pb_admin_ro;
GRANT SELECT ON community_rule, community_pattern, baseline_snapshot, baseline_batches,
  monthly_salt_meta, moderation_audit, admin_audit, community_reports, admin_staff,
  admin_flags, ruleset_versions, event_outbox, idempotency_keys TO pb_admin_ro;
GRANT INSERT, SELECT ON admin_audit, moderation_audit TO pb_admin_ro;
GRANT UPDATE ON community_rule, community_pattern, baseline_snapshot, baseline_batches,
  community_reports, admin_flags, ruleset_versions, admin_staff, event_outbox TO pb_admin_ro;

-- ---------- RLS ----------
ALTER TABLE identity_map ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_consent ENABLE ROW LEVEL SECURITY;
ALTER TABLE agg_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE monthly_salt_meta ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_blob ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_device ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_pairing ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_recovery_escrow ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_settings ENABLE ROW LEVEL SECURITY;
-- sync_recovery_blob 不含 uid 列，不启用按 uid 的 RLS；其访问权由 256-bit 恢复密钥指纹持有证明限定

DROP POLICY IF EXISTS p_sync_blob_self ON sync_blob;
CREATE POLICY p_sync_blob_self ON sync_blob
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));
DROP POLICY IF EXISTS p_sync_device_self ON sync_device;
CREATE POLICY p_sync_device_self ON sync_device
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));
DROP POLICY IF EXISTS p_sync_pairing_self ON sync_pairing;
CREATE POLICY p_sync_pairing_self ON sync_pairing
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));
DROP POLICY IF EXISTS p_sync_recovery_self ON sync_recovery_escrow;
CREATE POLICY p_sync_recovery_self ON sync_recovery_escrow
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));
DROP POLICY IF EXISTS p_sync_settings_self ON sync_settings;
CREATE POLICY p_sync_settings_self ON sync_settings
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));

DROP POLICY IF EXISTS p_consent_self ON user_consent;
CREATE POLICY p_consent_self ON user_consent
  FOR ALL TO app_api USING (uid = current_setting('app.uid', true))
  WITH CHECK (uid = current_setting('app.uid', true));

DROP POLICY IF EXISTS p_agg_insert_only ON agg_event;
CREATE POLICY p_agg_insert_only ON agg_event
  FOR INSERT TO app_api WITH CHECK (opted_in = 1 AND emitted_flag = 1);

DROP POLICY IF EXISTS p_salt_read_meta ON monthly_salt_meta;
CREATE POLICY p_salt_read_meta ON monthly_salt_meta FOR SELECT TO app_api USING (true);

-- ---------- 受控 SECURITY DEFINER 函数：隔离身份表与聚合统计 ----------
CREATE OR REPLACE FUNCTION pb_resolve_uid(
  p_platform TEXT, p_external_subject TEXT, p_app_id TEXT DEFAULT '',
  p_policy_version TEXT DEFAULT 'v1-personal', p_subject_type TEXT DEFAULT 'personal'
)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_uid TEXT;
BEGIN
  SELECT uid INTO v_uid FROM identity_map
   WHERE platform = p_platform AND app_id = COALESCE(p_app_id, '') AND external_subject = p_external_subject;
  IF v_uid IS NULL THEN
    v_uid := gen_random_uuid()::text;
    INSERT INTO identity_map(uid, platform, app_id, external_subject, created_at, last_seen_at)
    VALUES (v_uid, p_platform, COALESCE(p_app_id, ''), p_external_subject, now()::text, now()::text);
    INSERT INTO user_consent(uid, opted_in, cloud_sync, policy_version, subject_type, updated_at)
    VALUES (v_uid, 0, 0, COALESCE(p_policy_version, 'v1-personal'),
      CASE WHEN p_subject_type IN ('personal','enterprise') THEN p_subject_type ELSE 'personal' END, now()::text);
  ELSE
    UPDATE identity_map SET last_seen_at = now()::text WHERE uid = v_uid;
  END IF;
  RETURN v_uid;
END $$;
REVOKE ALL ON FUNCTION pb_resolve_uid(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pb_resolve_uid(TEXT, TEXT, TEXT, TEXT, TEXT) TO app_api;

CREATE OR REPLACE FUNCTION pb_delete_account(p_uid TEXT)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM user_consent WHERE uid = p_uid;
  DELETE FROM identity_map WHERE uid = p_uid;
END $$;
REVOKE ALL ON FUNCTION pb_delete_account(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pb_delete_account(TEXT) TO app_api;

-- 后台仅可获取聚合指标，禁止明细查询与联表反推
CREATE OR REPLACE FUNCTION pb_admin_aggregate_metrics()
RETURNS TABLE (opt_in_rate NUMERIC, closed_events BIGINT, projection_reject_sample BIGINT)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT
    COALESCE((SELECT AVG(opted_in)::numeric FROM user_consent), 0),
    (SELECT COUNT(*) FROM agg_event),
    0::bigint
$$;
REVOKE ALL ON FUNCTION pb_admin_aggregate_metrics() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pb_admin_aggregate_metrics() TO pb_admin_ro;
