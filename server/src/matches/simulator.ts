import { Pool } from 'pg';
import { markBallCommitted } from '../metrics';
import { AlwaysLeaderLock, SimulatorLock } from '../redis/simLock';
import { Ball, ExtraType, MatchSummary } from '../types';
import {
  applyBallToScoreboard,
  computeScoreboard,
  isInningsComplete,
  Scoreboard
} from './scoreboard';
import {
  BallDraft,
  CycleChangedError,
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

interface CreaseState {
  strikerIdx: number;
  nonStrikerIdx: number;
  nextBatterIdx: number;
}

function advanceCreaseState(state: CreaseState, ball: Ball, batterCount: number): CreaseState {
  let { strikerIdx, nonStrikerIdx, nextBatterIdx } = state;
  if (ball.wicket) {
    strikerIdx = Math.min(nextBatterIdx, batterCount - 1);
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

  return { strikerIdx, nonStrikerIdx, nextBatterIdx };
}

function resolveCreaseState(inningsBalls: Ball[], batters: string[]): CreaseState {
  let state: CreaseState = { strikerIdx: 0, nonStrikerIdx: 1, nextBatterIdx: 2 };
  for (const ball of inningsBalls) {
    state = advanceCreaseState(state, ball, batters.length);
  }
  return state;
}

function buildDraftFromState(
  board: Scoreboard,
  crease: CreaseState,
  match: MatchSummary,
  rng: () => number
): BallDraft | null {
  if (board.status === 'completed') return null;

  const activeInnings: 1 | 2 = board.innings1.completed ? 2 : 1;
  const activeScore = activeInnings === 2 && board.innings2 ? board.innings2 : board.innings1;
  const battingTeam = activeInnings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = activeInnings === 1 ? match.teamB : match.teamA;

  const battingRoster = getRosterForTeam(battingTeam);
  const bowlingRoster = getRosterForTeam(bowlingTeam);

  const legalBallsBefore = activeScore.legalBalls;
  const over = Math.floor(legalBallsBefore / 6);
  const legalInOverBefore = legalBallsBefore % 6;

  const striker = battingRoster.batters[Math.min(crease.strikerIdx, battingRoster.batters.length - 1)];
  const bowler = bowlingRoster.bowlers[over % bowlingRoster.bowlers.length];

  const outcome = rollDeliveryOutcome(rng);
  const ballInOver = outcome.legal ? legalInOverBefore + 1 : legalInOverBefore;
  const totalRuns = outcome.runsBat + outcome.extras;

  const runsAfter = activeScore.runs + totalRuns;
  const wicketsAfter = activeScore.wickets + (outcome.wicket ? 1 : 0);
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
  const crease = resolveCreaseState(activeBalls, getRosterForTeam(battingTeam).batters);
  return buildDraftFromState(board, crease, match, rng);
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

interface CachedCycleState {
  match: MatchSummary;
  scoreboard: Scoreboard;
  activeInnings: 1 | 2;
  crease: CreaseState;
}

export const DEFAULT_AUTO_RESUME_MS = 5 * 60 * 1000;

export class MatchSimulator {
  private readonly pool: Pool;
  private readonly matchId: string;
  private readonly intervalMs: number;
  private readonly cyclePauseMs: number;
  private readonly lock: SimulatorLock;
  private readonly autoResumeMs: number;
  private readonly listeners = new Set<BallEventListener>();
  private timer: NodeJS.Timeout | null = null;
  private autoResumeTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private running = false;
  private completedAtMs: number | null = null;
  private state: CachedCycleState | null = null;

  constructor(
    pool: Pool,
    matchId: string = 'demo',
    intervalMs: number = 3000,
    cyclePauseMs: number = 6000,
    lock: SimulatorLock = new AlwaysLeaderLock(),
    autoResumeMs: number = DEFAULT_AUTO_RESUME_MS
  ) {
    this.pool = pool;
    this.matchId = matchId;
    this.intervalMs = intervalMs;
    this.cyclePauseMs = cyclePauseMs;
    this.lock = lock;
    this.autoResumeMs = autoResumeMs;
  }

  onBall(listener: BallEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.autoResumeTimer) {
      clearTimeout(this.autoResumeTimer);
      this.autoResumeTimer = null;
    }
    if (this.running) return;
    this.running = true;
    this.timer = setInterval(() => {
      void this.tickSafe();
    }, this.intervalMs);
    this.timer.unref?.();
    console.log(`[simulator] started for "${this.matchId}" every ${this.intervalMs}ms`);
  }

  stop(scheduleAutoResume: boolean = true): void {
    this.running = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.autoResumeTimer) {
      clearTimeout(this.autoResumeTimer);
      this.autoResumeTimer = null;
    }
    if (scheduleAutoResume && this.autoResumeMs > 0) {
      this.autoResumeTimer = setTimeout(() => {
        this.autoResumeTimer = null;
        if (!this.running) {
          console.log(
            `[simulator] auto-resuming "${this.matchId}" after ${Math.round(this.autoResumeMs / 1000)}s`
          );
          this.start();
        }
      }, this.autoResumeMs);
      this.autoResumeTimer.unref?.();
    }
    void this.lock.release();
    console.log(`[simulator] stopped for "${this.matchId}"`);
  }

  async reset(): Promise<MatchSummary> {
    const match = await startNewCycle(this.pool, this.matchId);
    this.completedAtMs = null;
    this.state = null;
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
      const wasLeader = this.lock.isLeader();
      const hasLock = wasLeader
        ? await this.lock.renew()
        : await this.lock.tryAcquire();
      if (!hasLock) return;
      if (!wasLeader) {
        // Re-hydrate from Postgres whenever leadership is newly acquired.
        this.state = null;
      }

      await this.emitOneBall(false, Math.random);
    } catch (err) {
      this.state = null;
      console.error('[simulator] tick error (continuing loop):', err instanceof Error ? err.message : err);
    } finally {
      this.ticking = false;
    }
  }

  private async hydrateState(): Promise<CachedCycleState | null> {
    const match = await getMatchById(this.pool, this.matchId);
    if (!match) return null;
    const cycleBalls = await getBallsForCycle(this.pool, this.matchId, match.currentCycle);
    const scoreboard = computeScoreboard(cycleBalls, {
      teamA: match.teamA,
      teamB: match.teamB,
      oversLimit: match.oversLimit,
      cycle: match.currentCycle
    });
    const activeInnings: 1 | 2 = scoreboard.innings1.completed ? 2 : 1;
    const activeBalls = cycleBalls.filter((b) => b.innings === activeInnings);
    const battingTeam = activeInnings === 1 ? match.teamA : match.teamB;
    const crease = resolveCreaseState(activeBalls, getRosterForTeam(battingTeam).batters);
    const hydrated: CachedCycleState = { match, scoreboard, activeInnings, crease };
    this.state = hydrated;
    return hydrated;
  }

  private async emitOneBall(
    forceNewCycle: boolean,
    rng: () => number,
    retriedCycle: boolean = false
  ): Promise<StepResult | null> {
    let state = this.state ?? (await this.hydrateState());
    if (!state) return null;

    let draft = buildDraftFromState(state.scoreboard, state.crease, state.match, rng);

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
      const nextMatch = await startNewCycle(this.pool, this.matchId);
      this.completedAtMs = null;
      state = {
        match: nextMatch,
        scoreboard: computeScoreboard([], {
          teamA: nextMatch.teamA,
          teamB: nextMatch.teamB,
          oversLimit: nextMatch.oversLimit,
          cycle: nextMatch.currentCycle
        }),
        activeInnings: 1,
        crease: { strikerIdx: 0, nonStrikerIdx: 1, nextBatterIdx: 2 }
      };
      this.state = state;
      draft = buildDraftFromState(state.scoreboard, state.crease, state.match, rng);
      if (!draft) return null;
    }

    // 1. Persist to PostgreSQL FIRST.
    let savedBall: Ball;
    try {
      savedBall = await insertNextBall(this.pool, this.matchId, draft, {
        checkCurrentCycle: true
      });
    } catch (err) {
      this.state = null;
      if (err instanceof CycleChangedError && !retriedCycle) {
        // An external update bumped matches.current_cycle; re-hydrate once from Postgres and retry.
        return this.emitOneBall(forceNewCycle, rng, true);
      }
      throw err;
    }
    markBallCommitted(savedBall.seq);

    const opts = {
      teamA: state.match.teamA,
      teamB: state.match.teamB,
      oversLimit: state.match.oversLimit,
      cycle: state.match.currentCycle
    };
    const updatedScoreboard = applyBallToScoreboard(state.scoreboard, savedBall, opts);
    const updatedMatch: MatchSummary = {
      ...state.match,
      status: updatedScoreboard.status
    };

    const nextActiveInnings: 1 | 2 = updatedScoreboard.innings1.completed ? 2 : 1;
    let nextCrease: CreaseState;
    if (nextActiveInnings !== state.activeInnings) {
      nextCrease = { strikerIdx: 0, nonStrikerIdx: 1, nextBatterIdx: 2 };
    } else {
      const battingTeam = nextActiveInnings === 1 ? updatedMatch.teamA : updatedMatch.teamB;
      nextCrease = advanceCreaseState(
        state.crease,
        savedBall,
        getRosterForTeam(battingTeam).batters.length
      );
    }

    this.state = {
      match: updatedMatch,
      scoreboard: updatedScoreboard,
      activeInnings: nextActiveInnings,
      crease: nextCrease
    };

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
