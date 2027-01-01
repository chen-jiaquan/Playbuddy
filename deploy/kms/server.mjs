// 开发/测试参考 KMS 月度盐服务（Node 内置 http，零外部依赖）。
// 仅用于本地联调和契约验证；生产须以企业 KMS/Vault 替换，实现相同 4 端点协议。
// 红线：盐值只内存驻留，不写库、不写日志；destroy_after = 对应月份结束 + 30 天。
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';

const PORT = Number(process.env.PORT ?? 9200);
const TOKEN = process.env.KMS_TOKEN ?? 'dev-only-kms-token';
const LAG_DAYS = Number(process.env.SALT_LAG_DAYS ?? 30);
const salts = new Map(); // month -> { salt, meta }
const audit = [];

function destroyAfter(month) {
  const [y, m] = month.split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return null;
  return new Date(Date.UTC(y, m, 0) + LAG_DAYS * 86400000).toISOString().slice(0, 10);
}

function authorized(req) {
  const expected = Buffer.from(`Bearer ${TOKEN}`);
  const got = Buffer.from(String(req.headers.authorization ?? ''));
  return got.length === expected.length && timingSafeEqual(got, expected);
}

function send(res, status, body) {
  const data = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(data);
}

function auditLog(action, month, at) {
  audit.push({ action, contribution_month: month, at }); // 不含盐值
  console.log(JSON.stringify({ event: 'kms.audit', action, contribution_month: month, at }));
}

function parseBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

const server = createServer(async (req, res) => {
  if (!authorized(req)) return send(res, 401, { code: 'UNAUTHORIZED' });
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const path = url.pathname;

  if (path === '/v1/salts' && req.method === 'GET') {
    return send(res, 200, { rows: [...salts.values()].map((s) => ({ ...s.meta })) });
  }

  if (path === '/v1/salts/destroy-expired' && req.method === 'POST') {
    const body = await parseBody(req);
    const now = String(body.now ?? new Date().toISOString()).slice(0, 10);
    const destroyed = [];
    for (const [month, entry] of salts.entries()) {
      if (!entry.meta.destroyed_at && entry.meta.destroy_after <= now) {
        entry.salt = ''; // 内存清除
        entry.meta.destroyed_at = new Date().toISOString();
        auditLog('salt.destroy', month, entry.meta.destroyed_at);
        destroyed.push({ ...entry.meta });
      }
    }
    return send(res, 200, { destroyed });
  }

  const createMatch = path.match(/^\/v1\/salts\/(\d{4}-\d{2})$/);
  if (createMatch && req.method === 'POST') {
    const month = createMatch[1];
    const existing = salts.get(month);
    if (existing) return send(res, 200, { ...existing.meta });
    const meta = {
      contribution_month: month,
      created_at: new Date().toISOString(),
      destroy_after: destroyAfter(month),
      destroyed_at: null,
      kms_key_ref: `dev-kms://paybuddy/monthly-salt/${month}`
    };
    salts.set(month, { salt: randomBytes(32).toString('hex'), meta });
    auditLog('salt.create', month, meta.created_at);
    return send(res, 201, { ...meta });
  }

  const retrieveMatch = path.match(/^\/v1\/salts\/(\d{4}-\d{2})\/retrieve$/);
  if (retrieveMatch && req.method === 'GET') {
    const month = retrieveMatch[1];
    const entry = salts.get(month);
    if (!entry || entry.meta.destroyed_at || !entry.salt) return send(res, 404, { code: 'SALT_UNAVAILABLE' });
    auditLog('salt.retrieve', month, new Date().toISOString());
    return send(res, 200, { salt: entry.salt, kms_key_ref: entry.meta.kms_key_ref });
  }

  return send(res, 404, { code: 'NOT_FOUND' });
});

server.listen(PORT, () => console.log(JSON.stringify({ event: 'kms.ready', port: PORT })));

export { server, destroyAfter, salts, audit };
