import { Pool } from 'pg';

export const DEFAULT_KEEP_CYCLES = 10;
export const DEFAULT_RETENTION_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Deletes balls from cycles older than the most recent `keepCycles` cycles.
 * NEVER deletes the current cycle, and never touches predictions, over_results, or seq history
 * (keeping the current cycle guarantees MAX(seq) continues increasing without reset).
 */
export async function pruneOldCycleBalls(
  pool: Pool,
  matchId: string,
  keepCycles: number = DEFAULT_KEEP_CYCLES
): Promise<number> {
  const safeKeep = Math.max(1, Math.floor(keepCycles));
  const matchRes = await pool.query(
    'SELECT current_cycle FROM matches WHERE id = $1',
    [matchId]
  );
  if (matchRes.rowCount === 0) return 0;

  const currentCycle = Number(matchRes.rows[0].current_cycle);
  const minKeptCycle = currentCycle - (safeKeep - 1);
  if (minKeptCycle <= 1) return 0;

  // Double guard: `cycle < $2 AND cycle < $3` guarantees current_cycle can never be deleted.
  const delRes = await pool.query(
    `DELETE FROM balls
     WHERE match_id = $1
       AND cycle < $2
       AND cycle < $3`,
    [matchId, minKeptCycle, currentCycle]
  );
  return delRes.rowCount ?? 0;
}

/**
 * Starts a periodic retention job (default: every 10 minutes, keep latest 10 cycles).
 * Returns a stop function for graceful shutdown.
 */
export function startBallRetentionJob(
  pool: Pool,
  matchId: string = 'demo',
  intervalMs: number = DEFAULT_RETENTION_INTERVAL_MS,
  keepCycles: number = DEFAULT_KEEP_CYCLES
): () => void {
  let running = false;

  const runOnce = async () => {
    if (running) return;
    running = true;
    try {
      const deleted = await pruneOldCycleBalls(pool, matchId, keepCycles);
      if (deleted > 0) {
        console.log(
          `[retention] pruned ${deleted} old balls for "${matchId}" (keeping last ${keepCycles} cycles)`
        );
      }
    } catch (err) {
      console.error(
        '[retention] prune failed (will retry next interval):',
        err instanceof Error ? err.message : err
      );
    } finally {
      running = false;
    }
  };

  // Run once shortly after boot, then on the recurring interval.
  void runOnce();
  const timer = setInterval(() => {
    void runOnce();
  }, intervalMs);
  timer.unref?.();

  return () => clearInterval(timer);
}
