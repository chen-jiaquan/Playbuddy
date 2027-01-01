// 本地容量基线压测：在内存驱动下测量 API 与解析 P95（不含网络与 OCR 推理开销）。
// 生产 1W DAU 压测仍须在分离部署环境复测，见 docs/开发任务清单.md P2-09。
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.TUODA_QUIET_LOGS = '1';
const { createApp } = await import('../services/api/dist/app.js');
const { loadConfig } = await import('../services/api/dist/config.js');

const config = loadConfig({
  NODE_ENV: 'test', STORE_DRIVER: 'memory',
  JWT_SECRET: 'bench-secret-at-least-32-bytes-long-0123456789',
  RATE_LIMIT_PER_MIN: '100000', PARSE_RATE_LIMIT_PER_MIN: '100000'
});
const app = createApp(config, { logger: false });
await app.ready();

const auth = await app.inject({ method: 'POST', url: '/v1/auth/silent', payload: { platform: 'wechat', credential: 'bench-code-12345678' } });
const token = auth.json().access_token;
const header = { authorization: `Bearer ${token}` };

async function measure(label, requests, warmup = 20) {
  for (let i = 0; i < warmup; i++) await requests(i);
  const samples = [];
  const started = performance.now();
  await Promise.all(Array.from({ length: 400 }, async (_, i) => {
    const t0 = performance.now();
    const res = await requests(i);
    if (res.statusCode >= 400) throw new Error(`${label} HTTP ${res.statusCode}`);
    samples.push(performance.now() - t0);
  }));
  const elapsed = performance.now() - started;
  samples.sort((a, b) => a - b);
  const q = (p) => Number(samples[Math.min(samples.length - 1, Math.floor(samples.length * p))].toFixed(2));
  return { label, requests: samples.length, p50_ms: q(0.5), p95_ms: q(0.95), p99_ms: q(0.99), rps: Number((samples.length / (elapsed / 1000)).toFixed(1)) };
}

const results = [
  await measure('GET /v1/capabilities', () => app.inject({ method: 'GET', url: '/v1/capabilities', headers: header })),
  await measure('GET /v1/ruleset (ETag)', () => app.inject({ method: 'GET', url: '/v1/ruleset' })),
  await measure('POST /v1/parse/text', (i) => app.inject({
    method: 'POST', url: '/v1/parse/text', headers: header,
    payload: { text: `林老师好，品牌视觉方案终稿 9月12日到期，金额 ¥8,600，订单 ${i}` }
  }))
];

await app.close();
const report = {
  generated_at: new Date().toISOString(),
  environment: 'in-process Fastify + MemoryStore/MemoryRedisRuntime（本地开发机，非生产网络）',
  target: { api_p95_ms: 200, parse_p95_ms: 2000, client_decision_ms: 100 },
  results,
  verdict: results.every((r) => r.p95_ms < (r.label.includes('parse') ? 2000 : 200)) ? 'PASS' : 'FAIL'
};
const reportDir = resolve(process.cwd(), 'reports');
const reportFile = resolve(reportDir, 'performance-baseline.json');
mkdirSync(reportDir, { recursive: true });
writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
if (report.verdict !== 'PASS') process.exit(1);
