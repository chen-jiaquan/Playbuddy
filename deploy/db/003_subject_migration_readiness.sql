-- ============================================================
-- 主体变更（个人 → 企业）与 AppID 迁移预留（幂等，可重复执行）
-- 由 services/api/src/migrate.ts 自动按文件名顺序应用：
--   - 全新库：001/002 已含最终字段，本脚本仅确保函数/约束一致（无副作用）
--   - 存量库：补齐 app_id / policy_version / subject_type，升级 pb_resolve_uid
-- 隐私边界不变：identity_map 与 agg_event 物理隔离，pb_admin_ro 无读取权限。
-- ============================================================

ALTER TABLE identity_map ADD COLUMN IF NOT EXISTS app_id TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'identity_map_platform_external_subject_key') THEN
    ALTER TABLE identity_map DROP CONSTRAINT identity_map_platform_external_subject_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'identity_map_platform_app_subject_key') THEN
    ALTER TABLE identity_map ADD CONSTRAINT identity_map_platform_app_subject_key
      UNIQUE (platform, app_id, external_subject);
  END IF;
END $$;

ALTER TABLE user_consent ADD COLUMN IF NOT EXISTS policy_version TEXT NOT NULL DEFAULT 'v1-personal';
ALTER TABLE user_consent ADD COLUMN IF NOT EXISTS subject_type TEXT NOT NULL DEFAULT 'personal';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_consent_subject_type_check') THEN
    ALTER TABLE user_consent ADD CONSTRAINT user_consent_subject_type_check
      CHECK (subject_type IN ('personal','enterprise'));
  END IF;
END $$;

-- 旧两参函数以 (platform, external_subject) 定位身份；换 AppID 时 openid 会变化，
-- 必须升级为三参以按 AppID 作用域区分。存量两参函数直接移除，避免误匹配。
DROP FUNCTION IF EXISTS pb_resolve_uid(TEXT, TEXT);
DROP FUNCTION IF EXISTS pb_resolve_uid(TEXT, TEXT, TEXT);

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
