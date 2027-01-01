import { computeBaselineBatch, DEFAULT_RULESET } from '@paybuddy/core';
import type { AppContext } from './context.js';
import { logInfo, logWarn } from './logger.js';

export interface WorkerCycleOptions {
  mode?: string[];
  now?: Date;
  lockKey?: string;
  lockTtl?: number;
  baselineMonth?: string;
}

export interface WorkerCycleResult {
  acquired: boolean;
  destroyedSalts: number;
  baselinePublished: boolean;
  batch?: string;
  failedGates: string[];
  outboxRequeued: number;
  cachePruned: number;
  syncBlobsPruned: number;
}

/** 可测试的 Worker 单轮批任务：leader 锁、月度盐销毁、匿名基线闸门、发件箱重试与缓存清理 */
export async function runWorkerCycle(ctx: AppContext, options: WorkerCycleOptions = {}): Promise<WorkerCycleResult> {
  const mode = options.mode ?? ['baseline', 'rotation', 'cleanup'];
  const now = options.now ?? new Date();
  const lockKey = options.lockKey ?? 'paybuddy:worker:leader';
  const lockTtl = options.lockTtl ?? ctx.config.workerLockTtl;
  const result: WorkerCycleResult = {
    acquired: false, destroyedSalts: 0, baselinePublished: false,
    failedGates: [], outboxRequeued: 0, cachePruned: 0, syncBlobsPruned: 0
  };

  if (!await ctx.redis.acquireLock(lockKey, lockTtl)) {
    logInfo('worker.idle', { reason: 'lock held by another replica' });
    return result;
  }
  result.acquired = true;
  try {
    if (mode.includes('rotation')) {
      const destroyed = await ctx.salt.destroyExpired(now);
      for (const m of destroyed) {
        await ctx.store.markSaltDestroyed(m.contribution_month, m.destroyed_at ?? now.toISOString());
      }
      result.destroyedSalts = destroyed.length;
      logInfo('worker.salt_rotation', { destroyed: destroyed.length });
    }
    if (mode.includes('baseline')) {
      const month = options.baselineMonth
        ?? new Date(now.getTime() - 32 * 86400000).toISOString().slice(0, 7);
      const batch = `baseline-${month}`;
      result.batch = batch;
      const events = await ctx.store.getAggEventsForBaseline();
      const computed = computeBaselineBatch(events, batch, now.toISOString(), DEFAULT_RULESET);
      if (computed.publishable) {
        await ctx.store.publishBatch(batch, computed.released_at, computed.snapshots, computed.gate_report);
        await invalidateBaselineCache(ctx);
        result.baselinePublished = true;
        logInfo('worker.baseline_published', { batch, snapshots: computed.snapshots.length, suppressed: computed.suppressed.length });
      } else {
        result.failedGates = computed.gate_report.filter((g) => !g.pass).map((g) => g.gate);
        logInfo('worker.baseline_skipped', { batch, gates: result.failedGates });
      }
    }
    if (mode.includes('cleanup')) {
      result.cachePruned = ctx.parseCache.prune();
      const outbox = await ctx.store.getOutbox();
      const stale = outbox.pending > 0 && outbox.oldest_created_at
        && (now.getTime() - Date.parse(outbox.oldest_created_at)) >= 60000;
      if (stale) {
        const retried = await ctx.store.retryOutbox('worker');
        result.outboxRequeued = retried.requeued;
        logInfo('worker.outbox_retry', { requeued: retried.requeued });
      }
      result.syncBlobsPruned = await ctx.store.pruneExpiredSyncBlobs(null, now.toISOString());
      logInfo('worker.cleanup', { parse_cache_entries: ctx.parseCache.size, pruned: result.cachePruned, sync_blobs_pruned: result.syncBlobsPruned });
    }
    return result;
  } catch (err) {
    logWarn('worker.cycle_error', { message: String(err) });
    throw err;
  } finally {
    await ctx.redis.releaseLock(lockKey).catch(() => undefined);
  }
}

export async function invalidateBaselineCache(ctx: AppContext): Promise<void> {
  await Promise.all([
    ctx.redis.deleteCache('baseline:'),
    ctx.redis.deleteCache('baseline::'),
    ctx.redis.deleteCache('ruleset')
  ]);
}
