// 独立内网管理后台静态 SPA（G2 启用）：仅调用 /admin/v1/*，与 C 端身份体系隔离。
const TABS = [
  ['review', '复核队列'], ['baseline', '基线批次'], ['config', '开关与规则包'],
  ['operations', '运营看板'], ['staff', '员工与权限'], ['system', '系统运维'], ['audit', '审计与盐轮换']
];

const state = { token: '', sso: 'ops-reviewer-01', mfa: '123456', tab: 'review', data: {}, error: '' };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function api(path, init = {}) {
  const res = await fetch(`/admin/v1${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}),
      ...(init.method && init.method !== 'GET' ? { 'Idempotency-Key': `adm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` } : {}),
      ...(init.headers ?? {})
    }
  });
  if (res.status === 204) return {};
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${body.code ?? res.status}: ${body.message ?? 'request failed'}`);
  return body;
}

async function load() {
  state.error = '';
  try {
    const t = state.tab;
    if (t === 'review') state.data = await api('/moderation/queue?item_type=rules');
    else if (t === 'baseline') state.data = await api('/baseline/batches');
    else if (t === 'config') state.data = await api('/flags');
    else if (t === 'operations') state.data = { metrics: await api('/operations/metrics'), reports: await api('/operations/reports') };
    else if (t === 'staff') state.data = { staff: await api('/staff'), roles: await api('/roles') };
    else if (t === 'system') state.data = { health: await api('/system/health'), outbox: await api('/system/outbox'), backups: await api('/system/backups') };
    else if (t === 'audit') state.data = { audit: await api('/audit'), salts: await api('/salts') };
  } catch (e) { state.error = e.message; }
  render();
}

function renderContent() {
  const d = state.data;
  if (state.tab === 'review') {
    const items = d.items ?? [];
    return `<div class="card"><h2>机检 pass · 待双人复核（24h SLA）</h2>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      ${items.length === 0 ? '<p class="muted">当前无待复核条目</p>' : `<table><tr><th>条目</th><th>内容（匿名）</th><th>已复核</th><th>操作</th></tr>
      ${items.map((x) => `<tr><td>${esc(x.rule_id ?? x.pattern_id)}</td><td>${esc(x.body ?? x.body_template)}</td>
        <td>${(x.reviewers ?? []).map(esc).join(', ') || '0'}</td>
        <td class="row"><button class="act primary" data-act="approve" data-id="${esc(x.rule_id ?? x.pattern_id)}">通过</button>
        <button class="act" data-act="reject" data-id="${esc(x.rule_id ?? x.pattern_id)}">驳回</button></td></tr>`).join('')}</table>`}
    </div>`;
  }
  if (state.tab === 'baseline') {
    return `<div class="card"><h2>固定批次与闸门自检（禁止下钻与自定义筛选）</h2>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <pre>${esc(JSON.stringify(d, null, 2))}</pre></div>`;
  }
  if (state.tab === 'config') {
    return `<div class="card"><h2>阶段开关与规则包版本</h2>
      ${state.error ? `<div class="error">${esc(state.error)}</div>` : ''}
      <pre>${esc(JSON.stringify(d, null, 2))}</pre>
      <p class="note">变更需填写原因并写 admin_audit；规则包回滚按 ETag 灰度下发。</p></div>`;
  }
  if (state.tab === 'operations') {
    return `<div class="card"><h2>聚合运营指标（无用户明细）</h2><pre>${esc(JSON.stringify(d.metrics ?? {}, null, 2))}</pre>
      <h2>举报处置</h2><pre>${esc(JSON.stringify(d.reports ?? {}, null, 2))}</pre></div>`;
  }
  if (state.tab === 'staff') {
    return `<div class="card"><h2>内部员工（非 C 端用户）</h2><pre>${esc(JSON.stringify(d.staff ?? {}, null, 2))}</pre>
      <h2>RBAC 矩阵</h2><pre>${esc(JSON.stringify(d.roles ?? {}, null, 2))}</pre></div>`;
  }
  if (state.tab === 'system') {
    return `<div class="card"><h2>运行态健康</h2><pre>${esc(JSON.stringify(d, null, 2))}</pre></div>`;
  }
  return `<div class="card"><h2>审计记录（不含个案原文与身份标识）</h2><pre>${esc(JSON.stringify(d.audit ?? {}, null, 2))}</pre>
    <h2>月度盐元数据（仅 KMS 引用，禁返回盐值）</h2><pre>${esc(JSON.stringify(d.salts ?? {}, null, 2))}</pre></div>`;
}

function render() {
  const root = document.getElementById('app');
  root.innerHTML = `<main>
    <header><div><h1>妥搭内部管理后台</h1><div class="muted">内网域 · OIDC/MFA · 与 C 端身份隔离</div></div>
      <div class="row"><input id="sso" value="${esc(state.sso)}" placeholder="sso_code" />
      <input id="mfa" value="${esc(state.mfa)}" placeholder="mfa_code" />
      <button class="act primary" data-act="login">登录</button></div></header>
    <nav>${TABS.map(([k, label]) => `<button class="${state.tab === k ? 'active' : ''}" data-act="tab" data-tab="${k}">${label}</button>`).join('')}</nav>
    ${renderContent()}
  </main>`;
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  try {
    if (act === 'login') {
      state.sso = document.getElementById('sso').value;
      state.mfa = document.getElementById('mfa').value;
      const res = await api('/auth/login', { method: 'POST', body: JSON.stringify({ sso_code: state.sso, mfa_code: state.mfa }) });
      state.token = res.admin_token;
      await load();
    } else if (act === 'tab') {
      state.tab = el.dataset.tab;
      await load();
    } else if (act === 'approve' || act === 'reject') {
      const reason = act === 'reject' ? prompt('驳回原因（必填）') : '';
      if (act === 'reject' && !reason) return;
      await api('/moderation/decisions', {
        method: 'POST',
        body: JSON.stringify({ item_type: 'rule', item_id: el.dataset.id, decision: act === 'approve' ? 'approved' : 'rejected', reason })
      });
      await load();
    }
  } catch (err) {
    state.error = err.message;
    render();
  }
});

render();
