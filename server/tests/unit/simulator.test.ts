import { afterEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import {
  DEFAULT_AUTO_RESUME_MS,
  generateNextBallDraft,
  MatchSimulator,
  rollDeliveryOutcome
} from '../../src/matches/simulator';
import { Ball, MatchSummary } from '../../src/types';

const demoMatch: MatchSummary = {
  id: 'demo',
  name: 'Deccan Comets vs Coastal Mavericks',
  status: 'live',
  teams: ['Deccan Comets', 'Coastal Mavericks'],
  teamA: 'Deccan Comets',
  teamB: 'Coastal Mavericks',
  oversLimit: 20,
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

describe('rollDeliveryOutcome', () => {
  it('marks wides and no-balls as illegal deliveries', () => {
    const wide = rollDeliveryOutcome(() => 0.92);
    expect(wide.legal).toBe(false);
    expect(wide.extraType).toBe('wide');
    expect(wide.extras).toBe(1);

    const noball = rollDeliveryOutcome(() => 0.95);
    expect(noball.legal).toBe(false);
    expect(noball.extraType).toBe('noball');
    expect(noball.extras).toBe(1);
  });

  it('produces wickets and boundaries within T20 range', () => {
    const four = rollDeliveryOutcome(() => 0.8);
    expect(four.legal).toBe(true);
    expect(four.runsBat).toBe(4);

    const six = rollDeliveryOutcome(() => 0.89);
    expect(six.legal).toBe(true);
    expect(six.runsBat).toBe(6);

    const wicket = rollDeliveryOutcome(() => 0.99);
    expect(wicket.legal).toBe(true);
    expect(wicket.wicket).toBe(true);
    expect(wicket.dismissal).toBeTruthy();
  });
});

describe('generateNextBallDraft', () => {
  it('keeps ballInOver unchanged on a wide delivery', () => {
    const existing = [makeBall(1, 0, 1)];
    const draft = generateNextBallDraft(existing, demoMatch, () => 0.92);
    expect(draft).not.toBeNull();
    expect(draft!.legal).toBe(false);
    expect(draft!.extraType).toBe('wide');
    expect(draft!.over).toBe(0);
    expect(draft!.ballInOver).toBe(1);
  });

  it('advances to over 1 after 6 legal balls (ignoring wides)', () => {
    const existing = [
      makeBall(1, 0, 1),
      makeBall(2, 0, 1, { legal: false, extraType: 'wide', extras: 1, totalRuns: 1 }),
      makeBall(3, 0, 2),
      makeBall(4, 0, 3),
      makeBall(5, 0, 4),
      makeBall(6, 0, 5),
      makeBall(7, 0, 6)
    ];
    const draft = generateNextBallDraft(existing, demoMatch, () => 0.1);
    expect(draft!.over).toBe(1);
    expect(draft!.ballInOver).toBe(1);
    expect(draft!.legal).toBe(true);
  });

  it('transitions to innings_break on the 10th wicket of innings 1', () => {
    const nineWickets = Array.from({ length: 9 }, (_, i) =>
      makeBall(i + 1, Math.floor(i / 6), (i % 6) + 1, { wicket: true, dismissal: 'bowled' })
    );
    const draft = generateNextBallDraft(nineWickets, demoMatch, () => 0.99);
    expect(draft!.wicket).toBe(true);
    expect(draft!.matchStatusAfter).toBe('innings_break');
  });

  it('returns null when innings 2 is already completed', () => {
    const shortMatch: MatchSummary = { ...demoMatch, oversLimit: 1 };
    const balls: Ball[] = [
      ...Array.from({ length: 6 }, (_, i) => makeBall(i + 1, 0, i + 1, { innings: 1, runsBat: 1, totalRuns: 1 })),
      makeBall(7, 0, 1, { innings: 2, runsBat: 4, totalRuns: 4 }),
      makeBall(8, 0, 2, { innings: 2, runsBat: 4, totalRuns: 4 })
    ];
    expect(generateNextBallDraft(balls, shortMatch, () => 0.1)).toBeNull();
  });
});

describe('MatchSimulator auto-resume safety', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('automatically restarts 5 minutes after stop(), cancels on manual start(), and skips on stop(false)', () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const fakePool = { query: vi.fn() } as unknown as Pool;
    const sim = new MatchSimulator(fakePool, 'demo', 3000, 6000);

    sim.start();
    expect(sim.isRunning()).toBe(true);

    // Default stop() schedules auto-resume after DEFAULT_AUTO_RESUME_MS (5 minutes).
    sim.stop();
    expect(sim.isRunning()).toBe(false);

    vi.advanceTimersByTime(DEFAULT_AUTO_RESUME_MS - 1);
    expect(sim.isRunning()).toBe(false);

    vi.advanceTimersByTime(1);
    expect(sim.isRunning()).toBe(true);

    // Manual start() cancels a pending auto-resume cleanly.
    sim.stop();
    expect(sim.isRunning()).toBe(false);
    sim.start();
    expect(sim.isRunning()).toBe(true);
    vi.advanceTimersByTime(DEFAULT_AUTO_RESUME_MS);
    expect(sim.isRunning()).toBe(true);

    // Shutdown path stop(false) does NOT schedule auto-resume.
    sim.stop(false);
    expect(sim.isRunning()).toBe(false);
    vi.advanceTimersByTime(DEFAULT_AUTO_RESUME_MS * 2);
    expect(sim.isRunning()).toBe(false);
  });
});
