// 生成四端共享 golden vector（20 组典型 case + 哈希/HMAC 向量），由 @paybuddy/core 单一来源导出。
// 任何规则包变更须重跑本脚本并同步三端内核测试。
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  amountToBucket, decide, deriveCaseFingerprint, derivePseudonymId,
  inferBlocker, overdueToBucket, sha256Hex, toneCapFor, DEFAULT_RULESET
} from '../packages/core/dist/index.js';

const root = resolve(import.meta.dirname, '..');
const blockers = ['走流程', '最近忙', '承诺又拖', '验收未过', '无回应', '其他'];
const amounts = ['600', '8600', '32000', '120000'];
const overdue = [0, 3, 7, 12, 18, 35, 65, 95];
const tiers = ['low', 'mid', 'high'];

const cases = [];
for (let i = 0; i < 20; i++) {
  const amount = amounts[i % amounts.length];
  const days = overdue[i % overdue.length];
  const blocker = blockers[i % blockers.length];
  const tier = tiers[i % tiers.length];
  const term_bucket = ['0-7', '8-30', '31-60'][i % 3];
  const amount_bucket = amountToBucket(amount);
  const overdue_bucket = overdueToBucket(days);
  const d = decide({
    local_case: { amount_bucket, term_bucket, overdue_bucket, blocker_code: blocker, overdue_days: days },
    local_client: { relation_capital_tier: tier, client_type_coarse: tier === 'high' ? '企业' : '小微' }
  });
  cases.push({
    id: `GV-${String(i + 1).padStart(2, '0')}`,
    amount, amount_bucket, overdue_days: days, overdue_bucket, term_bucket,
    blocker_code: blocker, inferred_blocker: inferBlocker(blocker),
    relation_capital_tier: tier,
    recommend_timing: d.recommend_timing,
    tone_cap: d.tone_cap,
    tone_cap_for_tier: toneCapFor(tier, DEFAULT_RULESET),
    evidence: d.evidence,
    choices: d.timing_compare.map((c) => c.choice)
  });
}

const salt = 'monthly-salt-2026-12';
const pseudonym = derivePseudonymId(salt, 'uid-1');
const golden = {
  ruleset_version: DEFAULT_RULESET.version,
  crypto: {
    sha256_abc: sha256Hex('abc'),
    hmac_uid: pseudonym,
    case_fingerprint: deriveCaseFingerprint(salt, pseudonym, '2026-09', '2k-1w')
  },
  counts: { cases: cases.length, tone_templates: 18, redlines: DEFAULT_RULESET.redline_checks.length },
  cases
};

const out = resolve(root, 'clients/native/golden-vectors.json');
writeFileSync(out, JSON.stringify(golden, null, 2) + '\n', 'utf8');
console.log(`NATIVE_GOLDEN_OK: ${out} | cases=${cases.length} version=${DEFAULT_RULESET.version}`);
