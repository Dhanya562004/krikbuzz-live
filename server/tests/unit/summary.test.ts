import { describe, expect, it } from 'vitest';
import { CircuitBreaker, LlmClient } from '../../src/ai/llmClient';
import { buildInningsSummary, computeInningsSummaryStats } from '../../src/ai/summary';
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

describe('innings summary grounding', () => {
  const sampleBalls: Ball[] = [
    makeBall(1, 0, 1, { batter: 'Aarav Nair', runsBat: 4, totalRuns: 4 }),
    makeBall(2, 0, 2, { batter: 'Aarav Nair', runsBat: 6, totalRuns: 6 }),
    makeBall(3, 1, 1, { batter: 'Rohan Kulkarni', bowler: 'Varun Krishnan', runsBat: 1, totalRuns: 1 }),
    makeBall(4, 1, 2, { batter: 'Rohan Kulkarni', bowler: 'Varun Krishnan', wicket: true, dismissal: 'bowled' })
  ];

  it('computes accurate top scorer, best over, and key wickets', () => {
    const stats = computeInningsSummaryStats(sampleBalls, demoMatch, 1);
    expect(stats.topScorer).toEqual({ batter: 'Aarav Nair', runs: 10, balls: 2 });
    expect(stats.bestOver).toEqual({ overDisplay: 1, runs: 10 });
    expect(stats.topBowler).toEqual({ bowler: 'Varun Krishnan', wickets: 1, runs: 1 });
    expect(stats.totalWickets).toBe(1);
    expect(stats.fours).toBe(1);
    expect(stats.sixes).toBe(1);
  });

  it('returns exactly 3 deterministic highlights when empty or LLM unconfigured', async () => {
    const empty = await buildInningsSummary([], demoMatch, null);
    expect(empty.highlights).toHaveLength(3);
    expect(empty.source).toBe('template');

    const withData = await buildInningsSummary(sampleBalls, demoMatch, null);
    expect(withData.highlights).toHaveLength(3);
    expect(withData.highlights[0]).toContain('Aarav Nair');
    expect(withData.highlights[1]).toContain('Over 1');
    expect(withData.highlights[2]).toContain('Varun Krishnan');
  });

  it('rejects hallucinated numbers from LLM and falls back to template', async () => {
    const badLlm: LlmClient = {
      isConfigured: () => true,
      complete: async () =>
        JSON.stringify({
          highlights: [
            'Aarav Nair smashed 200 runs.',
            'Over 1 produced 10 runs.',
            'Varun Krishnan took 1 wicket.'
          ]
        })
    };
    const res = await buildInningsSummary(sampleBalls, demoMatch, badLlm, 1, new CircuitBreaker());
    expect(res.source).toBe('template');
    expect(res.highlights.join(' ')).not.toContain('200');
  });

  it('accepts grounded LLM summary with exactly 3 highlights', async () => {
    const goodLlm: LlmClient = {
      isConfigured: () => true,
      complete: async () =>
        JSON.stringify({
          highlights: [
            'Aarav Nair leads with 10 runs off 2 balls.',
            'Over 1 was the biggest over with 10 runs.',
            'Varun Krishnan took 1 wicket for 1 run.'
          ]
        })
    };
    const res = await buildInningsSummary(sampleBalls, demoMatch, goodLlm, 1, new CircuitBreaker());
    expect(res.source).toBe('llm');
    expect(res.highlights).toHaveLength(3);
  });
});
