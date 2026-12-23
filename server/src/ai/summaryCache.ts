import { Pool } from 'pg';
import { MatchSimulator } from '../matches/simulator';
import { getBallsForCycle, getMatchById } from '../matches/store';
import { Broadcaster } from '../realtime/broadcaster';
import { CircuitBreaker, LlmClient } from './llmClient';
import { buildInningsSummary, InningsSummaryResult } from './summary';

/**
 * Caches finalized innings summaries so each completed innings triggers
 * at most ONE LLM call even when many fans fetch or refresh at once.
 */
export class InningsSummaryManager {
  private readonly cache = new Map<string, InningsSummaryResult>();
  private readonly inFlight = new Map<string, Promise<InningsSummaryResult>>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = 20) {
    this.maxEntries = maxEntries;
  }

  private key(matchId: string, cycle: number, innings: 1 | 2): string {
    return `${matchId}:${cycle}:${innings}`;
  }

  getCached(matchId: string, cycle: number, innings: 1 | 2): InningsSummaryResult | null {
    return this.cache.get(this.key(matchId, cycle, innings)) ?? null;
  }

  async getOrBuild(
    matchId: string,
    cycle: number,
    innings: 1 | 2,
    isFinalized: boolean,
    buildFn: () => Promise<InningsSummaryResult>
  ): Promise<InningsSummaryResult> {
    if (!isFinalized) {
      return buildFn();
    }

    const k = this.key(matchId, cycle, innings);
    const cached = this.cache.get(k);
    if (cached) return cached;

    const existing = this.inFlight.get(k);
    if (existing) return existing;

    const promise = buildFn()
      .then((result) => {
        if (this.cache.size >= this.maxEntries) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey) this.cache.delete(oldestKey);
        }
        this.cache.set(k, result);
        return result;
      })
      .finally(() => {
        this.inFlight.delete(k);
      });

    this.inFlight.set(k, promise);
    return promise;
  }
}

/**
 * Automatically builds & broadcasts the innings summary when innings 1 or 2 finishes
 * (including mid-over all-out or target chase), ONLY if at least one viewer is connected.
 */
export function wireInningsSummary(
  simulator: MatchSimulator,
  pool: Pool,
  broadcaster: Broadcaster,
  llm: LlmClient | null,
  manager: InningsSummaryManager,
  getClientCount: (matchId: string) => number,
  breaker: CircuitBreaker = new CircuitBreaker(5, 60_000)
): () => void {
  return simulator.onBall((ball, scoreboard) => {
    const inn1Ended = ball.innings === 1 && scoreboard.innings1.completed;
    const inn2Ended = ball.innings === 2 && scoreboard.status === 'completed';
    if (!inn1Ended && !inn2Ended) return;

    // Do not spend LLM quota when nobody is watching this match.
    if (getClientCount(ball.matchId) <= 0) return;

    void (async () => {
      try {
        const match = await getMatchById(pool, ball.matchId);
        if (!match || match.currentCycle !== ball.cycle) return;
        const summary = await manager.getOrBuild(
          ball.matchId,
          ball.cycle,
          ball.innings,
          true,
          async () => {
            const cycleBalls = await getBallsForCycle(pool, ball.matchId, ball.cycle);
            return buildInningsSummary(cycleBalls, match, llm, ball.innings, breaker);
          }
        );
        broadcaster.publish(
          ball.matchId,
          JSON.stringify({
            type: 'summary',
            matchId: ball.matchId,
            summary
          })
        );
      } catch (err) {
        console.error(
          '[summary] auto-generation failed:',
          err instanceof Error ? err.message : err
        );
      }
    })();
  });
}
