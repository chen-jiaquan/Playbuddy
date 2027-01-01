import { createContext } from './app.js';
import { loadConfig } from './config.js';
import { runWorkerCycle } from './jobs.js';
import { logInfo, logWarn } from './logger.js';

const config = loadConfig();
const ctx = createContext(config);
const mode = (process.env.WORKER_MODE ?? 'baseline,rotation,cleanup').split(',').filter(Boolean);
const lockKey = 'paybuddy:worker:leader';
const interval = Number(process.env.WORKER_INTERVAL_MS ?? 300000);
const renewMs = Math.max(1000, Math.floor(config.workerLockTtl * 1000 / 3));

let running = false;
let leader = false;

async function runOnce(): Promise<void> {
  const result = await runWorkerCycle(ctx, { mode, lockKey, lockTtl: config.workerLockTtl });
  leader = result.acquired;
  if (!result.acquired) return;
  logInfo('worker.cycle', {
    destroyed_salts: result.destroyedSalts,
    baseline_published: result.baselinePublished,
    outbox_requeued: result.outboxRequeued,
    cache_pruned: result.cachePruned
  });
}

const renewal = setInterval(() => {
  if (!leader) return;
  ctx.redis.renewLock(lockKey, config.workerLockTtl)
    .then((ok) => { if (!ok) leader = false; })
    .catch((err) => logWarn('worker.lock_renew_failed', { message: String(err) }));
}, renewMs);

const timer = setInterval(() => {
  if (running) return;
  running = true;
  runOnce().catch((err) => logWarn('worker.error', { message: String(err) })).finally(() => { running = false; });
}, interval);

async function shutdown(): Promise<void> {
  clearInterval(renewal);
  clearInterval(timer);
  if (leader) await ctx.redis.releaseLock(lockKey).catch(() => undefined);
  await ctx.redis.quit().catch(() => undefined);
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());

// 启动时等待 Redis / PostgreSQL 就绪，避免容器编排并发启动导致进程崩溃
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    await runOnce();
    break;
  } catch (err) {
    logWarn('worker.startup_retry', { attempt: attempt + 1, message: String(err) });
    await new Promise((r) => setTimeout(r, 2000));
  }
}
