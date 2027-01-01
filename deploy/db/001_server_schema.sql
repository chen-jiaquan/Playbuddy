-- ============================================================
-- 服务端数据库初始化脚本（仅域二 agg_* 与域三 community_* + 运维表）
-- 与 spec/schema.sql 保持字段一致。
-- 重要：域一 local_*（local_client / local_case / local_decision_log /
--       local_user_adoption）只存在于用户设备，严禁在本库创建。
-- 主键统一 TEXT UUID/ULID（禁止 SERIAL/AUTOINCREMENT），agg_event 按月分区。
-- ============================================================

-- ---------- 运维表：身份、同意、复核、月度盐元数据 ----------

CREATE TABLE identity_map (
  uid                  TEXT PRIMARY KEY,          -- 内部匿名 UID，与 agg_event 无外键
  platform             TEXT NOT NULL CHECK (platform IN ('wechat','android','ios','harmonyos')),
  app_id               TEXT NOT NULL DEFAULT '', -- 小程序 AppID 等平台应用标识；个人→企业主体/迁移时区分 openid 作用域
  external_subject     TEXT NOT NULL,             -- openid / 匿名 UUID / AAID，仅本表保存
  created_at           TEXT NOT NULL,
  last_seen_at         TEXT,
  UNIQUE (platform, app_id, external_subject)
);

CREATE TABLE user_consent (
  uid                  TEXT PRIMARY KEY REFERENCES identity_map(uid),
  opted_in             INTEGER NOT NULL DEFAULT 0 CHECK (opted_in IN (0,1)),
  cloud_sync           INTEGER NOT NULL DEFAULT 0 CHECK (cloud_sync IN (0,1)),
  policy_version       TEXT NOT NULL DEFAULT 'v1-personal', -- 同意所依据的隐私政策/主体版本；主体变更时旧值须重新确认
  subject_type         TEXT NOT NULL DEFAULT 'personal' CHECK (subject_type IN ('personal','enterprise')),
  updated_at           TEXT NOT NULL
);

CREATE TABLE monthly_salt_meta (
  contribution_month   TEXT PRIMARY KEY,          -- YYYY-MM
  created_at           TEXT NOT NULL,
  destroy_after        TEXT NOT NULL,             -- = 对应月份结束 + 30 天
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
  decided_at           TEXT NOT NULL,
  UNIQUE (item_type, item_id, reviewer_ref, decision)
);

CREATE TABLE admin_audit (
  audit_id             TEXT PRIMARY KEY,
  reviewer_ref         TEXT NOT NULL,             -- 管理员编号，不公开
  action               TEXT NOT NULL,             -- moderation.decide / baseline.publish / baseline.offline / flag.update / ruleset.rollback / ...
  target_ref           TEXT,                      -- item_id / release_batch / flag_key / ruleset_version
  reason               TEXT,
  idempotency_key      TEXT,
  decided_at           TEXT NOT NULL,
  UNIQUE (reviewer_ref, idempotency_key)
);
CREATE INDEX idx_admin_audit_time ON admin_audit(decided_at, action);

CREATE TABLE idempotency_keys (
  idem_key             TEXT PRIMARY KEY,
  scope                TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  expires_at           TEXT NOT NULL
);
CREATE INDEX idx_idempotency_expiry ON idempotency_keys(expires_at);

-- 配置开关与规则包版本（按版本灰度，可秒级回滚）
CREATE TABLE admin_flags (
  key                  TEXT PRIMARY KEY,
  value                TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  reviewer_ref         TEXT
);

CREATE TABLE ruleset_versions (
  version              TEXT PRIMARY KEY,
  active               INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  etag                 TEXT NOT NULL,
  published_at         TEXT NOT NULL,
  reviewer_ref         TEXT
);

-- 内部员工（由 IdP/OIDC 托管，与 C 端身份完全隔离）
CREATE TABLE admin_staff (
  reviewer_ref         TEXT PRIMARY KEY,
  external_subject     TEXT NOT NULL UNIQUE,
  role                 TEXT NOT NULL CHECK (role IN ('reviewer','operator','auditor','admin')),
  mfa_enabled          INTEGER NOT NULL DEFAULT 1 CHECK (mfa_enabled IN (0,1)),
  status               TEXT NOT NULL CHECK (status IN ('active','pending_approval','disabled')),
  last_seen_at         TEXT,
  UNIQUE (external_subject)
);

-- 社区举报元数据与脱敏摘要，不含举报人标识
CREATE TABLE community_reports (
  report_id            TEXT PRIMARY KEY,
  item_type            TEXT NOT NULL CHECK (item_type IN ('rule','pattern')),
  item_id              TEXT NOT NULL,
  reason_code          TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('pending','resolved')),
  created_at           TEXT NOT NULL,
  resolved_at          TEXT,
  resolution           TEXT
);

-- 跨模块/跨机异步协作的事件发件箱：仅存主键引用，不存个案原文或任何 local_* 字段
CREATE TABLE event_outbox (
  outbox_id            TEXT PRIMARY KEY,
  event_type           TEXT NOT NULL CHECK (event_type IN ('agg_event.closed','baseline.released','community.approved')),
  payload_ref          TEXT NOT NULL,             -- event_id / snapshot_id / item_id
  created_at           TEXT NOT NULL,
  published_at         TEXT,
  attempt_count        INTEGER NOT NULL DEFAULT 0,
  last_error           TEXT,
  next_attempt_at      TEXT
);
CREATE INDEX idx_outbox_unpublished ON event_outbox(published_at, created_at);

-- ---------- 域二：匿名事件域（上传仅限白名单字段，按月分区） ----------

CREATE TABLE agg_event (
  event_id             TEXT NOT NULL,
  case_fingerprint     TEXT NOT NULL,
  contribution_month   TEXT NOT NULL,              -- YYYY-MM 月份桶；禁止日/周级下钻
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
  -- 同笔多轮催款只保留最终 outcome_code；within-month 去重
  PRIMARY KEY (event_id, contribution_month),
  UNIQUE (case_fingerprint, outcome_code, contribution_month)
) PARTITION BY RANGE (contribution_month);

CREATE TABLE agg_event_default PARTITION OF agg_event DEFAULT;
CREATE INDEX idx_agg_fingerprint ON agg_event(case_fingerprint);
CREATE INDEX idx_agg_month_dims  ON agg_event(contribution_month, blocker_code, overdue_bucket);

-- ---------- 域三：社区公开域（仅匿名范式与聚合快照） ----------

CREATE TABLE community_rule (
  rule_id              TEXT PRIMARY KEY,
  body                 TEXT NOT NULL,              -- 自述规则，不含实体
  scene_tag            TEXT,                       -- 粗分类，禁止细分行业/城市
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected','unpublished')),
  submitted_at         TEXT NOT NULL,              -- 投稿时间，用于 24h 双人复核 SLA 计时
  published_at         TEXT,                       -- pending 时为 NULL，approved 后写入
  adopt_count          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE community_pattern (
  pattern_id           TEXT PRIMARY KEY,
  blocker_code         TEXT NOT NULL
    CHECK (blocker_code IN ('走流程','最近忙','承诺又拖','验收未过','无回应','其他')),
  tone_level           INTEGER NOT NULL CHECK (tone_level BETWEEN 0 AND 2),
  body_template        TEXT NOT NULL,              -- 仅句式与占位符，不含客户/金额/日期
  reading_preview      TEXT NOT NULL,
  reply_playbooks      TEXT NOT NULL,              -- JSON：[{trigger, reply}]
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected','unpublished')),
  submitted_at         TEXT NOT NULL,              -- 投稿时间，用于 24h 双人复核 SLA 计时
  published_at         TEXT,
  adopt_count          INTEGER NOT NULL DEFAULT 0,
  sample_n             INTEGER DEFAULT 0           -- 来自 agg_event.used_pattern_ids 的采用笔数
);
CREATE INDEX idx_pattern_blocker ON community_pattern(blocker_code, tone_level, review_status);

CREATE TABLE baseline_batches (
  release_batch        TEXT PRIMARY KEY,
  released_at          TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('online','offline')),
  gate_report          TEXT NOT NULL,              -- JSON 闸门报告
  offline_reason       TEXT
);

CREATE TABLE baseline_snapshot (
  snapshot_id          TEXT PRIMARY KEY,
  release_batch        TEXT NOT NULL REFERENCES baseline_batches(release_batch),
  released_at          TEXT NOT NULL,              -- 校验：released_at >= 对应月份 + 30 天
  dims                 TEXT NOT NULL,              -- JSON 数组，最多二维，禁止 custom / 下钻
  metric_code          TEXT NOT NULL
    CHECK (metric_code IN ('median_days','p25_days','p75_days',
                           'km_7d','km_14d','km_30d','followup_rate','relation_keep_rate')),
  n                    INTEGER NOT NULL CHECK (n >= 20), -- 两维交叉另由发布校验强制 n >= 30
  value_rounded        TEXT NOT NULL,              -- 天数取整 1 天，百分比取整 5%
  p25                  INTEGER,
  p75                  INTEGER,
  suppress_flag        INTEGER NOT NULL DEFAULT 0,
  status               TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline')),
  sample_note          TEXT NOT NULL,              -- 每数带 n / 匿名聚合标识 / 以「笔」为单位 / 样本偏差声明
  gate_report          TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX idx_baseline_batch ON baseline_snapshot(release_batch, status);

-- G2 可选 E2EE 跨设备同步：服务端仅存密文 blob，不建内容索引、不可读、不关联域一字段
CREATE TABLE sync_blob (
  uid                  TEXT NOT NULL,
  blob_id              TEXT NOT NULL,
  ciphertext           TEXT NOT NULL,
  nonce                TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (uid, blob_id)
);
CREATE INDEX idx_sync_blob_updated ON sync_blob(updated_at);

-- 换机/重装恢复：按恢复密钥指纹命名空间保存不透明密文，无 uid 列、不与账号绑定，
-- 凭 256-bit 恢复密钥持有权访问；服务端不可读、不建内容索引
CREATE TABLE sync_recovery_blob (
  recovery_id          TEXT NOT NULL,
  blob_id              TEXT NOT NULL,
  ciphertext           TEXT NOT NULL,
  nonce                TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  PRIMARY KEY (recovery_id, blob_id)
);
CREATE INDEX idx_sync_recovery_blob_updated ON sync_recovery_blob(updated_at);

-- 设备配对：仅保存 X25519 公钥与一次性配对码哈希，不保存任何明文或本地数据密钥
CREATE TABLE sync_device (
  uid                  TEXT NOT NULL,
  device_id            TEXT NOT NULL,
  public_key           TEXT NOT NULL,
  paired_at            TEXT NOT NULL,
  PRIMARY KEY (uid, device_id)
);

CREATE TABLE sync_pairing (
  uid                  TEXT PRIMARY KEY,
  code_hash            TEXT NOT NULL,
  created_at           TEXT NOT NULL,
  expires_at           TEXT NOT NULL
);

-- 恢复密钥托管：仅保存由服务端公钥加密的不透明密文，服务端私钥离线保管
CREATE TABLE sync_recovery_escrow (
  uid                  TEXT PRIMARY KEY,
  ciphertext           TEXT NOT NULL,
  nonce                TEXT NOT NULL,
  updated_at           TEXT NOT NULL
);

CREATE TABLE sync_settings (
  uid                  TEXT PRIMARY KEY,
  retention_days       INTEGER NOT NULL DEFAULT 90 CHECK (retention_days IN (90, 180, 365)),
  updated_at           TEXT NOT NULL
);

-- 发布校验闸门（发布服务执行，非实时查询）
-- 1. 单指标 n >= 20；两维交叉 n >= 30；最多二维；禁止自定义筛选与下钻
-- 2. 互补抑制：同维度互斥桶不得同时发布可相减还原的细分值
-- 3. 滞后 30 天、固定批次、天数取整到 1 天、百分比取整到 5%、>90 记 90+
-- 4. 每条快照必须带 sample_note（n、匿名聚合标识、以「笔」为单位、样本偏差声明）
-- 5. 社区内容必须 redline_check = 'pass' 且 review_status = 'approved'
