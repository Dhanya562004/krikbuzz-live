import { describe, expect, it } from 'vitest';
import { CircuitBreaker, LlmClient } from '../../src/ai/llmClient';
import {
  buildInningsSummary,
  computeInningsSummaryStats,
  formatOrdinal
} from '../../src/ai/summary';
import { InningsSummaryManager } from '../../src/ai/summaryCache';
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
    expect(withData.highlights[1]).toContain('1st over');
    expect(withData.highlights[2]).toContain('Varun Krishnan');
  });

  it('formats ordinal overs for humans without changing API overDisplay value', async () => {
    expect(formatOrdinal(1)).toBe('1st');
    expect(formatOrdinal(2)).toBe('2nd');
    expect(formatOrdinal(3)).toBe('3rd');
    expect(formatOrdinal(4)).toBe('4th');
    expect(formatOrdinal(7)).toBe('7th');
    expect(formatOrdinal(11)).toBe('11th');
    expect(formatOrdinal(12)).toBe('12th');
    expect(formatOrdinal(13)).toBe('13th');
    expect(formatOrdinal(21)).toBe('21st');

    // Over index 6 -> human-facing "7th over", while API field stats.bestOver.overDisplay stays 7.
    const over6Balls: Ball[] = [
      makeBall(10, 6, 1, { batter: 'Vikram Shetty', runsBat: 6, totalRuns: 6 }),
      makeBall(11, 6, 2, { batter: 'Vikram Shetty', runsBat: 6, totalRuns: 6 })
    ];
    const summary = await buildInningsSummary(over6Balls, demoMatch, null, 1);
    expect(summary.stats.bestOver).toEqual({ overDisplay: 7, runs: 12 });
    expect(summary.highlights[1]).toContain('7th over yielded 12 runs');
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

  it('caches finalized innings summary and runs at most 1 LLM call across concurrent calls', async () => {
    let llmCalls = 0;
    const countingLlm: LlmClient = {
      isConfigured: () => true,
      complete: async () => {
        llmCalls += 1;
        await new Promise((r) => setTimeout(r, 20));
        return JSON.stringify({
          highlights: [
            'Aarav Nair scored 10 runs off 2 balls.',
            '1st over was best with 10 runs.',
            'Varun Krishnan took 1 wicket for 1 run.'
          ]
        });
      }
    };

    const manager = new InningsSummaryManager();
    const build = () => buildInningsSummary(sampleBalls, demoMatch, countingLlm, 1, new CircuitBreaker());

    const [a, b, c] = await Promise.all([
      manager.getOrBuild('demo', 1, 1, true, build),
      manager.getOrBuild('demo', 1, 1, true, build),
      manager.getOrBuild('demo', 1, 1, true, build)
    ]);
    const d = await manager.getOrBuild('demo', 1, 1, true, build);

    expect(llmCalls).toBe(1);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(c).toEqual(d);
    expect(manager.getCached('demo', 1, 1)?.source).toBe('llm');
  });
});
