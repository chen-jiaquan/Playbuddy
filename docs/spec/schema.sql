-- ============================================================
-- 收款对话 · 三域数据结构与回流字段
-- 域一 local_*     ：本机私有域，含实体信息，永不上传
-- 域二 agg_*       ：匿名事件域，仅采集白名单，可上传用于聚合
-- 域三 community_* ：社区公开域，仅匿名范式与聚合快照
-- 原则：回流 = 域边界上的受控投影，禁止跨域直传原始记录
-- ============================================================

-- ---------- 域一：本机私有域（仅设备本地，永不上传） ----------

CREATE TABLE local_client (
  local_client_id      TEXT PRIMARY KEY,          -- 本机 UUID
  display_name         TEXT NOT NULL,             -- 称呼；禁止进入 agg_/community_
  client_type_coarse   TEXT NOT NULL
    CHECK (client_type_coarse IN ('个人','小微','企业')),
  relation_capital_tier TEXT NOT NULL
    CHECK (relation_capital_tier IN ('low','mid','high')), -- 推导档位上限，非黑箱分
  created_at           TEXT NOT NULL,
  last_active_at       TEXT
);

CREATE TABLE local_case (
  local_case_id        TEXT PRIMARY KEY,
  local_client_id      TEXT NOT NULL REFERENCES local_client(local_client_id),
  amount_exact         TEXT,                      -- 精确金额，仅本机
  amount_bucket        TEXT NOT NULL
    CHECK (amount_bucket IN ('<2k','2k-1w','1w-5w','>5w')),
  delivery_text        TEXT,                      -- 交付描述，可反推项目，仅本机
  due_date_exact       TEXT,                      -- 精确日期，仅本机
  term_bucket          TEXT NOT NULL
    CHECK (term_bucket IN ('<14d','14-30d','31-60d','>60d')),
  promise_text         TEXT,                      -- 对方承诺原文，仅本机
  blocker_code         TEXT NOT NULL
    CHECK (blocker_code IN ('走流程','最近忙','承诺又拖','验收未过','无回应','其他')),
  first_due_month      TEXT NOT NULL,             -- YYYY-MM，用于同笔去重指纹
  created_at           TEXT NOT NULL
);

CREATE TABLE local_decision_log (
  log_id               TEXT PRIMARY KEY,
  local_case_id        TEXT NOT NULL REFERENCES local_case(local_case_id),
  created_at           TEXT NOT NULL,
  source_channel       TEXT NOT NULL
    CHECK (source_channel IN ('image_ocr','text_paste','quick','archive','payment_link')),
  summary_edit_count   INTEGER NOT NULL DEFAULT 0, -- 摘要修改率来源
  low_conf_fields      TEXT,                       -- JSON 数组，如 ["promise"]
  recommend_timing     TEXT NOT NULL CHECK (recommend_timing IN ('wait3','now')),
  chosen_timing        TEXT CHECK (chosen_timing IN ('wait3','now')),
  tone_level           INTEGER CHECK (tone_level BETWEEN 0 AND 2), -- 0轻提醒 1事务重申 2温和坚定
  tone_cap             INTEGER CHECK (tone_cap BETWEEN 0 AND 2),   -- 关系资本上限
  used_pattern_ids     TEXT,                       -- JSON 数组：本轮引用的社区 pattern_id
  generated_text       TEXT,                       -- 文案原文，仅本机，禁止上传
  emitted_at           TEXT,                       -- NULL = 断链「生成未发」
  promised_date_exact  TEXT,                       -- 钉具体日期；NULL = 断链「发了没承诺日」
  result_code          TEXT
    CHECK (result_code IN ('paid','unpaid_escalated','still_open')),
  paid_at              TEXT,
  relation_damage_score INTEGER CHECK (relation_damage_score BETWEEN 1 AND 5),
  closed_at            TEXT                        -- 仅 paid / unpaid_escalated 可关闭
);

CREATE TABLE local_user_adoption (
  item_type            TEXT NOT NULL CHECK (item_type IN ('rule','pattern')),
  item_id              TEXT NOT NULL,              -- rule_id / pattern_id
  adopted_at           TEXT NOT NULL,
  PRIMARY KEY (item_type, item_id)
);

-- ---------- 域二：匿名事件域（上传仅限白名单字段） ----------

-- 说明：pseudonym_id = HMAC(月度轮换盐, openid)，仅用于生成 case_fingerprint，
--       不落本表、不作为展示标识；月度盐在发布滞后 30 天后销毁。
CREATE TABLE agg_event (
  event_id             TEXT PRIMARY KEY,
  case_fingerprint     TEXT NOT NULL,              -- HMAC(盐, pseudonym_id|first_due_month|amount_bucket)
  contribution_month   TEXT NOT NULL,              -- YYYY-MM 月份桶；禁止日/周级下钻
  amount_bucket        TEXT NOT NULL
    CHECK (amount_bucket IN ('<2k','2k-1w','1w-5w','>5w')),
  term_bucket          TEXT NOT NULL
    CHECK (term_bucket IN ('<14d','14-30d','31-60d','>60d')),
  client_type_coarse   TEXT NOT NULL
    CHECK (client_type_coarse IN ('个人','小微','企业')),
  overdue_bucket       TEXT NOT NULL
    CHECK (overdue_bucket IN ('0-7','8-30','31-90','90+')), -- >90 记 90+
  blocker_code         TEXT NOT NULL
    CHECK (blocker_code IN ('走流程','最近忙','承诺又拖','验收未过','无回应','其他')),
  timing_choice        TEXT NOT NULL CHECK (timing_choice IN ('wait3','now')),
  tone_level           INTEGER NOT NULL CHECK (tone_level BETWEEN 0 AND 2),
  action_params        TEXT,                       -- 仅枚举：with_payment_link / with_receipt / no_link
  used_pattern_ids     TEXT,                       -- 仅 pattern_id 数组，不含句式原文
  outcome_code         TEXT NOT NULL
    CHECK (outcome_code IN ('paid','unpaid_escalated','right_censored')), -- 未到账=右删失
  days_to_pay          INTEGER CHECK (days_to_pay BETWEEN 0 AND 90),     -- >90 封顶 90；删失为 NULL
  relation_damage_score INTEGER CHECK (relation_damage_score BETWEEN 1 AND 5),
  emitted_flag         INTEGER NOT NULL DEFAULT 1 CHECK (emitted_flag = 1), -- 只生成未发出不计
  opted_in             INTEGER NOT NULL DEFAULT 0 CHECK (opted_in IN (0,1)),
  uploaded_at          TEXT NOT NULL,
  UNIQUE (case_fingerprint, outcome_code, contribution_month) -- 同月同笔多轮只保留最终结果；服务端按月分区
);

-- ---------- 域三：社区公开域（仅匿名范式与聚合快照） ----------

CREATE TABLE community_rule (
  rule_id              TEXT PRIMARY KEY,
  body                 TEXT NOT NULL,              -- 自述规则，不含实体
  scene_tag            TEXT,                       -- 粗分类，禁止细分行业/城市
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected','unpublished')),
  published_at         TEXT,                       -- pending 时为 NULL，approved 后写入
  adopt_count          INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE community_pattern (
  pattern_id           TEXT PRIMARY KEY,
  blocker_code         TEXT NOT NULL,
  tone_level           INTEGER NOT NULL CHECK (tone_level BETWEEN 0 AND 2),
  body_template        TEXT NOT NULL,              -- 仅句式与占位符，不含客户/金额/日期
  reading_preview      TEXT NOT NULL,              -- 对方读感预演
  reply_playbooks      TEXT NOT NULL,              -- JSON：[{trigger, reply}]
  redline_check        TEXT NOT NULL CHECK (redline_check = 'pass'),
  review_status        TEXT NOT NULL CHECK (review_status IN ('pending','approved','rejected','unpublished')),
  published_at         TEXT,
  adopt_count          INTEGER NOT NULL DEFAULT 0,
  sample_n             INTEGER DEFAULT 0           -- 来自 agg_event.used_pattern_ids 的采用笔数
);

CREATE TABLE baseline_batches (
  release_batch        TEXT PRIMARY KEY,
  released_at          TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('online','offline')),
  gate_report          TEXT NOT NULL,
  offline_reason       TEXT
);

CREATE TABLE baseline_snapshot (
  snapshot_id          TEXT PRIMARY KEY,
  release_batch        TEXT NOT NULL REFERENCES baseline_batches(release_batch),
  released_at          TEXT NOT NULL,              -- 校验：released_at >= 对应月份结束 + 30 天
  dims                 TEXT NOT NULL,              -- 最多二维，禁止 custom / 下钻
  metric_code          TEXT NOT NULL
    CHECK (metric_code IN ('median_days','p25_days','p75_days',
                           'km_7d','km_14d','km_30d','followup_rate','relation_keep_rate')),
  n                    INTEGER NOT NULL CHECK (n >= 20), -- 两维交叉另由发布校验强制 n >= 30
  value_rounded        TEXT NOT NULL,              -- 天数取整 1 天，百分比取整 5%
  p25                  INTEGER,
  p75                  INTEGER,
  suppress_flag        INTEGER NOT NULL DEFAULT 0, -- 互补抑制 / 极端值封顶时置 1
  status               TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online','offline')),
  sample_note          TEXT NOT NULL,              -- 每数带 n / 匿名聚合 / 「笔」/ 样本偏差声明
  gate_report          TEXT NOT NULL DEFAULT '{}'
);

-- 发布校验闸门（发布服务执行，非实时查询）
-- 1. 单指标 n >= 20；两维交叉 n >= 30；最多二维；禁止自定义筛选与下钻
-- 2. 互补抑制：同维度互斥桶不得同时发布可相减还原的细分值
-- 3. 滞后 30 天、固定批次、天数取整到 1 天、百分比取整到 5%、>90 记 90+
-- 4. 每条快照必须带 n 与「匿名聚合」标识、以「笔」为单位、附样本偏差声明
-- 5. 社区内容必须 redline_check = 'pass' 且 review_status = 'approved'

CREATE INDEX idx_agg_fingerprint ON agg_event(case_fingerprint);
CREATE INDEX idx_agg_month_dims  ON agg_event(contribution_month, blocker_code, overdue_bucket);
CREATE INDEX idx_pattern_blocker ON community_pattern(blocker_code, tone_level, review_status);
