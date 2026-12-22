import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { shouldAcceptScoreboard } from '../../../client/src/hooks/useMatchSocket';
import { CommentaryQueue } from '../../src/ai/commentary';
import { buildInningsSummary } from '../../src/ai/summary';
import { computeScoreboard } from '../../src/matches/scoreboard';
import { InMemoryBroadcaster } from '../../src/realtime/broadcaster';
import { Ball, MatchSummary } from '../../src/types';

const demoMatch: MatchSummary = {
  id: 'demo',
  name: 'Deccan Comets vs Coastal Mavericks',
  status: 'live',
  teams: ['Deccan Comets', 'Coastal Mavericks'],
  teamA: 'Deccan Comets',
  teamB: 'Coastal Mavericks',
  oversLimit: 1,
  currentCycle: 1
};

function makeBall(seq: number, over: number, ballInOver: number, overrides: Partial<Ball> = {}): Ball {
  return {
    matchId: 'demo',
    seq,
    cycle: 1,
    innings: 1,
    over,
    ballInOver,
    legal: true,
    batter: 'Vikram Shetty',
    bowler: 'Yashwant Gowda',
    runsBat: 2,
    extras: 0,
    extraType: null,
    totalRuns: 2,
    wicket: false,
    dismissal: null,
    commentary: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  };
}

describe('scoreboard consistency regressions', () => {
  it('commentary on the final ball of innings 1 uses innings 1 score instead of 0/0', async () => {
    const inn1Balls = Array.from({ length: 6 }, (_, i) =>
      makeBall(i + 1, 0, i + 1, { runsBat: i === 5 ? 0 : 2, totalRuns: i === 5 ? 0 : 2 })
    );
    const lastBall = inn1Balls[5];
    const breakBoard = computeScoreboard(inn1Balls, { oversLimit: 1 });
    expect(breakBoard.status).toBe('innings_break');
    expect(breakBoard.runs).toBe(0); // innings 2 has not started yet

    const published: Array<{ type: string; seq: number; text: string }> = [];
    const broadcaster = new InMemoryBroadcaster();
    broadcaster.subscribe('demo', (raw) => {
      published.push(JSON.parse(raw));
    });

    const fakePool = { query: async () => ({ rowCount: 1 }) } as unknown as Pool;
    const queue = new CommentaryQueue(fakePool, broadcaster, null, { concurrency: 1 });
    queue.enqueue(lastBall, breakBoard);

    await new Promise((r) => setTimeout(r, 30));
    expect(published).toHaveLength(1);
    expect(published[0].seq).toBe(6);
    expect(published[0].text).toContain('Score 10/0.');
    expect(published[0].text).not.toContain('Score 0/0.');
  });

  it('summary defaults to completed innings 1 during innings_break instead of empty innings 2', async () => {
    const inn1Balls = Array.from({ length: 6 }, (_, i) =>
      makeBall(i + 1, 0, i + 1, { runsBat: 4, totalRuns: 4 })
    );
    const summary = await buildInningsSummary(inn1Balls, demoMatch, null);
    expect(summary.innings).toBe(1);
    expect(summary.stats.runs).toBe(24);
    expect(summary.highlights[0]).toContain('Vikram Shetty');
    expect(summary.highlights[0]).not.toContain('No batter has faced a ball');

    // Explicit innings=2 request still reports empty innings 2 accurately
    const explicitInn2 = await buildInningsSummary(inn1Balls, demoMatch, null, 2);
    expect(explicitInn2.innings).toBe(2);
    expect(explicitInn2.highlights[0]).toContain('No batter has faced a ball yet in innings 2');
  });

  it('rejects stale scoreboard snapshots from overwriting newer live updates', () => {
    const newer = { cycle: 1, lastSeq: 112, runs: 175, wickets: 5 } as never;
    const stale = { cycle: 1, lastSeq: 100, runs: 159, wickets: 4 } as never;
    const sameSeq = { cycle: 1, lastSeq: 112, runs: 175, wickets: 5 } as never;
    const nextCycle = { cycle: 2, lastSeq: 1, runs: 4, wickets: 0 } as never;
    const prevCycle = { cycle: 0, lastSeq: 999, runs: 200, wickets: 3 } as never;

    expect(shouldAcceptScoreboard(null, stale)).toBe(true);
    expect(shouldAcceptScoreboard(newer, stale)).toBe(false);
    expect(shouldAcceptScoreboard(newer, sameSeq)).toBe(true);
    expect(shouldAcceptScoreboard(newer, nextCycle)).toBe(true);
    expect(shouldAcceptScoreboard(nextCycle, prevCycle)).toBe(false);
  });
});
