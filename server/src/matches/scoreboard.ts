import { Ball, MatchStatus } from '../types';
import { DEMO_TEAMS } from './teams';

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  batter: string;
  bowler: string;
  dismissal: string | null;
  seq: number;
}

export interface InningsScore {
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  fours: number;
  sixes: number;
  completed: boolean;
  fallOfWickets: FallOfWicket[];
  overRuns: Record<number, number>;
}

export interface Scoreboard {
  cycle: number;
  status: MatchStatus;
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  target: number | null;
  runsNeeded: number | null;
  currentBatter: string | null;
  currentBowler: string | null;
  nextOver: { innings: 1 | 2; over: number } | null;
  resultText: string | null;
  lastSeq: number;
  innings1: InningsScore;
  innings2: InningsScore | null;
  recentBalls: Ball[];
}

export interface ScoreboardOptions {
  teamA?: string;
  teamB?: string;
  oversLimit?: number;
  cycle?: number;
}

export function formatOvers(legalBalls: number): string {
  const safe = Math.max(0, Math.floor(legalBalls));
  const completed = Math.floor(safe / 6);
  const rem = safe % 6;
  return `${completed}.${rem}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function isInningsComplete(
  runs: number,
  wickets: number,
  legalBalls: number,
  oversLimit: number,
  target: number | null
): boolean {
  if (wickets >= 10) return true;
  if (legalBalls >= oversLimit * 6) return true;
  if (target !== null && runs >= target) return true;
  return false;
}

function summarizeInnings(
  innings: 1 | 2,
  balls: Ball[],
  battingTeam: string,
  bowlingTeam: string,
  oversLimit: number,
  target: number | null
): InningsScore {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let fours = 0;
  let sixes = 0;
  const fallOfWickets: FallOfWicket[] = [];
  const overRuns: Record<number, number> = {};

  for (const b of balls) {
    runs += b.totalRuns;
    extras += b.extras;
    if (b.legal) legalBalls += 1;
    if (b.runsBat === 4) fours += 1;
    if (b.runsBat === 6) sixes += 1;
    overRuns[b.over] = (overRuns[b.over] ?? 0) + b.totalRuns;

    if (b.wicket) {
      wickets += 1;
      fallOfWickets.push({
        wicketNumber: wickets,
        score: runs,
        overs: formatOvers(legalBalls),
        batter: b.batter,
        bowler: b.bowler,
        dismissal: b.dismissal,
        seq: b.seq
      });
    }
  }

  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras,
    fours,
    sixes,
    completed: isInningsComplete(runs, wickets, legalBalls, oversLimit, target),
    fallOfWickets,
    overRuns
  };
}

function computeNextOver(
  activeInnings: 1 | 2,
  activeBalls: Ball[],
  completed: boolean,
  oversLimit: number
): { innings: 1 | 2; over: number } | null {
  if (completed) return null;
  const bowledOvers = new Set(activeBalls.map((b) => b.over));
  for (let over = 0; over < oversLimit; over++) {
    if (!bowledOvers.has(over)) {
      return { innings: activeInnings, over };
    }
  }
  return null;
}

export function computeScoreboard(balls: Ball[], opts: ScoreboardOptions = {}): Scoreboard {
  const teamA = opts.teamA ?? DEMO_TEAMS.teamA.name;
  const teamB = opts.teamB ?? DEMO_TEAMS.teamB.name;
  const oversLimit = opts.oversLimit ?? 20;

  const sortedAll = [...balls].sort((a, b) => a.seq - b.seq);
  const cycle =
    opts.cycle ?? (sortedAll.length > 0 ? sortedAll[sortedAll.length - 1].cycle : 1);
  const cycleBalls = sortedAll.filter((b) => b.cycle === cycle);

  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const innings1 = summarizeInnings(1, inn1Balls, teamA, teamB, oversLimit, null);
  const target = innings1.completed ? innings1.runs + 1 : null;
  const innings2 =
    innings1.completed || inn2Balls.length > 0
      ? summarizeInnings(2, inn2Balls, teamB, teamA, oversLimit, target)
      : null;

  const activeInnings: 1 | 2 = innings2 ? 2 : 1;
  const activeScore = innings2 ?? innings1;
  const activeBalls = innings2 ? inn2Balls : inn1Balls;
  const lastBall = activeBalls.length > 0 ? activeBalls[activeBalls.length - 1] : null;
  const globalLastSeq = cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1].seq : 0;

  let status: MatchStatus = 'live';
  let resultText: string | null = null;
  if (innings2?.completed && target !== null) {
    status = 'completed';
    if (innings2.runs >= target) {
      resultText = `${teamB} won by ${10 - innings2.wickets} wicket${10 - innings2.wickets === 1 ? '' : 's'}`;
    } else if (innings2.runs === innings1.runs) {
      resultText = 'Match tied';
    } else {
      const margin = innings1.runs - innings2.runs;
      resultText = `${teamA} won by ${margin} run${margin === 1 ? '' : 's'}`;
    }
  } else if (innings1.completed && inn2Balls.length === 0) {
    status = 'innings_break';
  }

  const runsNeeded =
    activeInnings === 2 && target !== null && !activeScore.completed
      ? Math.max(0, target - activeScore.runs)
      : null;

  // When in innings_break with 0 balls in innings 2, next open over is (2, 0).
  const nextOver = computeNextOver(
    activeInnings,
    activeBalls,
    status === 'completed',
    oversLimit
  );

  return {
    cycle,
    status,
    innings: activeInnings,
    runs: activeScore.runs,
    wickets: activeScore.wickets,
    legalBalls: activeScore.legalBalls,
    overs: activeScore.overs,
    runRate: activeScore.runRate,
    extras: activeScore.extras,
    target,
    runsNeeded,
    currentBatter: lastBall?.batter ?? null,
    currentBowler: lastBall?.bowler ?? null,
    nextOver,
    resultText,
    lastSeq: globalLastSeq,
    innings1,
    innings2,
    recentBalls: cycleBalls.slice(-12).reverse()
  };
}
