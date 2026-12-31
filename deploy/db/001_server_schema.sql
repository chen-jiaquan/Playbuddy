-- ============================================================
-- 服务端数据库初始化脚本（仅域二 agg_* 与域三 community_* + 运维表）
-- 与 docs/spec/schema.sql 保持字段一致。
-- 重要：域一 local_*（local_client / local_case / local_decision_log /
--       local_user_adoption）只存在于用户设备，严禁在本库创建。
-- ============================================================

-- ---------- 运维表：身份、同意、复核、月度盐元数据 ----------

CREATE TABLE identity_map (
  uid                  TEXT PRIMARY KEY,          -- 内部匿名 UID，与 agg_event 无外键
  platform             TEXT NOT NULL CHECK (platform IN ('wechat','android','ios','harmonyos')),
  external_subject     TEXT NOT NULL,             -- openid / 匿名 UUID / AAID，仅本表保存
  created_at           TEXT NOT NULL,
  last_seen_at         TEXT,
  UNIQUE (platform, external_subject)
);

CREATE TABLE user_consent (
  uid                  TEXT PRIMARY KEY REFERENCES identity_map(uid),
  opted_in             INTEGER NOT NULL DEFAULT 0 CHECK (opted_in IN (0,1)),
  cloud_sync           INTEGER NOT NULL DEFAULT 0 CHECK (cloud_sync IN (0,1)),
  updated_at           TEXT NOT NULL
);

CREATE TABLE monthly_salt_meta (
  contribution_month   TEXT PRIMARY KEY,          -- YYYY-MM
  created_at           TEXT NOT NULL,
  destroy_after        TEXT NOT NULL,             -- = 对应月份 + 30 天
  destroyed_at         TEXT,
  kms_key_ref          TEXT NOT NULL              -- 仅存 KMS 引用，不存盐值
);

CREATE TABLE moderation_audit (
  audit_id             TEXT PRIMARY KEY,
  item_type            TEXT NOT NULL CHECK (item_type IN ('rule','pattern')),
  item_id              TEXT NOT NULL,
  reviewer_ref         TEXT NOT NULL,             -- 内部复核人编号，不公开
  decision             TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  reason               TEXT,
  decided_at           TEXT NOT NULL
);

-- 独立 Web 管理后台写操作审计（不含个案原文、身份标识、盐值）
-- 生产由 pb_admin_ro 角色访问：仅白名单运维表 SELECT + 审计表 INSERT/SELECT，禁读 identity_map
CREATE TABLE admin_audit (
  audit_id             TEXT PRIMARY KEY,
  reviewer_ref         TEXT NOT NULL,             -- 管理员编号，不公开
  action               TEXT NOT NULL,             -- moderation.decide / baseline.publish / baseline.offline / flag.update / ruleset.rollback
  target_ref           TEXT,                      -- item_id / release_batch / flag_key / ruleset_version
  reason               TEXT,
  idempotency_key      TEXT,
  decided_at           TEXT NOT NULL,
  UNIQUE (reviewer_ref, idempotency_key)
);
CREATE INDEX idx_admin_audit_time ON admin_audit(decided_at, action);

-- 跨模块/跨机异步协作的事件发件箱：仅存主键引用，不存个案原文或任何 local_* 字段
CREATE TABLE event_outbox (
  outbox_id            TEXT PRIMARY KEY,
  event_type           TEXT NOT NULL CHECK (event_type IN ('agg_event.closed','baseline.released','community.approved')),
  payload_ref          TEXT NOT NULL,             -- event_id / snapshot_id / item_id
  created_at           TEXT NOT NULL,
  published_at         TEXT,
  attempt_count        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_outbox_unpublished ON event_outbox(published_at, created_at);

-- ---------- 域二：匿名事件域（上传仅限白名单字段） ----------

CREATE TABLE agg_event (
  event_id             TEXT PRIMARY KEY,
  case_fingerprint     TEXT NOT NULL,
  contribution_month   TEXT NOT NULL,
  amount_bucket        TEXT NOT NULL
    CHECK (amount_bucket IN ('<2k','2k-1w','1w-5w','>5w')),
  term_bucket          TEXT NOT NULL
    CHECK (term_bucket IN ('<14d','14-30d','31-60d','>60d')),
  client_type_coarse   TEXT NOT NULL
    CHECK (client_type_coarse IN ('个人','小微','企业')),
  overdue_bucket       TEXT NOT NULL
    CHECK (overdue_bucket IN ('0-7','8-30','31-90','90+')),
  blocker_code         TEXT NOT NULL
    CHECK (blocker_code IN ('走流程','最近忙','承诺又拖','验收未过','无回应','其他')),
  timing_choice        TEXT NOT NULL CHECK (timing_choice IN ('wait3','now')),
  tone_level           INTEGER NOT NULL CHECK (tone_level BETWEEN 0 AND 2),
  action_params        TEXT,
  used_pattern_ids     TEXT,
  outcome_code         TEXT NOT NULL
    CHECK (outcome_code IN ('paid','unpaid_escalated','right_censored')),
  days_to_pay          INTEGER CHECK (days_to_pay BETWEEN 0 AND 90),
  relation_damage_score INTEGER CHECK (relation_damage_score BETWEEN 1 AND 5),
  emitted_flag         INTEGER NOT NULL DEFAULT 1 CHECK (emitted_flag = 1),
  opted_in             INTEGER NOT NULL DEFAULT 0 CHECK (opted_in IN (0,1)),
  uploaded_at          TEXT NOT NULL,
  UNIQUE (case_fingerprint, outcome_code)
);

-- ---------- 域三：社区公开域（仅匿名范式与聚合快照） ----------

CREATE TABLE community_rule (
  rule_id              TEXT PRIMARY KEY,
  body                 TEXT NOT NULL,
  scene_tag            TEXT,
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected')),
  published_at         TEXT NOT NULL,
  adopt_count          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE community_pattern (
  pattern_id           TEXT PRIMARY KEY,
  blocker_code         TEXT NOT NULL,
  tone_level           INTEGER NOT NULL CHECK (tone_level BETWEEN 0 AND 2),
  body_template        TEXT NOT NULL,
  reading_preview      TEXT NOT NULL,
  reply_playbooks      TEXT NOT NULL,
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected')),
  published_at         TEXT NOT NULL,
  adopt_count          INTEGER NOT NULL DEFAULT 0,
  sample_n             INTEGER DEFAULT 0
);

CREATE TABLE baseline_snapshot (
  snapshot_id          TEXT PRIMARY KEY,
  release_batch        TEXT NOT NULL,
  released_at          TEXT NOT NULL,
  dims                 TEXT NOT NULL,
  metric_code          TEXT NOT NULL
    CHECK (metric_code IN ('median_days','p25_days','p75_days',
                           'km_7d','km_14d','km_30d','followup_rate','relation_keep_rate')),
  n                    INTEGER NOT NULL CHECK (n >= 20),
  value_rounded        TEXT NOT NULL,
  p25                  INTEGER,
  p75                  INTEGER,
  suppress_flag        INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_agg_fingerprint ON agg_event(case_fingerprint);
CREATE INDEX idx_agg_month_dims  ON agg_event(contribution_month, blocker_code, overdue_bucket);
CREATE INDEX idx_pattern_blocker ON community_pattern(blocker_code, tone_level, review_status);
CREATE INDEX idx_identity_platform ON identity_map(platform, external_subject);
