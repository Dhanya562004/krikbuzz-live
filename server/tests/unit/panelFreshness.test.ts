import { describe, expect, it } from 'vitest';
import {
  captureAskSnapshot,
  formatAskSnapshot,
  shouldAcceptAskResponse,
  submitAskQuestion
} from '../../../client/src/components/AskMatchPanel';
import {
  formatLastCompletedHeader,
  formatSummaryContext,
  getCompletedInningsToFetch,
  getSummaryRefreshKey,
  readLastCompletedSummary,
  shouldAcceptLastCompleted,
  shouldAcceptSummary,
  SummaryResponse,
  writeLastCompletedSummary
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

  it('keeps and persists Last completed innings across rollover and reload until next innings ends', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      }
    };

    const inn1Done = makeSummary({
      cycle: 10,
      innings: 1,
      stats: { team: 'Deccan Comets', runs: 145, wickets: 6, overs: '20.0' },
      highlights: ['Top scorer line', 'Best over line', 'Wickets line']
    });
    const inn2Done = makeSummary({
      cycle: 10,
      innings: 2,
      stats: { team: 'Coastal Mavericks', runs: 146, wickets: 4, overs: '18.3' },
      highlights: ['Chase top scorer', 'Chase best over', 'Chase wickets']
    });
    const oldCycleInn2 = makeSummary({
      cycle: 9,
      innings: 2,
      stats: { team: 'Coastal Mavericks', runs: 120, wickets: 10, overs: '17.1' }
    });

    // Save after innings 1 ends and simulate reload via fakeStorage.
    writeLastCompletedSummary('demo', inn1Done, fakeStorage);
    const reloaded = readLastCompletedSummary('demo', fakeStorage);
    expect(reloaded).toEqual(inn1Done);
    expect(formatLastCompletedHeader(reloaded!)).toBe(
      'Cycle 10 · Innings 1 · Deccan Comets 145/6 (20.0 ov)'
    );

    // Older summary cannot overwrite; newer innings 2 replaces it.
    expect(shouldAcceptLastCompleted(reloaded, oldCycleInn2)).toBe(false);
    expect(shouldAcceptLastCompleted(reloaded, inn1Done)).toBe(false);
    expect(shouldAcceptLastCompleted(reloaded, inn2Done)).toBe(true);

    // Reload recovery: knows which completed innings to fetch when localStorage is empty.
    expect(getCompletedInningsToFetch(10, 1, 'live', null)).toBeNull();
    expect(getCompletedInningsToFetch(10, 1, 'innings_break', null)).toBe(1);
    expect(getCompletedInningsToFetch(10, 2, 'live', null)).toBe(1);
    expect(getCompletedInningsToFetch(10, 2, 'live', inn1Done)).toBeNull();
    expect(getCompletedInningsToFetch(10, 2, 'completed', inn1Done)).toBe(2);
    expect(getCompletedInningsToFetch(10, 2, 'completed', inn2Done)).toBeNull();
    // During next cycle innings 1, keeps previous cycle innings 2 visible.
    expect(getCompletedInningsToFetch(11, 1, 'live', inn2Done)).toBeNull();
  });

  it('fetches and replaces saved localStorage summary when it is older than the latest finished innings', () => {
    const store = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      }
    };

    const olderCycleSummary = makeSummary({
      cycle: 9,
      innings: 2,
      stats: { team: 'Coastal Mavericks', runs: 130, wickets: 8, overs: '20.0' },
      highlights: ['Old h1', 'Old h2', 'Old h3']
    });
    const newerInn1Summary = makeSummary({
      cycle: 10,
      innings: 1,
      stats: { team: 'Deccan Comets', runs: 155, wickets: 5, overs: '20.0' },
      highlights: ['New h1', 'New h2', 'New h3']
    });
    const newerInn2Summary = makeSummary({
      cycle: 10,
      innings: 2,
      stats: { team: 'Coastal Mavericks', runs: 156, wickets: 4, overs: '19.1' },
      highlights: ['Final h1', 'Final h2', 'Final h3']
    });

    // localStorage is NOT empty — it has cycle 9 innings 2.
    writeLastCompletedSummary('demo', olderCycleSummary, fakeStorage);
    const savedBefore = readLastCompletedSummary('demo', fakeStorage);
    expect(savedBefore).toEqual(olderCycleSummary);

    // Match is now in cycle 10 innings 2 (so cycle 10 innings 1 is the latest finished innings).
    expect(getCompletedInningsToFetch(10, 2, 'live', savedBefore)).toBe(1);
    expect(shouldAcceptLastCompleted(savedBefore, newerInn1Summary)).toBe(true);
    writeLastCompletedSummary('demo', newerInn1Summary, fakeStorage);
    expect(readLastCompletedSummary('demo', fakeStorage)).toEqual(newerInn1Summary);

    // Also works when cycle 10 innings 1 is saved and match completes (cycle 10 innings 2).
    expect(getCompletedInningsToFetch(10, 2, 'completed', newerInn1Summary)).toBe(2);
    expect(shouldAcceptLastCompleted(newerInn1Summary, newerInn2Summary)).toBe(true);
    writeLastCompletedSummary('demo', newerInn2Summary, fakeStorage);
    expect(readLastCompletedSummary('demo', fakeStorage)).toEqual(newerInn2Summary);

    // Also works during innings_break of cycle 10 when localStorage only has cycle 9.
    expect(getCompletedInningsToFetch(10, 1, 'innings_break', olderCycleSummary)).toBe(1);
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
