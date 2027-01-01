// P4 三端静态与 golden vector 对齐闸门。
// ArkTS 内核由 esbuild 转译后逐字段执行 20 组 golden vector；
// Kotlin / Swift 受本机缺少 Android SDK / Xcode 限制，执行符号、常量与红线一致性静态校验。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const read = (p) => readFileSync(resolve(root, p), 'utf8');
const failures = [];
const golden = JSON.parse(read('clients/native/golden-vectors.json'));

if (golden.ruleset_version !== '1.0.0' || golden.cases.length !== 20) {
  failures.push('native golden vectors must be ruleset 1.0.0 with 20 cases');
}

// 1. ArkTS 内核实际执行 20 组向量与加密向量
const bundled = await build({
  entryPoints: [resolve(root, 'clients/native/harmonyos/entry/src/main/ets/core/PayBuddyCore.ets')],
  bundle: true, write: false, format: 'esm', platform: 'neutral',
  resolveExtensions: ['.ets', '.ts', '.js'],
  loader: { '.ets': 'ts' }
});
const moduleUrl = `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`;
const { PayBuddyCore } = await import(moduleUrl);

const check = (cond, msg) => { if (!cond) failures.push(msg); };
check(PayBuddyCore.sha256Hex('abc') === golden.crypto.sha256_abc, 'ArkTS sha256 vector mismatch');
const pseudo = PayBuddyCore.derivePseudonymId('monthly-salt-2026-12', 'uid-1');
check(pseudo === golden.crypto.hmac_uid, 'ArkTS hmac vector mismatch');
check(PayBuddyCore.deriveCaseFingerprint('monthly-salt-2026-12', pseudo, '2026-09', '2k-1w') === golden.crypto.case_fingerprint,
  'ArkTS fingerprint vector mismatch');

for (const c of golden.cases) {
  const id = `ArkTS ${c.id}`;
  check(PayBuddyCore.amountToBucket(c.amount) === c.amount_bucket, `${id} amount_bucket`);
  check(PayBuddyCore.overdueToBucket(c.overdue_days) === c.overdue_bucket, `${id} overdue_bucket`);
  check(PayBuddyCore.inferBlocker(c.blocker_code) === c.inferred_blocker, `${id} inferred_blocker`);
  check(PayBuddyCore.toneCapFor(c.relation_capital_tier) === c.tone_cap_for_tier, `${id} tone_cap_for_tier`);
  const d = PayBuddyCore.decide(c.blocker_code, c.overdue_bucket, c.relation_capital_tier);
  check(d.recommend_timing === c.recommend_timing, `${id} recommend_timing`);
  check(d.tone_cap === c.tone_cap, `${id} tone_cap`);
  check(JSON.stringify(d.evidence) === JSON.stringify(c.evidence), `${id} evidence`);
  check(JSON.stringify(d.choices) === JSON.stringify(c.choices), `${id} choices`);
}
check(PayBuddyCore.checkRedline('林老师好，方便确认一下流程进度吗？'), 'ArkTS redline false positive');
check(!PayBuddyCore.checkRedline('再不付就发律师函'), 'ArkTS redline false negative');
check(!PayBuddyCore.validateProjectionPayload({ amount_bucket: '2k-1w', client: '林老师' }), 'ArkTS projection gate leaked');

// 2. Kotlin / Swift 内核符号与规则包版本静态一致性
const kt = read('clients/native/android/app/src/main/java/com/paybuddy/core/PayBuddyCore.kt');
const swift = read('clients/native/ios/PayBuddy/Core/PayBuddyCore.swift');
for (const [name, src] of [['Kotlin', kt], ['Swift', swift]]) {
  for (const sym of ['sha256Hex', 'hmacSha256Hex', 'derivePseudonymId', 'deriveCaseFingerprint',
    'amountToBucket', 'overdueToBucket', 'inferBlocker', 'toneCapFor', 'pickTiming', 'decide',
    'checkRedline', 'findForbiddenFields', 'validateProjectionPayload', 'deriveState', 'detectBrokenLinks']) {
    check(src.includes(sym), `${name} missing symbol ${sym}`);
  }
  check(src.includes('1.0.0'), `${name} ruleset version missing`);
  check(src.includes('G1-PROVISIONAL-2026-11'), `${name} baseline_ref missing`);
  check(src.includes('event_id') && src.includes('uploaded_at'), `${name} projection whitelist incomplete`);
}

// 3. 权限与商店合规材料检查（三条红线 + 最小权限）
const manifest = read('clients/native/android/app/src/main/AndroidManifest.xml');
check(!/SYSTEM_ALERT_WINDOW|READ_SMS|READ_CONTACTS|QUERY_ALL_PACKAGES/.test(manifest), 'Android forbidden permission');
check(manifest.includes('android:allowBackup="false"'), 'Android allowBackup must be false');
const plist = read('clients/native/ios/Info.plist');
check(!plist.includes('NSCameraUsageDescription'), 'iOS unused camera permission must not be declared');
check(plist.includes('NSPhotoLibraryUsageDescription'), 'iOS photo library description missing');
const privacy = read('clients/native/ios/PayBuddy/PrivacyInfo.xcprivacy');
check(privacy.includes('NSPrivacyTracking</key>') && privacy.includes('<false/>'), 'iOS PrivacyInfo tracking manifest missing');
for (const f of [
  'clients/native/android/app/build.gradle.kts',
  'clients/native/android/settings.gradle.kts',
  'clients/native/ios/PayBuddy.xcodeproj/project.yml',
  'clients/native/harmonyos/build-profile.json5',
  'clients/native/harmonyos/hvigorfile.ts',
  'clients/native/harmonyos/oh-package.json5',
  'clients/native/compliance/android-data-safety.md',
  'clients/native/compliance/ios-app-privacy.md',
  'clients/native/compliance/harmonyos-privacy.md'
]) {
  try { read(f); } catch { failures.push(`missing native artifact: ${f}`); }
}

if (failures.length > 0) {
  console.error('NATIVE_CHECK_FAILED');
  failures.forEach((f) => console.error(` - ${f}`));
  process.exit(1);
}
console.log(`NATIVE_CHECK_OK: 20 golden vectors (ArkTS executed), Kotlin/Swift parity, 3-platform compliance manifests`);
