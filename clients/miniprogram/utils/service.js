// 小程序业务服务：把 7 页面与 @tuoda/core 真实内核、SPI、本地加密四表连起来。
// 域一字段仅在本机内存与 EncryptedStore 中出现，所有出站经 runtime.transport 白名单闸门。
const runtime = require('./runtime.js');
const core = require('./tuoda-core.js');

const PRIVACY_KEY = 'tuoda.privacy.accepted';
const RULESET_ETAG_KEY = 'tuoda.ruleset.etag';
const RULESET_CACHE_KEY = 'tuoda.ruleset.cache';
const CONSENT_KEY = 'tuoda.consent';
const BASELINE_ETAG_KEY = 'tuoda.baseline.etag';
const BASELINE_CACHE_KEY = 'tuoda.baseline.cache';
const RECOVERY_KEY_STORAGE = 'tuoda.sync.recovery_key'; // 仅本机保存，永不上传明文
const RECOVERY_TABLES = ['local_client', 'local_case', 'local_decision_log', 'local_user_adoption'];
const CLIENT_ID = 'client_local_1';

const REPLY_SCENES = {
  '走流程': ['流程还没好', '再等等', '不回复'],
  '最近忙': ['最近忙', '下周吧', '不回复'],
  '承诺又拖': ['下周吧', '你这催得急', '不回复'],
  '验收未过': ['你这催得急', '再拖两周', '不回复'],
  '无回应': ['不回复'],
  '其他': ['再等等', '不回复']
};

function pad(n) { return String(n).padStart(2, '0'); }

function isoDate(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDueDate(text) {
  const s = String(text || '');
  let m = s.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (m) return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  m = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (!m) return null;
  const now = new Date();
  let y = now.getFullYear();
  let due = new Date(y, Number(m[1]) - 1, Number(m[2]));
  if (due.getTime() > now.getTime() + 86400000) { y -= 1; due = new Date(y, Number(m[1]) - 1, Number(m[2])); }
  return `${y}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`;
}

function computeOverdueDays(dueDate, now = new Date()) {
  if (!dueDate) return 0;
  const parts = dueDate.split('-').map(Number);
  if (parts.length !== 3) return 0;
  const due = new Date(parts[0], parts[1] - 1, parts[2]);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.max(0, Math.round((today.getTime() - due.getTime()) / 86400000));
}

function isExactDate(text) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(text || '').trim());
}

function fieldMap(fields) {
  const map = {};
  for (const f of fields || []) map[f.key] = f;
  return map;
}

// 兼容关闭 ES6 转译后的小程序 JSCore（部分基础库无 Object.fromEntries / Array.prototype.flat）
function confidenceMap(fields) {
  const map = {};
  for (const f of fields || []) map[f.key] = f.confidence;
  return map;
}

function createPaybuddyService(wx, options = {}) {
  const rt = options.runtime || runtime.createRuntime(wx, options);
  let ruleset = core.DEFAULT_RULESET;
  let capabilities = { community_enabled: false, projection_enabled: false, ruleset_version: ruleset.version };
  let consent = { opted_in: 0, cloud_sync: 0 };
  let identityReady = false;
  let currentCaseId = null;
  let cases = [];
  let logs = [];
  let adoptions = [];
  let localClient = { client_id: CLIENT_ID, relation_capital_tier: 'mid', client_type_coarse: '小微' };
  let lastDecisionId = null;
  let syncKeyB64 = null;
  let activeBaseline = null;

  function storageGet(key, fallback = null) {
    const v = wx.getStorageSync(key);
    return v === '' || v === undefined ? fallback : v;
  }

  function privacyAccepted() { return Boolean(storageGet(PRIVACY_KEY, false)); }
  function acceptPrivacy() {
    // 先确认本地加密种子与四张 local_* 表可用，再写入同意标记，避免标记与存储状态不一致
    void rt.secureStore;
    wx.setStorageSync(PRIVACY_KEY, true);
    return true;
  }

  function localRecoveryKey() { return String(storageGet(RECOVERY_KEY_STORAGE, '') || ''); }
  function setLocalRecoveryKey(key) {
    if (key) wx.setStorageSync(RECOVERY_KEY_STORAGE, key);
    else wx.removeStorageSync(RECOVERY_KEY_STORAGE);
  }
  function parseRecoveryKey(key) {
    const k = String(key || '').trim();
    try {
      if (core.base64ToBytes(k).length !== 32) throw new Error('INVALID_RECOVERY_KEY');
    } catch { throw new Error('INVALID_RECOVERY_KEY'); }
    return k;
  }

  async function syncRuleset() {
    const etag = storageGet(RULESET_ETAG_KEY, '');
    try {
      const res = await rt.api.get('/v1/ruleset', etag ? { 'If-None-Match': etag } : {});
      if (res.status === 304) {
        const cached = storageGet(RULESET_CACHE_KEY, null);
        if (cached) ruleset = core.loadRuleset(cached);
        return { version: ruleset.version, fromCache: true };
      }
      if (res.status === 200 && res.data && res.data.ruleset) {
        ruleset = core.loadRuleset(res.data.ruleset);
        wx.setStorageSync(RULESET_ETAG_KEY, res.data.etag || `"${ruleset.version}"`);
        wx.setStorageSync(RULESET_CACHE_KEY, ruleset);
        return { version: ruleset.version, fromCache: false };
      }
    } catch { /* 断网或版本异常时回退内置规则包 */ }
    ruleset = core.DEFAULT_RULESET;
    return { version: ruleset.version, fromCache: true, rollback: true };
  }

  // P5-01：按 baseline_ref / ETag 切换真实匿名批次；不可用时回退 G1 保守先验
  async function syncBaseline() {
    const etag = storageGet(BASELINE_ETAG_KEY, '');
    const headers = etag ? { 'If-None-Match': etag } : {};
    try {
      const res = await rt.api.get('/v1/baseline', headers);
      if (res.status === 304) {
        activeBaseline = storageGet(BASELINE_CACHE_KEY, null);
        return activeBaseline;
      }
      if (res.status === 200 && res.data && res.data.release_batch) {
        activeBaseline = {
          release_batch: res.data.release_batch,
          items: res.data.items || [],
          sample_note: res.data.sample_note || ''
        };
        wx.setStorageSync(BASELINE_ETAG_KEY, res.data.etag || `"${res.data.release_batch}"`);
        wx.setStorageSync(BASELINE_CACHE_KEY, activeBaseline);
        return activeBaseline;
      }
    } catch { /* 离线或批次下线时保持保守先验 */ }
    // 批次被下线或服务端返回 404/304 且无批次时，清除生效批次
    activeBaseline = null;
    wx.removeStorageSync(BASELINE_ETAG_KEY);
    wx.removeStorageSync(BASELINE_CACHE_KEY);
    return null;
  }

  function snapshotKey(item) {
    const id = String(item.snapshot_id || '');
    const parts = id.split(':');
    return parts.length >= 3 ? parts[1] : '';
  }

  function parsePercent(text) {
    const m = String(text || '').match(/(\d+(?:\.\d+)?)\s*%/);
    return m ? Number(m[1]) / 100 : null;
  }

  function buildBaselineInput(blocker, overdueBucket) {
    if (!activeBaseline || !activeBaseline.items || !activeBaseline.items.length) return undefined;
    const items = activeBaseline.items;
    const match = (metric, preferExact) => {
      const exact = items.find((i) => i.metric_code === metric && snapshotKey(i) === `${blocker}|${overdueBucket}`);
      if (exact) return exact;
      if (preferExact) return undefined;
      return items.find((i) => i.metric_code === metric && snapshotKey(i) === blocker);
    };
    const km = match('km_7d', false);
    if (!km) return undefined;
    const kmValue = parsePercent(km.value_rounded);
    if (kmValue === null) return undefined;
    const keep = match('relation_keep_rate', false);
    const keepRate = keep ? parsePercent(keep.value_rounded) : null;
    const cost = keepRate === null ? 2 : Math.max(1, Math.min(4, Math.round(5 - keepRate * 5)));
    const row = { km_7d: kmValue, relation_cost: cost, n: Number(km.n) || 20 };
    return {
      now: row, wait3: row,
      release_batch: activeBaseline.release_batch,
      sample_note: activeBaseline.sample_note
    };
  }

  async function loadConsent() {
    try {
      const cached = storageGet(CONSENT_KEY, consent);
      if (cached) consent = cached;
      if (rt.identity.token()) {
        const res = await rt.api.get('/v1/consent');
        if (res.status === 200 && res.data) {
          consent = { opted_in: Number(res.data.opted_in) || 0, cloud_sync: Number(res.data.cloud_sync) || 0 };
          wx.setStorageSync(CONSENT_KEY, consent);
        }
      }
    } catch { /* 离线时沿用本机同意状态 */ }
    return consent;
  }

  async function loadLocalState() {
    if (!privacyAccepted()) return;
    const store = rt.secureStore;
    try {
      localClient = (await store.get('local_client', CLIENT_ID)) || localClient;
    } catch (err) {
      console.warn('[tuoda] 本机客户档案密文不可读，已跳过', err && err.message);
    }
    cases = await store.list('local_case', { skipInvalid: true });
    logs = await store.list('local_decision_log', { skipInvalid: true });
    adoptions = await store.list('local_user_adoption', { skipInvalid: true });
    cases.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
    if (!currentCaseId || !cases.some((c) => c.case_id === currentCaseId)) {
      currentCaseId = cases[0] ? cases[0].case_id : null;
    }
  }

  async function bootstrap() {
    try {
      await rt.identity.silentId();
      identityReady = true;
    } catch { identityReady = false; }
    await syncRuleset();
    await syncBaseline();
    try {
      const res = await rt.api.get('/v1/capabilities');
      if (res.status === 200) capabilities = Object.assign(capabilities, res.data);
    } catch { /* 离线使用内置能力 */ }
    await loadConsent();
    await loadLocalState();
    return { identityReady, capabilities, rulesetVersion: ruleset.version, privacyAccepted: privacyAccepted() };
  }

  function getCapabilities() { return capabilities; }
  function getRulesetVersion() { return ruleset.version; }
  function currentCase() { return cases.find((c) => c.case_id === currentCaseId) || null; }
  function listCases() { return cases.slice(); }
  function setCurrentCase(caseId) {
    if (cases.some((c) => c.case_id === caseId)) currentCaseId = caseId;
    return currentCase();
  }
  function getClientProfile() { return Object.assign({}, localClient); }
  function getLogs(caseId) { return logs.filter((l) => !caseId || l.case_id === caseId); }
  function getLastDecision() { return logs.find((l) => l.decision_id === lastDecisionId) || null; }

  async function setClientProfile(patch) {
    localClient = Object.assign({}, localClient, patch, { updated_at: new Date().toISOString() });
    await rt.secureStore.put('local_client', CLIENT_ID, localClient);
    maybeAutoBackup();
    return localClient;
  }

  async function newCase(sourceChannel, fields = []) {
    if (!privacyAccepted()) throw new Error('PRIVACY_CONSENT_REQUIRED');
    const now = new Date().toISOString();
    const caseId = `case_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const initial = core.validateCapture(fields, sourceChannel, ruleset);
    const rec = {
      case_id: caseId,
      client_id: CLIENT_ID,
      source_channel: sourceChannel,
      fields: initial.fields,
      confidence: confidenceMap(initial.fields),
      low_conf_fields: initial.low_conf_fields,
      summary_edit_count: 0,
      derived: {},
      created_at: now,
      updated_at: now
    };
    await rt.secureStore.put('local_case', caseId, rec);
    cases.unshift(rec);
    currentCaseId = caseId;
    maybeAutoBackup();
    return rec;
  }

  function parseResponse(res, sourceChannel) {
    if (res.status !== 200 || !res.data) throw new Error(`PARSE_FAILED:${res.status}`);
    const raw = res.data.fields || [];
    const values = raw.map((f) => ({
      key: f.key, value: f.value, confidence: f.confidence,
      user_confirmed: (f.confidence ?? 0) === 0
    }));
    return {
      source_channel: sourceChannel,
      capture: core.validateCapture(values, sourceChannel, ruleset),
      ruleset_version: res.data.ruleset_version,
      ttl_seconds: res.data.ttl_seconds
    };
  }

  async function parseImage(filePath) {
    const res = await rt.api.uploadImage(filePath);
    return parseResponse(res, 'image_ocr');
  }

  async function parseText(text) {
    const res = await rt.api.post('/v1/parse/text', { text });
    return parseResponse(res, 'text_paste');
  }

  function parseQuick(values) {
    const input = Object.entries(values || {}).map(([key, value]) => ({ key, value, user_confirmed: true }));
    return { source_channel: 'quick', capture: core.validateCapture(input, 'quick', ruleset), ruleset_version: ruleset.version };
  }

  function deriveBuckets(fields) {
    const map = fieldMap(fields);
    const dueText = map.dueDate ? map.dueDate.value : '';
    const dueDate = parseDueDate(dueText);
    const overdueDays = computeOverdueDays(dueDate);
    const blockerText = [map.blocker && map.blocker.value, map.promise && map.promise.value].filter(Boolean).join(' ');
    return {
      amount_bucket: core.amountToBucket(map.amount ? map.amount.value : ''),
      term_bucket: core.termToBucket(dueText),
      overdue_bucket: core.overdueToBucket(overdueDays),
      blocker_code: core.inferBlocker(blockerText),
      first_due_month: dueDate ? dueDate.slice(0, 7) : new Date().toISOString().slice(0, 7),
      overdue_days: overdueDays,
      due_date_exact: dueDate
    };
  }

  async function confirmSummary(caseId, fields, editCountDelta = 0) {
    const rec = cases.find((c) => c.case_id === caseId);
    if (!rec) throw new Error('CASE_NOT_FOUND');
    const capture = core.validateCapture(fields, rec.source_channel, ruleset);
    if (!capture.valid) throw new Error(capture.errors.join(','));
    const now = new Date().toISOString();
    let edits = Number(rec.summary_edit_count || 0) + editCountDelta;
    // 与原始识别值不同的字段一律视为用户已核对（conf=0）
    const prev = fieldMap(rec.fields);
    const normalized = capture.fields.map((f) => {
      const old = prev[f.key];
      const changed = old && old.value !== f.value;
      if (changed) edits++;
      return changed ? Object.assign({}, f, { confidence: 0, user_confirmed: true }) : f;
    });
    const derived = deriveBuckets(normalized);
    const updated = Object.assign({}, rec, {
      fields: normalized,
      confidence: confidenceMap(normalized),
      low_conf_fields: capture.low_conf_fields.filter((k) => normalized.find((f) => f.key === k && !f.user_confirmed)),
      summary_edit_count: edits,
      derived,
      updated_at: now
    });
    await rt.secureStore.put('local_case', caseId, updated);
    cases = cases.map((c) => c.case_id === caseId ? updated : c);
    currentCaseId = caseId;
    await ensureDecisionLog(caseId, { summary_edit_count: edits });
    maybeAutoBackup();
    return updated;
  }

  async function ensureDecisionLog(caseId, patch = {}) {
    let log = logs.find((l) => l.case_id === caseId);
    if (!log) {
      const now = new Date().toISOString();
      log = {
        decision_id: `dec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        case_id: caseId,
        emitted_at: null,
        promised_date_exact: null,
        result_code: null,
        closed_at: null,
        summary_edit_count: 0,
        created_at: now,
        updated_at: now
      };
      logs.unshift(log);
    }
    log = Object.assign({}, log, patch, { updated_at: new Date().toISOString() });
    await rt.secureStore.put('local_decision_log', log.decision_id, log);
    logs = logs.map((l) => l.decision_id === log.decision_id ? log : l);
    return log;
  }

  async function getDecision(caseId) {
    const rec = cases.find((c) => c.case_id === caseId);
    if (!rec || !rec.derived || !rec.derived.blocker_code) throw new Error('SUMMARY_NOT_CONFIRMED');
    const map = fieldMap(rec.fields);
    const closed = logs.filter((l) => l.result_code && l.result_code !== 'still_open');
    const costs = closed.map((l) => Number(l.relation_damage_score)).filter((n) => n >= 1 && n <= 5);
    const input = {
      local_case: {
        amount_bucket: rec.derived.amount_bucket,
        term_bucket: rec.derived.term_bucket,
        overdue_bucket: rec.derived.overdue_bucket,
        blocker_code: rec.derived.blocker_code,
        first_due_month: rec.derived.first_due_month,
        overdue_days: rec.derived.overdue_days
      },
      local_client: {
        relation_capital_tier: localClient.relation_capital_tier,
        client_type_coarse: localClient.client_type_coarse
      },
      personal_closed_cases: closed.length,
      personal_relation_cost_avg: costs.length ? costs.reduce((a, b) => a + b, 0) / costs.length : undefined,
      baseline: buildBaselineInput(rec.derived.blocker_code, rec.derived.overdue_bucket)
    };
    const result = core.decide(input, ruleset);
    const renderInput = {
      client: map.client ? map.client.value : '',
      amount: map.amount ? map.amount.value : '',
      delivery: map.delivery ? map.delivery.value : '',
      due_date: map.dueDate ? map.dueDate.value : '',
      overdue_days: rec.derived.overdue_days,
      promise_text: map.promise ? map.promise.value : ''
    };
    const tones = result.tone_variants.map((v) => {
      const rendered = core.renderTone(v, renderInput, ruleset);
      return Object.assign({}, v, { text: rendered.text, lines: rendered.lines, warning: rendered.warning });
    });
    const sceneKeys = REPLY_SCENES[rec.derived.blocker_code] || REPLY_SCENES['其他'];
    const replies = result.reply_playbooks.filter((p) => sceneKeys.includes(p.trigger));
    // P3-03：仅合并用户显式收藏的社区句式/接话预案，去重且不替换即将发出的主文案
    const seenReplies = new Set(replies.map((r) => r.reply));
    for (const adoption of adoptions) {
      if (adoption.item_type !== 'pattern' || !adoption.body) continue;
      if (seenReplies.has(adoption.body)) continue;
      seenReplies.add(adoption.body);
      replies.push({ trigger: adoption.trigger || '社区收藏', reply: adoption.body, source_tag: 'community' });
    }
    const compare = result.timing_compare.map((c) => Object.assign({}, c, {
      range_text: `${Math.round(c.km_7d_range[0] * 100)}%–${Math.round(c.km_7d_range[1] * 100)}%`,
      cost_text: `${c.relation_cost}/5`,
      provisional: c.source_tag === 'provisional_prior'
    }));
    await ensureDecisionLog(caseId, {
      ruleset_version: result.ruleset_version,
      baseline_ref: result.baseline_ref,
      recommend_timing: result.recommend_timing,
      tone_cap: result.tone_cap
    });
    return Object.assign({}, result, {
      tones, replies, compare,
      provisional: result.baseline_ref === ruleset.cold_start_priors.baseline_ref,
      sample_note: compare[0] ? compare[0].sample_note : ruleset.cold_start_priors.sample_note,
      case_id: caseId
    });
  }

  function getState(caseId) {
    const log = logs.find((l) => l.case_id === caseId);
    if (!log) return core.deriveState({ emitted_at: null, promised_date_exact: null, result_code: null, closed_at: null }, ruleset);
    return core.deriveState(log, ruleset);
  }

  async function applyStateEvent(caseId, event) {
    const log = await ensureDecisionLog(caseId);
    const next = core.applyEvent(log, event, ruleset);
    await rt.secureStore.put('local_decision_log', next.decision_id, next);
    logs = logs.map((l) => l.decision_id === next.decision_id ? next : l);
    maybeAutoBackup();
    return { log: next, state: core.deriveState(next, ruleset) };
  }

  async function emit(caseId, toneLevel) {
    const result = await applyStateEvent(caseId, { type: 'MARK_EMITTED', at: new Date().toISOString() });
    await ensureDecisionLog(caseId, { tone_level: toneLevel });
    return result;
  }

  async function recordPromise(caseId, exactDate) {
    if (!isExactDate(exactDate)) throw new Error('EXACT_DATE_REQUIRED');
    return applyStateEvent(caseId, { type: 'RECORD_PROMISE', promised_date_exact: exactDate });
  }

  async function recordResult(caseId, resultCode) {
    if (!['paid', 'unpaid_escalated', 'still_open'].includes(resultCode)) throw new Error('INVALID_RESULT_CODE');
    const result = await applyStateEvent(caseId, { type: 'RECORD_RESULT', result_code: resultCode, at: new Date().toISOString() });
    if (result.state.projection_eligible) await maybeProject(caseId);
    return result;
  }

  /** P3-01：双闸门后的 opt-in 匿名投影；仅白名单字段出站，指纹由服务端按月度盐重算 */
  async function maybeProject(caseId) {
    const rec = cases.find((c) => c.case_id === caseId);
    const log = logs.find((l) => l.case_id === caseId);
    if (!rec || !log) return { skipped: 'NO_CASE_OR_LOG' };
    if (consent.opted_in !== 1) return { skipped: 'NOT_OPTED_IN' };
    if (!capabilities.projection_enabled) return { skipped: 'FEATURE_DISABLED' };
    const state = core.deriveState(log, ruleset);
    if (!state.projection_eligible) return { skipped: 'NOT_CLOSED' };
    if (log.projected_at) return { skipped: 'ALREADY_PROJECTED' };

    const emitted = Date.parse(log.emitted_at);
    const closed = Date.parse(log.closed_at || new Date().toISOString());
    const daysToPay = log.result_code === 'paid' && !Number.isNaN(emitted) && !Number.isNaN(closed)
      ? Math.min(90, Math.max(0, Math.round((closed - emitted) / 86400000))) : null;
    const candidate = {
      event_id: log.decision_id,
      case_fingerprint: core.hmacSha256Hex('client-local-placeholder', log.decision_id), // 服务端用当月 KMS 盐重算，不信任客户端指纹
      contribution_month: rec.derived.first_due_month,
      amount_bucket: rec.derived.amount_bucket,
      term_bucket: rec.derived.term_bucket,
      client_type_coarse: localClient.client_type_coarse,
      overdue_bucket: rec.derived.overdue_bucket,
      blocker_code: rec.derived.blocker_code,
      timing_choice: log.recommend_timing || 'wait3',
      tone_level: log.tone_level === undefined ? 1 : log.tone_level,
      action_params: log.ticket_id ? 'with_payment_link' : 'no_link',
      used_pattern_ids: adoptions.filter((a) => a.item_type === 'pattern').map((a) => a.item_id.split(':')[1]),
      outcome_code: log.result_code,
      days_to_pay: daysToPay,
      relation_damage_score: log.relation_damage_score || Math.min(5, Math.max(1, Number(log.tone_level || 1) + 1)),
      emitted_flag: 1,
      opted_in: 1,
      uploaded_at: new Date().toISOString()
    };
    const validation = core.validateProjectionPayload(candidate, ruleset);
    if (!validation.ok || core.findForbiddenFields(candidate, 'agg').length > 0) {
      await ensureDecisionLog(caseId, { projection_reject_code: validation.reject_code || 'FORBIDDEN_FIELDS' });
      return { skipped: validation.reject_code || 'FORBIDDEN_FIELDS' };
    }
    try {
      const res = await rt.api.post('/v1/projections', candidate, { 'Idempotency-Key': candidate.event_id });
      if (res.status === 204 || res.status === 200) {
        await ensureDecisionLog(caseId, { projected_at: candidate.uploaded_at, projection_reject_code: null });
        return { projected: true, event_id: candidate.event_id };
      }
      await ensureDecisionLog(caseId, { projection_reject_code: `HTTP_${res.status}` });
      return { skipped: `HTTP_${res.status}` };
    } catch (e) {
      const code = String(e && e.message || e).slice(0, 48);
      await ensureDecisionLog(caseId, { projection_reject_code: code });
      return { skipped: code };
    }
  }

  function getBrokenLinks() {
    const defs = ruleset.state_machine.broken_links;
    const out = [];
    for (const log of logs) {
      const snap = core.deriveState(log, ruleset);
      for (const code of snap.broken_links) {
        const def = defs.find((d) => d.id === code) || {};
        const rec = cases.find((c) => c.case_id === log.case_id);
        const map = rec ? fieldMap(rec.fields) : {};
        out.push({
          id: code,
          title: def.state || code,
          action: def.remedy || '',
          case_id: log.case_id,
          who: rec ? `${map.client ? map.client.value : ''} · ${map.amount ? map.amount.value : ''}` : '',
          emitted_at: log.emitted_at,
          promised_date_exact: log.promised_date_exact
        });
      }
    }
    return out;
  }

  async function createTicket(caseId) {
    const rec = cases.find((c) => c.case_id === caseId);
    if (!rec) throw new Error('CASE_NOT_FOUND');
    const map = fieldMap(rec.fields);
    // 仅传金额与交付描述，不传客户称呼；文案原文不出站
    const res = await rt.paymentTicket.createTicket(
      map.amount ? map.amount.value : '',
      map.delivery ? map.delivery.value : ''
    );
    await ensureDecisionLog(caseId, { ticket_id: res.ticket_id });
    return res;
  }

  async function fetchCommunity(tab) {
    const res = await rt.api.get(`/v1/community/items?tab=${encodeURIComponent(tab || 'rules')}`);
    if (res.status !== 200) throw new Error(`COMMUNITY_FAILED:${res.status}`);
    return res.data;
  }

  async function adoptCommunityItem(itemType, itemId, item) {
    const res = await rt.api.post('/v1/community/adoptions', { item_type: itemType, item_id: itemId });
    if (res.status !== 200) throw new Error(`ADOPTION_FAILED:${res.status}`);
    const id = `${itemType}:${itemId}`;
    const rec = {
      item_id: id, item_type: itemType, adopted_at: new Date().toISOString(),
      body: item ? (item.body || item.text || '') : '',
      trigger: item ? (item.trigger || item.blocker || '社区收藏') : '社区收藏'
    };
    if (!adoptions.some((a) => a.item_id === id)) {
      await rt.secureStore.put('local_user_adoption', id, rec);
      adoptions.unshift(rec);
      maybeAutoBackup();
    }
    return res.data;
  }

  async function setConsent(patch) {
    const payload = {
      opted_in: patch.opted_in === undefined ? consent.opted_in : (patch.opted_in ? 1 : 0),
      cloud_sync: patch.cloud_sync === undefined ? consent.cloud_sync : (patch.cloud_sync ? 1 : 0)
    };
    if (rt.identity.token()) {
      const res = await rt.api.patch('/v1/consent', payload);
      if (res.status !== 200) throw new Error(`CONSENT_FAILED:${res.status}`);
      consent = { opted_in: Number(res.data.opted_in) || 0, cloud_sync: Number(res.data.cloud_sync) || 0 };
    } else {
      consent = payload;
    }
    wx.setStorageSync(CONSENT_KEY, consent);
    return consent;
  }

  async function deleteAccount() {
    const key = localRecoveryKey();
    if (key) {
      try { await syncDeleteRecoveryBackup(key); } catch { /* 注销不得因备份清理失败而中断 */ }
    }
    if (rt.identity.token()) {
      const res = await rt.api.delete('/v1/account');
      if (res.status !== 204 && res.status !== 200) throw new Error(`ACCOUNT_DELETE_FAILED:${res.status}`);
    }
    rt.identity.clearToken();
    identityReady = false;
    return true;
  }

  async function purgeAll() {
    await rt.secureStore.purgeAll();
    wx.removeStorageSync(PRIVACY_KEY);
    wx.removeStorageSync(RULESET_ETAG_KEY);
    wx.removeStorageSync(RULESET_CACHE_KEY);
    wx.removeStorageSync(CONSENT_KEY);
    ruleset = core.DEFAULT_RULESET;
    consent = { opted_in: 0, cloud_sync: 0 };
    cases = [];
    logs = [];
    adoptions = [];
    localClient = { client_id: CLIENT_ID, relation_capital_tier: 'mid', client_type_coarse: '小微' };
    currentCaseId = null;
    lastDecisionId = null;
    syncKeyB64 = null;
    activeBaseline = null;
    wx.removeStorageSync(BASELINE_ETAG_KEY);
    wx.removeStorageSync(BASELINE_CACHE_KEY);
    setLocalRecoveryKey('');
    return true;
  }

  // ---------- P3-04 E2EE 跨设备同步：仅密文出站，服务端不可读 ----------
  function syncEnsureKey(recoveryKeyB64) {
    if (recoveryKeyB64) {
      syncKeyB64 = core.deriveKeyFromRecovery(recoveryKeyB64, rt.identity.token() || 'local');
      return syncKeyB64;
    }
    if (!syncKeyB64) {
      const localKey = rt.cipher.keyManager.ensureKey();
      syncKeyB64 = core.bytesToBase64(localKey);
    }
    return syncKeyB64;
  }

  async function syncEscrowRecoveryKey(recoveryKeyB64, serverPublicKeyB64) {
    if (!serverPublicKeyB64) throw new Error('SYNC_SERVER_PUBLIC_KEY_REQUIRED');
    const wrapped = core.wrapRecoveryKey(recoveryKeyB64, serverPublicKeyB64);
    const res = await rt.api.put('/v1/sync/recovery-key', wrapped);
    if (res.status !== 204) throw new Error(`RECOVERY_ESCROW_FAILED:${res.status}`);
    syncEnsureKey(recoveryKeyB64);
    return true;
  }

  async function syncGenerateRecoveryKey(serverPublicKeyB64) {
    const recoveryKey = core.generateRecoveryKey();
    await syncEscrowRecoveryKey(recoveryKey, serverPublicKeyB64);
    return recoveryKey;
  }

  // ---------- 换机/重装 E2EE 恢复：恢复密钥派生与 uid 解耦，仅密文出站 ----------
  function recordId(table, rec) {
    if (table === 'local_client') return rec.client_id;
    if (table === 'local_case') return rec.case_id;
    if (table === 'local_decision_log') return rec.decision_id;
    if (table === 'local_user_adoption') return rec.item_id;
    return '';
  }

  async function syncBackupToRecovery(recoveryKey) {
    const keyStr = parseRecoveryKey(recoveryKey);
    const recoveryId = core.recoveryIdFromKey(keyStr);
    const syncKey = core.deriveRecoverySyncKey(keyStr);
    const store = rt.secureStore;
    const uploadedIds = [];
    for (const table of RECOVERY_TABLES) {
      const records = await store.list(table);
      for (const rec of records) {
        const id = recordId(table, rec);
        if (!id) continue;
        const blobId = `${table}:${id}`;
        const envelope = core.encryptBlob(syncKey, blobId, JSON.stringify(rec));
        const res = await rt.api.put(`/v1/sync/recovery-blobs/${encodeURIComponent(blobId)}`,
          { ciphertext: envelope.ciphertext, nonce: envelope.nonce },
          { 'X-Recovery-Id': recoveryId });
        if (res.status !== 204) throw new Error(`RECOVERY_BACKUP_FAILED:${res.status}`);
        uploadedIds.push(blobId);
      }
    }
    const list = await rt.api.get(`/v1/sync/recovery-blobs?recovery_id=${encodeURIComponent(recoveryId)}`);
    if (list.status === 200 && list.data && Array.isArray(list.data.blobs)) {
      for (const b of list.data.blobs) {
        if (uploadedIds.indexOf(b.blob_id) === -1) {
          await rt.api.delete(`/v1/sync/recovery-blobs/${encodeURIComponent(b.blob_id)}`, { 'X-Recovery-Id': recoveryId });
        }
      }
    }
    return { recovery_id: recoveryId, backed_up: uploadedIds.length };
  }

  async function syncEnableRecoveryBackup(recoveryKey) {
    const keyStr = parseRecoveryKey(recoveryKey);
    setLocalRecoveryKey(keyStr);
    return syncBackupToRecovery(keyStr);
  }

  async function syncCreateRecoveryBackup() {
    const key = core.generateRecoveryKey();
    await syncEnableRecoveryBackup(key);
    return key;
  }

  async function syncRestoreFromRecovery(recoveryKey) {
    const keyStr = parseRecoveryKey(recoveryKey);
    const recoveryId = core.recoveryIdFromKey(keyStr);
    const syncKey = core.deriveRecoverySyncKey(keyStr);
    const res = await rt.api.get(`/v1/sync/recovery-blobs?recovery_id=${encodeURIComponent(recoveryId)}`);
    if (res.status !== 200) throw new Error(`RECOVERY_RESTORE_FAILED:${res.status}`);
    const blobs = (res.data && res.data.blobs) || [];
    const store = rt.secureStore;
    let restored = 0;
    for (const b of blobs) {
      const sep = String(b.blob_id || '').indexOf(':');
      if (sep < 0) continue;
      const table = b.blob_id.slice(0, sep);
      const id = b.blob_id.slice(sep + 1);
      if (RECOVERY_TABLES.indexOf(table) === -1) continue;
      const plain = core.decryptBlob(syncKey, b.blob_id, b);
      await store.put(table, id, JSON.parse(plain));
      restored++;
    }
    setLocalRecoveryKey(keyStr);
    await loadLocalState();
    return { restored, cases: cases.length, recovery_id: recoveryId };
  }

  async function syncDeleteRecoveryBackup(recoveryKey) {
    const keyStr = parseRecoveryKey(recoveryKey);
    const recoveryId = core.recoveryIdFromKey(keyStr);
    const list = await rt.api.get(`/v1/sync/recovery-blobs?recovery_id=${encodeURIComponent(recoveryId)}`);
    if (list.status === 200 && list.data && Array.isArray(list.data.blobs)) {
      for (const b of list.data.blobs) {
        await rt.api.delete(`/v1/sync/recovery-blobs/${encodeURIComponent(b.blob_id)}`, { 'X-Recovery-Id': recoveryId });
      }
    }
    if (localRecoveryKey() === keyStr) setLocalRecoveryKey('');
    return true;
  }

  function maybeAutoBackup() {
    if (consent.cloud_sync !== 1) return;
    const key = localRecoveryKey();
    if (!key) return;
    void syncBackupToRecovery(key).catch(() => {});
  }

  async function syncUploadBlob(blobId, payloadJson, recoveryKeyB64) {
    const envelope = core.encryptBlob(syncEnsureKey(recoveryKeyB64), blobId, payloadJson);
    const res = await rt.api.put(`/v1/sync/blobs/${encodeURIComponent(blobId)}`, {
      ciphertext: envelope.ciphertext, nonce: envelope.nonce
    });
    if (res.status !== 204) throw new Error(`SYNC_UPLOAD_FAILED:${res.status}`);
    return envelope.updated_at;
  }

  async function syncDownloadBlobs(recoveryKeyB64) {
    const key = syncEnsureKey(recoveryKeyB64);
    const res = await rt.api.get('/v1/sync/blobs');
    if (res.status !== 200) throw new Error(`SYNC_DOWNLOAD_FAILED:${res.status}`);
    return (res.data.blobs || []).map((b) => ({
      blob_id: b.blob_id,
      updated_at: b.updated_at,
      payload: JSON.parse(core.decryptBlob(key, b.blob_id, b))
    }));
  }

  async function syncDeleteBlob(blobId) {
    const res = await rt.api.delete(`/v1/sync/blobs/${encodeURIComponent(blobId)}`);
    if (res.status !== 204) throw new Error(`SYNC_DELETE_FAILED:${res.status}`);
    return true;
  }

  async function syncPairingCode() {
    const res = await rt.api.post('/v1/sync/pairing-code', {});
    if (res.status !== 200) throw new Error(`PAIRING_CODE_FAILED:${res.status}`);
    return res.data;
  }

  async function syncListDevices() {
    const res = await rt.api.get('/v1/sync/devices');
    if (res.status !== 200) throw new Error(`SYNC_DEVICES_FAILED:${res.status}`);
    return res.data.devices || [];
  }

  async function syncPairDevice(deviceId, publicKey, pairingCode) {
    const res = await rt.api.post('/v1/sync/devices', { device_id: deviceId, public_key: publicKey, pairing_code: pairingCode });
    if (res.status !== 201) throw new Error(`SYNC_PAIR_FAILED:${res.status}`);
    return res.data;
  }

  async function syncUnpairDevice(deviceId) {
    const res = await rt.api.delete(`/v1/sync/devices/${encodeURIComponent(deviceId)}`);
    if (res.status !== 204) throw new Error(`SYNC_UNPAIR_FAILED:${res.status}`);
    return true;
  }

  async function syncGetRetention() {
    const res = await rt.api.get('/v1/sync/retention');
    if (res.status !== 200) throw new Error(`SYNC_RETENTION_FAILED:${res.status}`);
    return res.data.retention_days;
  }

  async function syncSetRetention(days) {
    const res = await rt.api.put('/v1/sync/retention', { retention_days: days });
    if (res.status !== 200) throw new Error(`SYNC_RETENTION_FAILED:${res.status}`);
    return res.data.retention_days;
  }

  function outboundCheck(payload) {
    return findForbiddenOutbound(payload);
  }

  function findForbiddenOutbound(payload) {
    return core.findForbiddenFields(payload, 'agg');
  }

  return {
    runtime: rt,
    core,
    bootstrap, syncRuleset, loadLocalState,
    privacyAccepted, acceptPrivacy, getCapabilities, getRulesetVersion, getClientProfile, setClientProfile,
    currentCase, listCases, setCurrentCase, getLogs, getLastDecision,
    newCase, parseImage, parseText, parseQuick, confirmSummary, deriveBuckets,
    getDecision, getState, emit, recordPromise, recordResult, maybeProject, applyStateEvent, getBrokenLinks,
    createTicket, fetchCommunity, adoptCommunityItem, setConsent, deleteAccount, purgeAll,
    syncBaseline, getBaselineInfo: () => activeBaseline ? {
      release_batch: activeBaseline.release_batch, provisional: false, sample_note: activeBaseline.sample_note
    } : { release_batch: ruleset.cold_start_priors.baseline_ref, provisional: true, sample_note: ruleset.cold_start_priors.sample_note },
    syncEnsureKey, syncGenerateRecoveryKey, syncEscrowRecoveryKey, syncUploadBlob, syncDownloadBlobs,
    syncDeleteBlob, syncPairingCode, syncListDevices, syncPairDevice, syncUnpairDevice,
    syncGetRetention, syncSetRetention,
    syncBackupToRecovery, syncEnableRecoveryBackup, syncCreateRecoveryBackup,
    syncRestoreFromRecovery, syncDeleteRecoveryBackup,
    hasLocalRecoveryKey: () => Boolean(localRecoveryKey()),
    getLocalRecoveryKey: () => localRecoveryKey(),
    outboundCheck, isIdentityReady: () => identityReady, getConsent: () => Object.assign({}, consent),
    setLastDecisionId: (id) => { lastDecisionId = id; }
  };
}

module.exports = { createPaybuddyService, parseDueDate, computeOverdueDays, isExactDate, isoDate };
