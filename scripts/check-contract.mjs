import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import YAML from 'yaml';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const failures = [];

// 1. OpenAPI 契约合法且不存在代发/聊天同步/个案上传端点
const spec = YAML.parse(read('spec/openapi.yaml'));
if (!spec?.openapi?.startsWith('3.')) failures.push('OpenAPI version missing');
const forbiddenTokens = ['auto_send', 'send_message', 'push_message_to_contact', 'sync_chat_history', 'upload_local_case', '/admin/v1/users', '/admin/v1/cases', '/admin/v1/identity/'];
for (const path of Object.keys(spec.paths ?? {})) {
  for (const token of forbiddenTokens) {
    if (path.toLowerCase().includes(token.toLowerCase())) failures.push(`forbidden path: ${path}`);
  }
}
const projectionSchema = spec.components?.schemas?.AggEventProjection;
if (projectionSchema?.additionalProperties !== false) failures.push('AggEventProjection must set additionalProperties: false');

// 2. 服务端 SQL 不得创建域一 local_* 表
for (const file of ['deploy/db/001_server_schema.sql', 'deploy/db/002_roles_rls.sql', 'deploy/db/003_subject_migration_readiness.sql', 'deploy/db/005_recovery_sync.sql']) {
  const sql = read(file).replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  if (/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?local_/i.test(sql)) failures.push(`local_* table in ${file}`);
  if (/SERIAL|AUTOINCREMENT/i.test(sql)) failures.push(`auto-increment PK in ${file}`);
}
if (!read('deploy/db/001_server_schema.sql').includes('PARTITION BY RANGE (contribution_month)')) {
  failures.push('agg_event monthly partition missing');
}
if (!read('deploy/db/002_roles_rls.sql').includes('pb_admin_ro')) failures.push('pb_admin_ro role missing');

// 2b. 主体变更（个人→企业）与 AppID 迁移预留
const schema001 = read('deploy/db/001_server_schema.sql').replace(/\s+/g, ' ');
const migration003 = read('deploy/db/003_subject_migration_readiness.sql');
for (const token of ['app_id TEXT NOT NULL DEFAULT', 'UNIQUE (platform, app_id, external_subject)',
  'policy_version TEXT NOT NULL DEFAULT', "subject_type TEXT NOT NULL DEFAULT 'personal' CHECK (subject_type IN ('personal','enterprise'))"]) {
  if (!schema001.includes(token)) failures.push(`subject migration readiness missing in 001: ${token}`);
}
if (!read('deploy/db/002_roles_rls.sql').includes('p_app_id TEXT DEFAULT \'\',') ||
    !read('deploy/db/002_roles_rls.sql').includes("p_subject_type TEXT DEFAULT 'personal'")) {
  failures.push('pb_resolve_uid must accept app_id, policy_version and subject_type');
}
for (const token of ['ADD COLUMN IF NOT EXISTS', 'DROP FUNCTION IF EXISTS pb_resolve_uid(TEXT, TEXT, TEXT)', 'identity_map_platform_app_subject_key']) {
  if (!migration003.includes(token)) failures.push(`idempotent migration missing in 003: ${token}`);
}

// 3. 规则包与 field-mapping.json 红线一致
const ruleset = JSON.parse(read('spec/ruleset.json'));
const mapping = JSON.parse(read('spec/field-mapping.json'));
if (ruleset.redline_checks.length !== mapping.redline_checks.length) failures.push('redline checks count mismatch');
for (const r of mapping.redline_checks) {
  const found = ruleset.redline_checks.find((x) => x.id === r.id && x.pattern === r.pattern);
  if (!found) failures.push(`redline rule mismatch: ${r.id}`);
}
if (ruleset.redlines.no_auto_send !== true) failures.push('no_auto_send must be true');
if (ruleset.projection_whitelist.length !== mapping.decision_to_agg.fields.length) failures.push('projection whitelist mismatch');

// 4. 源码静态扫描（排除测试、contract 脚本与本机域一定义）
const scanDirs = [
  'packages/core/src', 'services/api/src', 'clients/local-core/src', 'services/admin',
  'clients/miniprogram'
];
const identifierBlacklist = ['auto_send', 'send_message', 'push_message_to_contact', 'sync_chat_history', 'upload_local_case'];
for (const dir of scanDirs) {
  const base = resolve(root, dir);
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = resolve(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name === 'tuoda-core.js') continue; // 由 packages/core 生成的 CommonJS 包，源已扫描
      else if (['.ts', '.js', '.mjs', '.html'].includes(extname(entry.name))) {
        const src = readFileSync(p, 'utf8');
        for (const [lineNo, line] of src.split('\n').entries()) {
          if (/^\s*(\/\/|\*|\/\*)/.test(line) || /forbidden|blacklist|denylist/i.test(line)) continue;
          for (const token of identifierBlacklist) {
            if (new RegExp(`\\b${token}\\b`, 'i').test(line)) {
              failures.push(`forbidden identifier ${token} in ${dir}/${entry.name}:${lineNo + 1}`);
            }
          }
        }
      }
    }
  };
  walk(base);
}

// 5. G1 小程序产物与 SPI 边界检查
for (const f of [
  'clients/miniprogram/utils/tuoda-core.js',
  'clients/miniprogram/utils/runtime.js',
  'clients/miniprogram/utils/service.js'
]) {
  if (!existsSync(resolve(root, f))) failures.push(`missing miniprogram runtime: ${f}`);
}
if (existsSync(resolve(root, 'clients/miniprogram/utils/data.js'))) failures.push('demo data.js still present');
const pageDir = resolve(root, 'clients/miniprogram/pages');
for (const page of readdirSync(pageDir)) {
  const js = resolve(pageDir, page, `${page}.js`);
  if (!existsSync(js)) { failures.push(`missing page script: ${page}`); continue; }
  const src = readFileSync(js, 'utf8');
  if (/\bwx\.(request|uploadFile|login|getClipboardData|chooseMedia|setClipboardData)\s*\(/.test(src)) {
    failures.push(`page bypasses SPI: ${page}`);
  }
}

if (failures.length > 0) {
  console.error('CONTRACT_CHECK_FAILED');
  failures.forEach((f) => console.error(` - ${f}`));
  process.exit(1);
}
console.log(`CONTRACT_CHECK_OK: ${Object.keys(spec.paths).length} endpoints, ${ruleset.redline_checks.length} redlines, 0 local_* server tables`);
