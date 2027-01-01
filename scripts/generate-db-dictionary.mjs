import ExcelJS from 'exceljs';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');

const FIELD_NOTES = {
  uid: '内部匿名 UID，与 agg_event 无外键',
  platform: '来源平台枚举',
  external_subject: 'openid / 匿名安装 UUID / AAID，仅 identity_map 保存，后台禁读',
  app_id: '平台应用标识（小程序 AppID）；个人→企业主体/迁移时按作用域区分 openid',
  policy_version: '同意所依据的隐私政策/主体版本；主体变更时旧版本视为失效须重新确认',
  subject_type: '运营主体类型 personal / enterprise，标识个人信息处理者法律主体',
  opted_in: '匿名事件投影同意开关；1=允许，0=关闭',
  cloud_sync: 'E2EE 跨设备同步开关（G2 可选）',
  contribution_month: 'YYYY-MM 月份桶，禁止日/周级下钻',
  destroy_after: '对应月份结束 + 30 天，盐到期销毁日',
  kms_key_ref: '仅存 KMS 引用，不存盐值',
  reviewer_ref: '内部复核人/管理员编号，不公开',
  case_fingerprint: 'HMAC(月度盐, pseudonym_id|first_due_month|amount_bucket)，服务端重算，不落 UID',
  emitted_flag: '恒为 1，只生成未发出不计',
  days_to_pay: '发出到到账天数，>90 封顶 90；右删失为 NULL',
  outcome_code: 'paid / unpaid_escalated / right_censored',
  relation_damage_score: '1..5，用于关系保全率（≤2 视为关系保全）',
  released_at: '批次发布时间，须 >= 对应月份结束 + 30 天',
  dims: 'JSON 数组，最多二维，禁止 custom/下钻',
  value_rounded: '天数取整到 1 天，百分比取整到 5%',
  suppress_flag: '互补抑制或极端值封顶时置 1',
  sample_note: '每数带 n、匿名聚合标识、以「笔」为单位、样本偏差声明',
  gate_report: '发布闸门自检报告',
  redline_check: 'R1–R6 机检结果，仅 pass 可入复核队列',
  review_status: 'pending / approved / rejected / unpublished',
  published_at: 'pending 时为 NULL，approved 后写入',
  adopt_count: '采用计数 +1，不记录是谁采用、不展示贡献者',
  sample_n: '滞后 30 天批次更新的采用笔数',
  idempotency_key: '写操作幂等键，与 reviewer_ref 联合唯一',
  payload_ref: '仅主键引用（event_id / snapshot_id / item_id），不存个案原文',
  display_name: '客户称呼；禁止进入 agg_/community_',
  amount_exact: '精确金额，仅本机',
  amount_bucket: '金额分桶 <2k / 2k-1w / 1w-5w / >5w',
  term_bucket: '账期分桶 <14d / 14-30d / 31-60d / >60d',
  delivery_text: '交付描述，可反推项目，仅本机',
  due_date_exact: '精确日期，仅本机',
  blocker_code: '卡点枚举：走流程 / 最近忙 / 承诺又拖 / 验收未过 / 无回应 / 其他',
  first_due_month: 'YYYY-MM，用于同笔去重指纹',
  source_channel: '采集通道枚举：image_ocr / text_paste / quick / archive / payment_link',
  summary_edit_count: '摘要修改率来源',
  low_conf_fields: 'JSON 数组，如 ["promise"]，<0.85 低把握字段',
  recommend_timing: '决策引擎建议时机 wait3 / now',
  chosen_timing: '用户实际选择时机',
  tone_level: '0 轻提醒 / 1 事务重申 / 2 温和坚定',
  tone_cap: '关系资本上限，由本机 relation_capital_tier 推导，社区不越权',
  used_pattern_ids: 'JSON 数组，仅 pattern_id，不含句式原文',
  generated_text: '文案原文，仅本机，禁止上传',
  emitted_at: 'NULL = 断链「生成未发」',
  promised_date_exact: '钉具体日期；NULL = 断链「发了没承诺日」',
  result_code: 'paid / unpaid_escalated / still_open；沉默视为未闭环',
  paid_at: '到账时间，仅本机',
  closed_at: '仅 paid / unpaid_escalated 可关闭一轮',
  relation_capital_tier: '推导档位上限 low/mid/high，非黑箱分',
  blocker: '卡点枚举（匿名事件域）',
  action_params: '仅枚举 with_payment_link / with_receipt / no_link',
  timing_choice: 'wait3 / now',
  body_template: '仅句式与占位符，不含客户/金额/日期',
  reading_preview: '对方读感预演',
  reply_playbooks: 'JSON：[{trigger, reply}]',
  scene_tag: '粗分类，禁止细分行业/城市',
  reason_code: '举报原因枚举',
  status: '记录状态',
  created_at: '创建时间（ISO 8601）',
  updated_at: '最近更新时间（ISO 8601）',
  last_seen_at: '最近活跃时间',
  last_active_at: '客户最近活跃时间',
  decided_at: '复核/后台写操作决策时间',
  uploaded_at: '匿名事件上传时间，与个案日期无关',
  local_client_id: '本机客户 UUID，仅客户端',
  local_case_id: '本机案件 UUID，仅客户端',
  log_id: '本机决策日志 UUID，仅客户端',
  item_id: '社区条目主键引用（rule_id / pattern_id）',
  item_type: '条目类型 rule / pattern',
  rule_id: '匿名自述规则主键',
  pattern_id: '匿名句式范式主键',
  snapshot_id: '不可变基线快照主键',
  release_batch: '固定发布批次号，回滚=下线',
  event_id: '匿名事件 UUID，仅作去重与幂等引用',
  outbox_id: '发件箱事件 UUID',
  audit_id: '审计记录 UUID',
  report_id: '举报元数据 UUID',
  attempt_count: '发件箱重试次数',
  resolution: '举报处置结果 dismiss / unpublish',
  offline_reason: '批次下线原因（必填）',
  etag: '规则包版本 ETag，端侧按版本收敛',
  mfa_enabled: '内部员工 MFA 强制开启标记',
  key: '配置开关键名',
  value: '配置开关值'
};

function domainOf(table) {
  if (table.startsWith('local_')) return '域一·本机私有域';
  if (table.startsWith('agg_')) return '域二·匿名事件域';
  if (table.startsWith('community_') || table.startsWith('baseline_')) return '域三·社区公开域';
  return '运维表·服务端';
}

function storageOf(table) {
  return table.startsWith('local_') ? '用户设备本地（加密，永不上传）' : '服务端 PostgreSQL';
}

function uploadPolicyOf(table) {
  if (table.startsWith('local_')) return '禁止上传';
  if (table.startsWith('agg_')) return '仅白名单分桶字段（opt-in + 闭环）';
  if (table.startsWith('community_') || table.startsWith('baseline_')) return '仅匿名范式/聚合快照';
  return '仅服务端内部，后台禁读身份表';
}

function parseTables(sql, onlyPrefix = null) {
  const lines = sql.split(/\r?\n/);
  const tables = [];
  const indexes = [];
  let current = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const commentMatch = raw.match(/--(.*)$/);
    const comment = commentMatch ? commentMatch[1].trim() : '';
    const line = raw.replace(/--.*$/, '').trim();
    if (!line) continue;

    const idxMatch = line.match(/^CREATE\s+INDEX\s+([a-z0-9_]+)\s+ON\s+([a-z0-9_]+)\s*\(([^)]+)\)/i);
    if (idxMatch) {
      indexes.push({ name: idxMatch[1], table: idxMatch[2], columns: idxMatch[3] });
      continue;
    }

    const createMatch = line.match(/^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)\s*\(/i);
    if (createMatch) {
      const name = createMatch[1];
      if (onlyPrefix && !name.startsWith(onlyPrefix)) { current = null; continue; }
      current = {
        name, columns: [], constraints: [], comment: '',
        partition: '', primaryKey: '', unique: [], foreignKeys: []
      };
      tables.push(current);
      continue;
    }
    if (!current) continue;

    if (/^\)/.test(line)) {
      if (/PARTITION BY/i.test(line)) current.partition = line.replace(/^\)\s*/, '').replace(/;$/, '');
      if (comment) current.comment = comment;
      current = null;
      continue;
    }
    if (/^PARTITION BY/i.test(line)) { current.partition = line.replace(/;$/, ''); continue; }

    if (/^(PRIMARY KEY|UNIQUE|CHECK|CONSTRAINT|FOREIGN KEY)/i.test(line)) {
      current.constraints.push(line.replace(/,$/, ''));
      if (/^PRIMARY KEY/i.test(line)) current.primaryKey = line;
      if (/^UNIQUE/i.test(line)) current.unique.push(line);
      if (/^FOREIGN KEY/i.test(line)) current.foreignKeys.push(line);
      continue;
    }

    const colMatch = line.match(/^([a-z_][a-z0-9_]*)\s+([A-Z]+(?:\([^)]*\))?)\s*(.*)$/i);
    if (!colMatch) continue;
    const [, name, type, rest = ''] = colMatch;
    const notNull = /\bNOT\s+NULL\b/i.test(rest);
    const def = rest.match(/\bDEFAULT\s+([^\s,]+)/i)?.[1] ?? '';
    const check = rest.match(/\bCHECK\s*\(([^)]*)\)/i)?.[1] ?? '';
    const refs = rest.match(/\bREFERENCES\s+([a-z0-9_.]+)/i)?.[1] ?? '';
    const isPk = /\bPRIMARY\s+KEY\b/i.test(rest);
    const isUnique = /\bUNIQUE\b/i.test(rest);
    current.columns.push({
      name, type: type.toUpperCase(), nullable: notNull ? '否' : '是',
      default: def, check, references: refs, isPk, isUnique,
      comment: comment || FIELD_NOTES[name] || ''
    });
    if (isPk) current.primaryKey = `${name} PRIMARY KEY`;
  }
  return { tables, indexes };
}

const local = parseTables(read('spec/schema.sql'), 'local_');
const server = parseTables(read('deploy/db/001_server_schema.sql'));
const allTables = [...local.tables, ...server.tables];
const allIndexes = [...local.indexes, ...server.indexes];

const wb = new ExcelJS.Workbook();
wb.creator = 'Tuoda';
wb.created = new Date();
const FONT = 'Arial';
const HEADER_FILL = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };
const DOMAIN_FILL = {
  '域一·本机私有域': 'FFFCE4D6',
  '域二·匿名事件域': 'FFE2EFDA',
  '域三·社区公开域': 'FFDDEBF7',
  '运维表·服务端': 'FFFFF2CC'
};
const BORDER = { top: { style: 'thin', color: { argb: 'FFD9D9D9' } }, bottom: { style: 'thin', color: { argb: 'FFD9D9D9' } }, left: { style: 'thin', color: { argb: 'FFD9D9D9' } }, right: { style: 'thin', color: { argb: 'FFD9D9D9' } } };

function styleHeader(sheet) {
  const row = sheet.getRow(1);
  row.font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
  row.fill = HEADER_FILL;
  row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  row.height = 26;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.autoFilter = { from: 'A1', to: { row: 1, column: sheet.columnCount } };
}
function styleBody(sheet, domainCol = null) {
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    row.font = { name: FONT, size: 10 };
    row.alignment = { vertical: 'top', wrapText: true };
    row.border = BORDER;
    if (domainCol) {
      const domain = String(row.getCell(domainCol).value ?? '');
      const color = DOMAIN_FILL[domain];
      if (color) row.getCell(domainCol).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: color } };
    }
  }
}
function setWidths(sheet, widths) {
  widths.forEach((w, i) => { sheet.getColumn(i + 1).width = w; });
}

// 1. 总览
const overview = wb.addWorksheet('总览');
overview.addRow(['妥搭数据库字典']);
overview.getRow(1).font = { name: FONT, size: 16, bold: true, color: { argb: 'FF1F4E78' } };
overview.addRow([]);
const meta = [
  ['文档版本', '1.0.0'],
  ['对应规则包', 'spec/ruleset.json v1.0.0'],
  ['域一来源', 'spec/schema.sql（仅 local_* 四表，仅客户端，服务端严禁建表）'],
  ['域二/域三/运维来源', 'deploy/db/001_server_schema.sql'],
  ['角色与 RLS 来源', 'deploy/db/002_roles_rls.sql'],
  ['表总数', allTables.length],
  ['字段总数', allTables.reduce((s, t) => s + t.columns.length, 0)],
  ['索引总数', allIndexes.length],
  ['生成脚本', 'scripts/generate-db-dictionary.mjs（npm run docs:db-dict）'],
  ['生成时间', new Date().toISOString()]
];
meta.forEach(([k, v]) => overview.addRow([k, v]));
overview.addRow([]);
overview.addRow(['三域统计', '表数', '字段数', '上传策略']);
const statStart = overview.rowCount;
for (const domain of Object.keys(DOMAIN_FILL)) {
  const list = allTables.filter((t) => domainOf(t.name) === domain);
  overview.addRow([domain, list.length, list.reduce((s, t) => s + t.columns.length, 0), uploadPolicyOf(list[0]?.name ?? '')]);
}
overview.getRow(statStart - 1).font = { name: FONT, size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
overview.getRow(statStart - 1).fill = HEADER_FILL;
overview.addRow([]);
overview.addRow(['同步约定', '后续任何数据库字段、表、索引、约束或权限调整，须在同一提交内修改 SQL 源文件并运行 npm run docs:db-dict 重新生成本文件（reports/数据库字典.xlsx）；同时同步更新 spec/field-mapping.json 与本地 docs/architecture.md 第 3.8 节目录约定。']);
overview.getCell(overview.rowCount, 1).font = { name: FONT, size: 10, bold: true };
overview.getColumn(1).width = 24;
overview.getColumn(2).width = 20;
overview.getColumn(3).width = 18;
overview.getColumn(4).width = 64;
for (let r = 2; r <= overview.rowCount; r++) {
  overview.getRow(r).font = { name: FONT, size: 10, ...(r === 2 ? { bold: true } : {}) };
  overview.getRow(r).alignment = { vertical: 'top', wrapText: true };
}

// 2. 表清单
const tableSheet = wb.addWorksheet('表清单');
tableSheet.addRow(['表名', '所属域', '存储位置', '上传策略', '表说明', '字段数', '主键', '唯一约束', '外键', '分区', '索引']);
for (const t of allTables) {
  const domain = domainOf(t.name);
  const idx = allIndexes.filter((x) => x.table === t.name).map((x) => x.name).join(', ');
  tableSheet.addRow([
    t.name, domain, storageOf(t.name), uploadPolicyOf(t.name), t.comment || '—',
    t.columns.length, t.primaryKey || '—', t.unique.join('; ') || '—',
    t.foreignKeys.join('; ') || '—', t.partition || '—', idx || '—'
  ]);
}
styleHeader(tableSheet);
styleBody(tableSheet, 2);
setWidths(tableSheet, [24, 20, 30, 34, 40, 10, 36, 46, 42, 40, 40]);

// 3. 字段字典
const colSheet = wb.addWorksheet('字段字典');
colSheet.addRow(['表名', '所属域', '字段名', '数据类型', '可空', '默认值', '键/约束', '枚举或 CHECK', '引用表', '业务含义', '敏感级别与处理要求']);
for (const t of allTables) {
  const domain = domainOf(t.name);
  const pkCols = t.primaryKey.match(/^\(([^)]+)\)/)?.[1]?.split(',').map((s) => s.trim()) ?? [];
  for (const c of t.columns) {
    const keys = [c.isPk || pkCols.includes(c.name) ? 'PK' : '', c.isUnique ? 'UQ' : '', c.references ? `FK→${c.references}` : ''].filter(Boolean).join(' / ') || '—';
    const check = c.check || (t.constraints.find((x) => x.includes(c.name) && /CHECK/i.test(x)) ?? '').replace(/,$/, '');
    let sensitive = '非敏感';
    if (t.name.startsWith('local_')) sensitive = '高敏感·仅本机加密，禁止上传';
    else if (['case_fingerprint', 'pseudonym_id', 'openid', 'external_subject'].includes(c.name)) sensitive = '去标识标识·禁展示/禁后台明细';
    else if (['body', 'body_template', 'reading_preview', 'reply_playbooks'].includes(c.name)) sensitive = '社区公开·须 R1–R6 机检 + 双人复核';
    colSheet.addRow([t.name, domain, c.name, c.type, c.nullable, c.default || '—', keys, check || '—', c.references || '—', c.comment || '—', sensitive]);
  }
}
styleHeader(colSheet);
styleBody(colSheet, 2);
setWidths(colSheet, [24, 20, 24, 18, 8, 14, 22, 50, 26, 56, 34]);

// 4. 枚举与约束
const enumSheet = wb.addWorksheet('枚举与约束');
enumSheet.addRow(['表名', '字段/约束', '类型', '允许值或规则', '来源']);
for (const t of allTables) {
  for (const c of t.columns) {
    const chk = c.check || t.constraints.find((x) => x.includes(c.name) && /CHECK/i.test(x));
    if (chk) enumSheet.addRow([t.name, c.name, '列级 CHECK', chk.replace(/^CHECK\s*\(/i, '').replace(/\)$/, ''), t.name.startsWith('local_') ? 'spec/schema.sql' : 'deploy/db/001_server_schema.sql']);
  }
  for (const con of t.constraints) {
    if (!/^CHECK/i.test(con)) continue;
    enumSheet.addRow([t.name, '表级约束', 'CHECK', con, 'deploy/db/001_server_schema.sql']);
  }
}
styleHeader(enumSheet);
styleBody(enumSheet);
setWidths(enumSheet, [24, 26, 16, 90, 36]);

// 5. 索引与分区
const idxSheet = wb.addWorksheet('索引与分区');
idxSheet.addRow(['表名', '对象类型', '名称', '列 / 表达式', '说明']);
for (const t of allTables) {
  if (t.partition) idxSheet.addRow([t.name, '分区', 'PARTITION BY RANGE', t.partition, '与月度盐销毁周期对齐，禁止日/周级下钻']);
}
for (const x of allIndexes) idxSheet.addRow([x.table, '索引', x.name, x.columns, '—']);
styleHeader(idxSheet);
styleBody(idxSheet);
setWidths(idxSheet, [24, 14, 34, 46, 54]);

// 6. 角色与 RLS
const rlsSheet = wb.addWorksheet('角色与RLS');
rlsSheet.addRow(['对象', '类型', '说明', '来源']);
const rlsRows = [
  ['app_api', '数据库角色', '在线请求最小权限：user_consent 按 app.uid 自读自写；agg_event 仅 INSERT(opted_in=1,emitted_flag=1)；只读已发布社区/基线；通过 pb_resolve_uid / pb_delete_account 隔离身份表', 'deploy/db/002_roles_rls.sql'],
  ['app_worker', '数据库角色', '离线批任务：SELECT agg_event / user_consent / monthly_salt_meta；INSERT/UPDATE baseline_snapshot、baseline_batches、monthly_salt_meta、event_outbox', 'deploy/db/002_roles_rls.sql'],
  ['pb_admin_ro', '数据库角色', '后台只读白名单表 + 审计表 INSERT/SELECT；无 identity_map、agg_event 明细 SELECT 权限', 'deploy/db/002_roles_rls.sql'],
  ['identity_map', 'RLS', '启用行级安全；仅 SECURITY DEFINER 函数 pb_resolve_uid / pb_delete_account 访问', 'deploy/db/002_roles_rls.sql'],
  ['user_consent', 'RLS', 'p_consent_self：uid = current_setting(app.uid, true)', 'deploy/db/002_roles_rls.sql'],
  ['agg_event', 'RLS', 'p_agg_insert_only：app_api 仅插入 opted_in=1 且 emitted_flag=1 的行', 'deploy/db/002_roles_rls.sql'],
  ['monthly_salt_meta', 'RLS', 'p_salt_read_meta：仅元数据可读，禁存盐值', 'deploy/db/002_roles_rls.sql'],
  ['pb_admin_aggregate_metrics()', 'SECURITY DEFINER', '后台仅获取 opt_in_rate / closed_events 等聚合指标，禁明细查询与联表反推', 'deploy/db/002_roles_rls.sql']
];
rlsRows.forEach((r) => rlsSheet.addRow(r));
styleHeader(rlsSheet);
styleBody(rlsSheet);
setWidths(rlsSheet, [32, 20, 100, 36]);

// 7. 变更记录
const changeSheet = wb.addWorksheet('变更记录');
changeSheet.addRow(['日期', '版本', '变更表/字段', '变更内容', '来源提交/PR', '同步人']);
changeSheet.addRow([new Date().toISOString().slice(0, 10), '1.0.0', '全部', '依据 001_server_schema.sql、002_roles_rls.sql 与 spec/schema.sql 生成初版数据库字典', 'init', '—']);
changeSheet.addRow([new Date().toISOString().slice(0, 10), '1.1.0', 'sync_blob / sync_device / sync_pairing / sync_recovery_escrow / sync_settings', '新增 P3-04 E2EE 跨设备同步表与按 uid 行级隔离 RLS；app_api 可读写、app_worker 仅按留存策略清理过期密文、pb_admin_ro 无权限；社区两表新增 submitted_at 用于 24h 复核 SLA', 'P3-04/P4', '—']);
styleHeader(changeSheet);
styleBody(changeSheet);
setWidths(changeSheet, [14, 12, 34, 80, 26, 16]);

const outDir = resolve(root, 'reports');
const out = resolve(outDir, '数据库字典.xlsx');
mkdirSync(outDir, { recursive: true });
await wb.xlsx.writeFile(out);
console.log(`OK: ${out} | tables=${allTables.length} columns=${allTables.reduce((s, t) => s + t.columns.length, 0)} indexes=${allIndexes.length} sheets=${wb.worksheets.length}`);
