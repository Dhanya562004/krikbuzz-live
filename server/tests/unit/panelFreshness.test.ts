import { describe, expect, it } from 'vitest';
import {
  captureAskSnapshot,
  formatAskSnapshot,
  shouldAcceptAskResponse,
  submitAskQuestion
} from '../../../client/src/components/AskMatchPanel';
import {
  formatSummaryContext,
  getSummaryRefreshKey,
  shouldAcceptSummary,
  SummaryResponse
} from '../../../client/src/components/SummaryPanel';
import { Scoreboard } from '../../../client/src/types';

function makeSummary(overrides: Partial<SummaryResponse> = {}): SummaryResponse {
  return {
    matchId: 'demo',
    cycle: 10,
    innings: 1,
    highlights: ['h1', 'h2', 'h3'],
    stats: { overs: '4.1' },
    source: 'template',
    ...overrides
  };
}

function makeScoreboard(overrides: Partial<Scoreboard> = {}): Scoreboard {
  return {
    cycle: 10,
    status: 'live',
    innings: 1,
    runs: 28,
    wickets: 1,
    legalBalls: 25,
    overs: '4.1',
    runRate: 6.72,
    extras: 0,
    target: null,
    runsNeeded: null,
    currentBatter: 'Rohan Kulkarni',
    currentBowler: 'Chirag Bansal',
    nextOver: { innings: 1, over: 5 },
    resultText: null,
    lastSeq: 2234,
    ...overrides
  };
}

describe('SummaryPanel freshness & stale-response guards', () => {
  it('changes refresh key on completed over, innings change, and cycle change — not every ball', () => {
    const ball1 = getSummaryRefreshKey(10, 1, Math.floor(1 / 6), 'live'); // 0.1
    const ball5 = getSummaryRefreshKey(10, 1, Math.floor(5 / 6), 'live'); // 0.5
    const over1 = getSummaryRefreshKey(10, 1, Math.floor(6 / 6), 'live'); // 1.0
    const midOverBreak = getSummaryRefreshKey(10, 1, Math.floor(6 / 6), 'innings_break');
    const midOverComplete = getSummaryRefreshKey(10, 2, 0, 'completed');
    const inn2 = getSummaryRefreshKey(10, 2, 0, 'live');
    const cycle11 = getSummaryRefreshKey(11, 1, 0, 'live');

    expect(ball1).toBe(ball5);
    expect(over1).not.toBe(ball5);
    expect(midOverBreak).not.toBe(over1);
    expect(inn2).not.toBe(over1);
    expect(midOverComplete).not.toBe(inn2);
    expect(cycle11).not.toBe(inn2);
  });

  it('prevents older summary API responses from overwriting newer data', () => {
    const newer = makeSummary({ cycle: 10, innings: 1, stats: { overs: '4.1' } });
    const olderSameCycle = makeSummary({ cycle: 10, innings: 1, stats: { overs: '0.4' } });
    const olderCycle = makeSummary({ cycle: 9, innings: 2, stats: { overs: '20.0' } });
    const newerInnings = makeSummary({ cycle: 10, innings: 2, stats: { overs: '0.1' } });
    const olderInnings = makeSummary({ cycle: 10, innings: 1, stats: { overs: '20.0' } });
    const nextCycle = makeSummary({ cycle: 11, innings: 1, stats: { overs: '0.1' } });

    expect(shouldAcceptSummary(null, olderSameCycle)).toBe(true);
    expect(shouldAcceptSummary(newer, olderSameCycle)).toBe(false);
    expect(shouldAcceptSummary(newer, olderCycle)).toBe(false);
    expect(shouldAcceptSummary(newer, newerInnings)).toBe(true);
    expect(shouldAcceptSummary(newerInnings, olderInnings)).toBe(false);
    expect(shouldAcceptSummary(newerInnings, nextCycle)).toBe(true);
  });

  it('formats summary context label cleanly', () => {
    expect(formatSummaryContext(makeSummary())).toBe('Cycle 10 · Innings 1 · Overs 4.1');
  });
});

describe('AskMatchPanel snapshot labels & cycle-change staleness', () => {
  it('captures and formats the snapshot with cycle, innings, overs, and seq', () => {
    const snap = captureAskSnapshot(makeScoreboard());
    expect(snap).toEqual({ cycle: 10, innings: 1, overs: '4.1', seq: 2234 });
    expect(formatAskSnapshot(snap!)).toBe('As of Cycle 10 · Innings 1 · Overs 4.1 · seq #2234');
    expect(captureAskSnapshot(null)).toBeNull();
  });

  it('rejects stale Ask responses after a cycle change', async () => {
    expect(shouldAcceptAskResponse(10, 10)).toBe(true);
    expect(shouldAcceptAskResponse(11, 10)).toBe(false);

    let activeCycle = 10;
    const requestCycle = 10;
    const state = {
      answer: null as string | null,
      lastAsked: null as string | null,
      question: 'What is the current score?',
      error: null as string | null,
      loading: false,
      snapshotSet: false
    };

    const ok = await submitAskQuestion('demo', state.question, {
      fetchAnswer: async () => {
        // Cycle rolls over while the request is in flight
        activeCycle = 11;
        return 'Deccan Comets are 4/0 in 0.4 overs.';
      },
      setLoading: (v) => { state.loading = v; },
      setError: (v) => { state.error = v; },
      setLastAsked: (v) => { state.lastAsked = v; },
      setAnswer: (v) => { state.answer = v; },
      setQuestion: (v) => { state.question = v; },
      isStale: () => !shouldAcceptAskResponse(activeCycle, requestCycle),
      onSuccess: () => { state.snapshotSet = true; }
    });

    expect(ok).toBe(false);
    expect(state.answer).toBeNull();
    expect(state.snapshotSet).toBe(false);
    expect(state.error).toBeNull();
    expect(state.loading).toBe(false);
  });
});
