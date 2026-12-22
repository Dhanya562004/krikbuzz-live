import { monitorEventLoopDelay, performance } from 'perf_hooks';

interface PendingBallMark {
  seq: number;
  committedAtMs: number;
}

const elHistogram = monitorEventLoopDelay({ resolution: 20 });
let metricsStarted = false;
let pendingBall: PendingBallMark | null = null;
let fanoutSamplesMs: number[] = [];
let ballsInWindow = 0;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export function markBallCommitted(seq: number): void {
  pendingBall = { seq, committedAtMs: performance.now() };
}

export function recordBallFanoutFinished(seq: number): void {
  if (!pendingBall || pendingBall.seq !== seq) return;
  const elapsedMs = performance.now() - pendingBall.committedAtMs;
  pendingBall = null;
  fanoutSamplesMs.push(elapsedMs);
  ballsInWindow += 1;
}

export function formatMetricsLine(clientCount: number): string {
  const elP95Ms = elHistogram.percentile(95) / 1e6;
  const sorted = [...fanoutSamplesMs].sort((a, b) => a - b);
  const p50 = percentile(sorted, 50);
  const p95 = percentile(sorted, 95);
  const max = sorted.length > 0 ? sorted[sorted.length - 1] : 0;

  return `[metrics] elDelay_p95=${elP95Ms.toFixed(1)}ms ballFanout_p50=${p50.toFixed(1)}ms ballFanout_p95=${p95.toFixed(1)}ms ballFanout_max=${max.toFixed(1)}ms balls=${ballsInWindow} clients=${clientCount}`;
}

export function startMetricsReporter(
  getClientCount: () => number,
  intervalMs: number = 60_000
): () => void {
  if (!metricsStarted) {
    elHistogram.enable();
    metricsStarted = true;
  }

  const timer = setInterval(() => {
    console.log(formatMetricsLine(getClientCount()));
    elHistogram.reset();
    fanoutSamplesMs = [];
    ballsInWindow = 0;
  }, intervalMs);
  timer.unref?.();

  return () => {
    clearInterval(timer);
    if (metricsStarted) {
      elHistogram.disable();
      metricsStarted = false;
    }
  };
}
