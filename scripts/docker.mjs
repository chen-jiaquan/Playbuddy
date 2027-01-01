#!/usr/bin/env node
// Tuoda 一键 Docker 启动与调试入口（跨平台，零外部依赖）。
// 用法：npm run docker:up | docker:debug | docker:down | docker:logs | docker:status | docker:migrate | docker:reset
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const deployDir = resolve(root, 'deploy');
const envFile = resolve(deployDir, '.env');
const exampleFile = resolve(deployDir, '.env.example');
const debugMarker = resolve(deployDir, '.tuoda-debug');
const command = process.argv[2] ?? 'up';
const extraArgs = process.argv.slice(3);

function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

function ensureEnv() {
  if (existsSync(envFile)) return parseEnv(readFileSync(envFile, 'utf8'));
  const template = readFileSync(exampleFile, 'utf8');
  const env = parseEnv(template);
  env.POSTGRES_PASSWORD = randomBytes(24).toString('hex');
  env.JWT_SECRET = randomBytes(32).toString('hex');
  env.KMS_TOKEN = 'dev-only-kms-token';
  const rendered = template
    .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${env.POSTGRES_PASSWORD}`)
    .replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${env.JWT_SECRET}`)
    .replace(/^KMS_TOKEN=.*$/m, `KMS_TOKEN=${env.KMS_TOKEN}`);
  writeFileSync(envFile, rendered, 'utf8');
  console.log('ENV_INIT_OK: deploy/.env 已从 .env.example 生成（本地随机密钥，禁止提交）');
  return env;
}

function compose(args, { allowFailure = false } = {}) {
  const result = spawnSync('docker', ['compose', ...args], {
    cwd: deployDir, stdio: ['inherit', 'inherit', 'pipe'], shell: false
  });
  const stderr = result.stderr ? result.stderr.toString('utf8').trim() : '';
  if (stderr) process.stderr.write(stderr + '\n');
  if (result.error) {
    console.error('DOCKER_UNAVAILABLE:', result.error.message);
    console.error('请先启动 Docker Desktop，或使用无 Docker 调试入口：npm run dev:api');
    process.exit(1);
  }
  if (result.status !== 0 && !allowFailure) {
    if (/failed to connect to the docker API|Cannot connect to the Docker daemon|dockerDesktopLinuxEngine/i.test(stderr)) {
      console.error('DOCKER_DAEMON_OFF: 请启动 Docker Desktop 后重试；当前可先用 npm run dev:api 调试');
    }
    process.exit(result.status ?? 1);
  }
  return result.status === 0;
}

function composeArgs({ debug = false } = {}) {
  const base = ['-f', 'docker-compose.yml'];
  if (debug) base.push('-f', 'docker-compose.debug.yml');
  return base;
}

function isDebugMode() {
  return existsSync(debugMarker) && readFileSync(debugMarker, 'utf8').trim() === 'debug';
}

async function waitForHealth(port, attempts = 45) {
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < attempts; i++) {
    try {
      const h = await fetch(`${base}/healthz`);
      const r = await fetch(`${base}/readyz`);
      if (h.ok && r.ok) {
        console.log(`HEALTH_OK: ${base}/healthz, ${base}/readyz`);
        return true;
      }
    } catch { /* 容器尚未就绪 */ }
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.error('HEALTH_TIMEOUT: 请执行 npm run docker:logs 查看容器日志');
  return false;
}

function printGuide(env, debug) {
  const port = debug ? (env.DEBUG_HTTP_PORT || '18081') : (env.HTTP_PORT || '80');
  console.log('\n=== Tuoda 运行/调试入口 ===');
  console.log(`入口地址      : http://127.0.0.1:${port}`);
  console.log(`健康检查      : /healthz  /readyz  /metrics`);
  console.log(`API 契约      : spec/openapi.yaml`);
  console.log(`日志跟踪      : npm run docker:logs -- api`);
  console.log(`状态查看      : npm run docker:status`);
  console.log(`停止服务      : npm run docker:down`);
  if (debug) {
    console.log(`管理后台登录  : POST /admin/v1/auth/login  { sso_code, mfa_code }（开发态按角色名映射）`);
    console.log(`Node Inspector: 127.0.0.1:${env.DEBUG_INSPECT_PORT || '19229'}`);
    console.log(`PostgreSQL    : 127.0.0.1:${env.DEBUG_PG_PORT || '15433'}`);
    console.log(`Redis         : 127.0.0.1:${env.DEBUG_REDIS_PORT || '16380'}`);
    console.log(`截图 OCR 调试 : 默认轻量 ocr-stub；真实识别设 DEBUG_OCR_URL=http://ocr:8080 并追加 --profile ocr`);
  }
}

async function main() {
  const env = ensureEnv();
  const debug = command === 'debug' || (command !== 'up' && isDebugMode());
  const args = composeArgs({ debug });

  switch (command) {
    case 'up':
    case 'debug': {
      writeFileSync(debugMarker, debug ? 'debug' : 'base', 'utf8');
      compose([...args, 'up', '-d', '--build', ...extraArgs]);
      compose([...args, '--profile', 'migrate', 'run', '--rm', '--build', 'migrate']);
      const ok = await waitForHealth(debug ? (env.DEBUG_HTTP_PORT || '18081') : (env.HTTP_PORT || '80'));
      printGuide(env, debug);
      if (!ok) process.exit(1);
      break;
    }
    case 'down': {
      compose([...composeArgs({ debug: isDebugMode() }), 'down', ...extraArgs]);
      if (existsSync(debugMarker)) unlinkSync(debugMarker);
      console.log('DOWN_OK');
      break;
    }
    case 'logs': {
      compose([...args, 'logs', '-f', '--tail=200', ...extraArgs]);
      break;
    }
    case 'status': {
      compose([...args, 'ps', ...extraArgs]);
      break;
    }
    case 'migrate': {
      compose([...args, '--profile', 'migrate', 'run', '--rm', '--build', 'migrate', ...extraArgs]);
      break;
    }
    case 'reset': {
      if (!extraArgs.includes('--yes')) {
        console.error('RESET 将删除 PostgreSQL/Redis/OCR 数据卷，请追加 --yes 确认：npm run docker:reset -- --yes');
        process.exit(1);
      }
      compose([...args, 'down', '-v']);
      compose([...args, 'up', '-d', '--build', ...extraArgs]);
      compose([...args, '--profile', 'migrate', 'run', '--rm', '--build', 'migrate']);
      const ok = await waitForHealth(debug ? (env.DEBUG_HTTP_PORT || '18081') : (env.HTTP_PORT || '80'));
      if (!ok) process.exit(1);
      console.log('RESET_OK');
      break;
    }
    default:
      console.error('用法: npm run docker:{up|debug|down|logs|status|migrate|reset}');
      process.exit(1);
  }
}

await main();
