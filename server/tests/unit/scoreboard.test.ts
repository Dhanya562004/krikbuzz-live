import { describe, expect, it } from 'vitest';
import {
  applyBallToScoreboard,
  computeRunRate,
  computeScoreboard,
  formatOvers
} from '../../src/matches/scoreboard';
import { generateNextBallDraft } from '../../src/matches/simulator';
import { Ball, MatchSummary } from '../../src/types';

function makeBall(overrides: Partial<Ball>): Ball {
  return {
    matchId: 'demo',
    seq: 1,
    cycle: 1,
    innings: 1,
    over: 0,
    ballInOver: 1,
    legal: true,
    batter: 'Aarav Nair',
    bowler: 'Chirag Bansal',
    runsBat: 0,
    extras: 0,
    extraType: null,
    totalRuns: 0,
    wicket: false,
    dismissal: null,
    commentary: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

describe('formatOvers and computeRunRate', () => {
  it('formats legal balls as completed.remaining', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(75)).toBe('12.3');
  });

  it('handles zero legal balls without divide-by-zero', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(5, 0)).toBe(0);
    expect(computeRunRate(18, 12)).toBe(9);
    expect(computeRunRate(10, 7)).toBe(8.57);
  });
});

describe('computeScoreboard', () => {
  it('returns an empty scoreboard when no balls exist', () => {
    const sb = computeScoreboard([]);
    expect(sb.status).toBe('live');
    expect(sb.innings).toBe(1);
    expect(sb.runs).toBe(0);
    expect(sb.wickets).toBe(0);
    expect(sb.overs).toBe('0.0');
    expect(sb.runRate).toBe(0);
    expect(sb.nextOver).toEqual({ innings: 1, over: 0 });
  });

  it('does not advance overs for wides and no-balls', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, over: 0, ballInOver: 1, legal: true, runsBat: 4, totalRuns: 4 }),
      makeBall({
        seq: 2,
        over: 0,
        ballInOver: 1,
        legal: false,
        extras: 1,
        extraType: 'wide',
        totalRuns: 1
      }),
      makeBall({
        seq: 3,
        over: 0,
        ballInOver: 1,
        legal: false,
        runsBat: 1,
        extras: 1,
        extraType: 'noball',
        totalRuns: 2
      }),
      makeBall({
        seq: 4,
        over: 0,
        ballInOver: 2,
        legal: true,
        runsBat: 0,
        totalRuns: 0,
        wicket: true,
        dismissal: 'bowled'
      })
    ];

    const sb = computeScoreboard(balls);
    expect(sb.runs).toBe(7);
    expect(sb.extras).toBe(2);
    expect(sb.legalBalls).toBe(2);
    expect(sb.overs).toBe('0.2');
    expect(sb.wickets).toBe(1);
    expect(sb.runRate).toBe(21);
    expect(sb.innings1.fours).toBe(1);
    expect(sb.innings1.fallOfWickets).toHaveLength(1);
    expect(sb.innings1.fallOfWickets[0].score).toBe(7);
    expect(sb.nextOver).toEqual({ innings: 1, over: 1 });
  });

  it('ignores previous cycle balls when computing the current cycle', () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, cycle: 1, runsBat: 6, totalRuns: 6 }),
      makeBall({ seq: 2, cycle: 2, runsBat: 1, totalRuns: 1 })
    ];
    const sb = computeScoreboard(balls);
    expect(sb.cycle).toBe(2);
    expect(sb.runs).toBe(1);
    expect(sb.lastSeq).toBe(2);
  });

  it('handles innings break and target chase completion', () => {
    const inn1: Ball[] = [];
    for (let i = 0; i < 6; i++) {
      inn1.push(makeBall({ seq: i + 1, innings: 1, over: 0, ballInOver: i + 1, runsBat: 1, totalRuns: 1 }));
    }

    const breakBoard = computeScoreboard(inn1, { oversLimit: 1 });
    expect(breakBoard.status).toBe('innings_break');
    expect(breakBoard.target).toBe(7);
    expect(breakBoard.innings).toBe(2);
    expect(breakBoard.runsNeeded).toBe(7);
    expect(breakBoard.nextOver).toEqual({ innings: 2, over: 0 });

    const inn2: Ball[] = [
      ...inn1,
      makeBall({ seq: 7, innings: 2, over: 0, ballInOver: 1, runsBat: 4, totalRuns: 4 }),
      makeBall({ seq: 8, innings: 2, over: 0, ballInOver: 2, runsBat: 4, totalRuns: 4 })
    ];
    const doneBoard = computeScoreboard(inn2, { oversLimit: 1 });
    expect(doneBoard.status).toBe('completed');
    expect(doneBoard.runs).toBe(8);
    expect(doneBoard.runsNeeded).toBeNull();
    expect(doneBoard.nextOver).toBeNull();
    expect(doneBoard.resultText).toMatch(/won by 10 wickets/);
  });

  it('computes tie and run-margin win accurately', () => {
    const inn1 = [makeBall({ seq: 1, innings: 1, over: 0, ballInOver: 1, runsBat: 4, totalRuns: 4 })];
    const tiedInn2 = Array.from({ length: 6 }, (_, i) =>
      makeBall({
        seq: i + 2,
        innings: 2,
        over: 0,
        ballInOver: i + 1,
        runsBat: i === 0 ? 4 : 0,
        totalRuns: i === 0 ? 4 : 0
      })
    );
    const allInn1 = [
      ...inn1,
      ...Array.from({ length: 5 }, (_, i) =>
        makeBall({ seq: 100 + i, innings: 1, over: 0, ballInOver: i + 2, runsBat: 0, totalRuns: 0 })
      )
    ].sort((a, b) => a.seq - b.seq);

    const inn1Fixed = Array.from({ length: 6 }, (_, i) =>
      makeBall({
        seq: i + 1,
        innings: 1,
        over: 0,
        ballInOver: i + 1,
        runsBat: i === 0 ? 4 : 0,
        totalRuns: i === 0 ? 4 : 0
      })
    );
    const tied = computeScoreboard(
      [
        ...inn1Fixed,
        ...tiedInn2.map((b, i) => ({ ...b, seq: 7 + i }))
      ],
      { oversLimit: 1 }
    );
    expect(tied.status).toBe('completed');
    expect(tied.resultText).toBe('Match tied');

    const chasedShort = computeScoreboard(
      [
        ...allInn1,
        ...Array.from({ length: 6 }, (_, i) =>
          makeBall({ seq: 200 + i, innings: 2, over: 0, ballInOver: i + 1, runsBat: 0, totalRuns: 0 })
        )
      ],
      { oversLimit: 1 }
    );
    expect(chasedShort.resultText).toMatch(/won by 4 runs/);
  });
});

describe('applyBallToScoreboard incremental parity', () => {
  it('matches computeScoreboard identically across a full simulated 2-innings match', () => {
    const match: MatchSummary = {
      id: 'demo',
      name: 'Deccan Comets vs Coastal Mavericks',
      status: 'live',
      teams: ['Deccan Comets', 'Coastal Mavericks'],
      teamA: 'Deccan Comets',
      teamB: 'Coastal Mavericks',
      oversLimit: 2,
      currentCycle: 1
    };
    const opts = { teamA: match.teamA, teamB: match.teamB, oversLimit: match.oversLimit, cycle: 1 };
    const rolls = [0.1, 0.5, 0.7, 0.765, 0.85, 0.9, 0.93, 0.95, 0.965, 0.99, 0.4, 0.86];
    let rollIdx = 0;
    const rng = () => rolls[rollIdx++ % rolls.length];

    const history: Ball[] = [];
    let incremental = computeScoreboard([], opts);
    for (let seq = 1; seq <= 40; seq++) {
      const draft = generateNextBallDraft(history, match, rng);
      if (!draft) break;
      const ball: Ball = {
        matchId: 'demo',
        seq,
        cycle: draft.cycle,
        innings: draft.innings,
        over: draft.over,
        ballInOver: draft.ballInOver,
        legal: draft.legal,
        batter: draft.batter,
        bowler: draft.bowler,
        runsBat: draft.runsBat,
        extras: draft.extras,
        extraType: draft.extraType,
        totalRuns: draft.totalRuns,
        wicket: draft.wicket,
        dismissal: draft.dismissal,
        commentary: null,
        commentarySource: null,
        createdAt: `2026-01-01T00:00:${String(seq).padStart(2, '0')}.000Z`
      };
      history.push(ball);
      incremental = applyBallToScoreboard(incremental, ball, opts);
      const recomputed = computeScoreboard(history, opts);
      expect(incremental).toEqual(recomputed);
    }
    expect(incremental.status).toBe('completed');
    expect(history.length).toBeGreaterThan(10);
  });
});
