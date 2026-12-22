import { Pool } from 'pg';
import { markBallCommitted } from '../metrics';
import { AlwaysLeaderLock, SimulatorLock } from '../redis/simLock';
import { Ball, ExtraType, MatchSummary } from '../types';
import { computeScoreboard, isInningsComplete, Scoreboard } from './scoreboard';
import {
  BallDraft,
  getBallsForCycle,
  getMatchById,
  insertNextBall,
  startNewCycle
} from './store';
import { DISMISSAL_TYPES, getRosterForTeam } from './teams';

export type BallEventListener = (ball: Ball, scoreboard: Scoreboard) => void;

interface DeliveryOutcome {
  legal: boolean;
  runsBat: number;
  extras: number;
  extraType: ExtraType | null;
  wicket: boolean;
  dismissal: string | null;
}

export function rollDeliveryOutcome(rng: () => number = Math.random): DeliveryOutcome {
  const r = rng();

  if (r < 0.32) {
    return { legal: true, runsBat: 0, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.66) {
    return { legal: true, runsBat: 1, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.76) {
    return { legal: true, runsBat: 2, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.77) {
    return { legal: true, runsBat: 3, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.87) {
    return { legal: true, runsBat: 4, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.91) {
    return { legal: true, runsBat: 6, extras: 0, extraType: null, wicket: false, dismissal: null };
  }
  if (r < 0.94) {
    return { legal: false, runsBat: 0, extras: 1, extraType: 'wide', wicket: false, dismissal: null };
  }
  if (r < 0.955) {
    const batOnNoBall = rng() < 0.25 ? 4 : rng() < 0.5 ? 1 : 0;
    return {
      legal: false,
      runsBat: batOnNoBall,
      extras: 1,
      extraType: 'noball',
      wicket: false,
      dismissal: null
    };
  }
  if (r < 0.97) {
    const extraType: ExtraType = rng() < 0.5 ? 'bye' : 'legbye';
    return { legal: true, runsBat: 0, extras: 1, extraType, wicket: false, dismissal: null };
  }

  const dismissalIdx = Math.floor(rng() * DISMISSAL_TYPES.length) % DISMISSAL_TYPES.length;
  return {
    legal: true,
    runsBat: 0,
    extras: 0,
    extraType: null,
    wicket: true,
    dismissal: DISMISSAL_TYPES[dismissalIdx]
  };
}

function resolveCrease(inningsBalls: Ball[], batters: string[]): { striker: string; nonStriker: string } {
  let strikerIdx = 0;
  let nonStrikerIdx = 1;
  let nextBatterIdx = 2;

  for (const ball of inningsBalls) {
    if (ball.wicket) {
      strikerIdx = Math.min(nextBatterIdx, batters.length - 1);
      nextBatterIdx += 1;
    } else {
      const runningRuns =
        ball.runsBat + (ball.extraType === 'bye' || ball.extraType === 'legbye' ? ball.extras : 0);
      if (runningRuns % 2 === 1) {
        [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
      }
    }

    if (ball.legal && ball.ballInOver === 6) {
      [strikerIdx, nonStrikerIdx] = [nonStrikerIdx, strikerIdx];
    }
  }

  return {
    striker: batters[Math.min(strikerIdx, batters.length - 1)],
    nonStriker: batters[Math.min(nonStrikerIdx, batters.length - 1)]
  };
}

export function generateNextBallDraft(
  cycleBalls: Ball[],
  match: MatchSummary,
  rng: () => number = Math.random
): BallDraft | null {
  const board = computeScoreboard(cycleBalls, {
    teamA: match.teamA,
    teamB: match.teamB,
    oversLimit: match.oversLimit,
    cycle: match.currentCycle
  });

  if (board.status === 'completed') return null;

  const activeInnings: 1 | 2 = board.innings1.completed ? 2 : 1;
  const activeBalls = cycleBalls.filter((b) => b.innings === activeInnings);
  const battingTeam = activeInnings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = activeInnings === 1 ? match.teamB : match.teamA;

  const battingRoster = getRosterForTeam(battingTeam);
  const bowlingRoster = getRosterForTeam(bowlingTeam);

  const legalBallsBefore = activeBalls.filter((b) => b.legal).length;
  const over = Math.floor(legalBallsBefore / 6);
  const legalInOverBefore = legalBallsBefore % 6;

  const { striker } = resolveCrease(activeBalls, battingRoster.batters);
  const bowler = bowlingRoster.bowlers[over % bowlingRoster.bowlers.length];

  const outcome = rollDeliveryOutcome(rng);
  const ballInOver = outcome.legal ? legalInOverBefore + 1 : legalInOverBefore;
  const totalRuns = outcome.runsBat + outcome.extras;

  const runsBefore = activeBalls.reduce((sum, b) => sum + b.totalRuns, 0);
  const wicketsBefore = activeBalls.filter((b) => b.wicket).length;
  const runsAfter = runsBefore + totalRuns;
  const wicketsAfter = wicketsBefore + (outcome.wicket ? 1 : 0);
  const legalAfter = legalBallsBefore + (outcome.legal ? 1 : 0);

  const target = activeInnings === 2 ? board.target : null;
  const completedAfter = isInningsComplete(
    runsAfter,
    wicketsAfter,
    legalAfter,
    match.oversLimit,
    target
  );

  let matchStatusAfter: MatchSummary['status'] = 'live';
  if (completedAfter) {
    matchStatusAfter = activeInnings === 1 ? 'innings_break' : 'completed';
  }

  return {
    cycle: match.currentCycle,
    innings: activeInnings,
    over,
    ballInOver,
    legal: outcome.legal,
    batter: striker,
    bowler,
    runsBat: outcome.runsBat,
    extras: outcome.extras,
    extraType: outcome.extraType,
    totalRuns,
    wicket: outcome.wicket,
    dismissal: outcome.dismissal,
    matchStatusAfter
  };
}

export interface SimulatorStatus {
  matchId: string;
  running: boolean;
  intervalMs: number;
  cycle: number;
  status: MatchSummary['status'];
}

export interface StepResult {
  ball: Ball;
  scoreboard: Scoreboard;
}

export class MatchSimulator {
  private readonly pool: Pool;
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly cyclePauseMs: number;
  private readonly lock: SimulatorLock;
  private readonly listeners = new Set<BallEventListener>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  private running = false;
  private completedAtMs: number | null = null;

  constructor(
    pool: Pool,
    matchId: string = 'demo',
    intervalMs: number = 3000,
    cyclePauseMs: number = 6000,
    lock: SimulatorLock = new AlwaysLeaderLock()
  ) {
    this.pool = pool;
    this.matchId = matchId;
    this.intervalMs = intervalMs;
    this.cyclePauseMs = cyclePauseMs;
    this.lock = lock;
  }

  onBall(listener: BallEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tickSafe();
    }, this.intervalMs);
    this.timer.unref?.();
    console.log(`[simulator] started for "${this.matchId}" every ${this.intervalMs}ms`);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    void this.lock.release();
    console.log(`[simulator] stopped for "${this.matchId}"`);
  }

  async reset(): Promise<MatchSummary> {
    const match = await startNewCycle(this.pool, this.matchId);
    this.completedAtMs = null;
    return match;
  }

  async getStatus(): Promise<SimulatorStatus | null> {
    const match = await getMatchById(this.pool, this.matchId);
    if (!match) return null;
    return {
      matchId: match.id,
      running: this.running,
      intervalMs: this.intervalMs,
      cycle: match.currentCycle,
      status: match.status
    };
  }

  async step(rng: () => number = Math.random): Promise<StepResult | null> {
    if (this.ticking) return null;
    this.ticking = true;
    try {
      return await this.emitOneBall(true, rng);
    } finally {
      this.ticking = false;
    }
  }

  private async tickSafe(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      // Only the single lock leader emits automatic balls in multi-instance mode.
      const hasLock = this.lock.isLeader()
        ? await this.lock.renew()
        : await this.lock.tryAcquire();
      if (!hasLock) return;

      await this.emitOneBall(false, Math.random);
    } catch (err) {
      console.error('[simulator] tick error (continuing loop):', err instanceof Error ? err.message : err);
    } finally {
      this.ticking = false;
    }
  }

  private async emitOneBall(
    forceNewCycle: boolean,
    rng: () => number
  ): Promise<StepResult | null> {
    let match = await getMatchById(this.pool, this.matchId);
    if (!match) return null;

    let cycleBalls = await getBallsForCycle(this.pool, this.matchId, match.currentCycle);
    let draft = generateNextBallDraft(cycleBalls, match, rng);

    if (!draft) {
      if (!forceNewCycle) {
        if (this.completedAtMs === null) {
          this.completedAtMs = Date.now();
          return null;
        }
        if (Date.now() - this.completedAtMs < this.cyclePauseMs) {
          return null;
        }
      }
      // Match finished: start next cycle without ever resetting seq.
      match = await startNewCycle(this.pool, this.matchId);
      this.completedAtMs = null;
      cycleBalls = [];
      draft = generateNextBallDraft(cycleBalls, match, rng);
      if (!draft) return null;
    }

    // 1. Persist to PostgreSQL FIRST.
    const savedBall = await insertNextBall(this.pool, this.matchId, draft);
    markBallCommitted(savedBall.seq);
    const updatedScoreboard = computeScoreboard([...cycleBalls, savedBall], {
      teamA: match.teamA,
      teamB: match.teamB,
      oversLimit: match.oversLimit,
      cycle: match.currentCycle
    });

    if (updatedScoreboard.status === 'completed') {
      this.completedAtMs = Date.now();
    }

    // 2. Notify listeners (Phase 3 WS hub) ONLY AFTER DB commit succeeds.
    for (const listener of this.listeners) {
      try {
        listener(savedBall, updatedScoreboard);
      } catch (err) {
        console.error('[simulator] listener error:', err instanceof Error ? err.message : err);
      }
    }

    return { ball: savedBall, scoreboard: updatedScoreboard };
  }
}
