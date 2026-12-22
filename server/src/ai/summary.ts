import { z } from 'zod';
import { computeScoreboard } from '../matches/scoreboard';
import { Ball, MatchSummary } from '../types';
import { CircuitBreaker, LlmBudgetError, LlmClient } from './llmClient';
import { allNumbersGrounded } from './verify';

export interface InningsSummaryStats {
  innings: 1 | 2;
  team: string;
  runs: number;
  wickets: number;
  overs: string;
  topScorer: { batter: string; runs: number; balls: number } | null;
  bestOver: { overDisplay: number; runs: number } | null;
  topBowler: { bowler: string; wickets: number; runs: number } | null;
  totalWickets: number;
  fours: number;
  sixes: number;
}

export interface InningsSummaryResult {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  highlights: [string, string, string];
  stats: InningsSummaryStats;
  source: 'llm' | 'template';
}

const LlmSummarySchema = z.object({
  highlights: z.tuple([z.string().min(1).max(200), z.string().min(1).max(200), z.string().min(1).max(200)])
});

export function computeInningsSummaryStats(
  cycleBalls: Ball[],
  match: MatchSummary,
  requestedInnings?: 1 | 2
): InningsSummaryStats {
  const sb = computeScoreboard(cycleBalls, {
    teamA: match.teamA,
    teamB: match.teamB,
    oversLimit: match.oversLimit,
    cycle: match.currentCycle
  });
  const hasInn2Balls = cycleBalls.some(
    (b) => b.cycle === match.currentCycle && b.innings === 2
  );
  // During innings_break (innings 2 has 0 balls), default summary to completed innings 1.
  const defaultInnings: 1 | 2 = hasInn2Balls ? 2 : 1;
  const innings: 1 | 2 = requestedInnings ?? defaultInnings;
  const innScore = innings === 2 && sb.innings2 ? sb.innings2 : sb.innings1;
  const innBalls = cycleBalls.filter((b) => b.cycle === match.currentCycle && b.innings === innings);

  const batMap = new Map<string, { runs: number; balls: number }>();
  const bowlMap = new Map<string, { wickets: number; runs: number }>();

  for (const b of innBalls) {
    const bat = batMap.get(b.batter) ?? { runs: 0, balls: 0 };
    bat.runs += b.runsBat;
    if (b.legal) bat.balls += 1;
    batMap.set(b.batter, bat);

    const bowl = bowlMap.get(b.bowler) ?? { wickets: 0, runs: 0 };
    bowl.runs += b.totalRuns;
    if (b.wicket) bowl.wickets += 1;
    bowlMap.set(b.bowler, bowl);
  }

  let topScorer: InningsSummaryStats['topScorer'] = null;
  for (const [batter, s] of batMap) {
    if (!topScorer || s.runs > topScorer.runs || (s.runs === topScorer.runs && s.balls < topScorer.balls)) {
      topScorer = { batter, runs: s.runs, balls: s.balls };
    }
  }

  let bestOver: InningsSummaryStats['bestOver'] = null;
  for (const [overIdxStr, runs] of Object.entries(innScore.overRuns)) {
    const overIdx = Number(overIdxStr);
    if (!bestOver || runs > bestOver.runs) {
      bestOver = { overDisplay: overIdx + 1, runs };
    }
  }

  let topBowler: InningsSummaryStats['topBowler'] = null;
  for (const [bowler, s] of bowlMap) {
    if (s.wickets === 0) continue;
    if (!topBowler || s.wickets > topBowler.wickets || (s.wickets === topBowler.wickets && s.runs < topBowler.runs)) {
      topBowler = { bowler, wickets: s.wickets, runs: s.runs };
    }
  }

  return {
    innings,
    team: innings === 1 ? match.teamA : match.teamB,
    runs: innScore.runs,
    wickets: innScore.wickets,
    overs: innScore.overs,
    topScorer,
    bestOver,
    topBowler,
    totalWickets: innScore.wickets,
    fours: innScore.fours,
    sixes: innScore.sixes
  };
}

export function formatOrdinal(n: number): string {
  const abs = Math.abs(Math.floor(n));
  const mod100 = abs % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (abs % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function buildTemplateHighlights(stats: InningsSummaryStats): [string, string, string] {
  const h1 = stats.topScorer
    ? `Top scorer: ${stats.topScorer.batter} with ${stats.topScorer.runs} runs off ${stats.topScorer.balls} balls.`
    : `No batter has faced a ball yet in innings ${stats.innings} (0 runs).`;

  const h2 = stats.bestOver
    ? `Best over: ${formatOrdinal(stats.bestOver.overDisplay)} over yielded ${stats.bestOver.runs} runs (${stats.fours} fours, ${stats.sixes} sixes total).`
    : `No overs bowled yet in innings ${stats.innings} (0 overs).`;

  const h3 = stats.topBowler
    ? `Key wickets: ${stats.totalWickets} fell, led by ${stats.topBowler.bowler} (${stats.topBowler.wickets} for ${stats.topBowler.runs}).`
    : `Key wickets: ${stats.totalWickets} wickets have fallen so far in innings ${stats.innings}.`;

  return [h1, h2, h3];
}

function extractJson(raw: string): string {
  const trimmed = raw.trim();
  const s = trimmed.indexOf('{');
  const e = trimmed.lastIndexOf('}');
  return s >= 0 && e > s ? trimmed.slice(s, e + 1) : trimmed;
}

export async function buildInningsSummary(
  cycleBalls: Ball[],
  match: MatchSummary,
  llm: LlmClient | null,
  requestedInnings?: 1 | 2,
  breaker: CircuitBreaker = new CircuitBreaker(5, 60_000)
): Promise<InningsSummaryResult> {
  const stats = computeInningsSummaryStats(cycleBalls, match, requestedInnings);
  const template = buildTemplateHighlights(stats);

  if (
    !llm ||
    !llm.isConfigured() ||
    breaker.isOpen() ||
    cycleBalls.length === 0 ||
    (llm.canCall && !llm.canCall('high'))
  ) {
    return {
      matchId: match.id,
      cycle: match.currentCycle,
      innings: stats.innings,
      highlights: template,
      stats,
      source: 'template'
    };
  }

  try {
    const raw = await llm.complete({
      temperature: 0,
      timeoutMs: 4000,
      maxTokens: 600,
      jsonMode: true,
      priority: 'high',
      messages: [
        {
          role: 'system',
          content:
            'Write EXACTLY 3 concise cricket innings highlights (top scorer, best over using ordinal wording like "7th over", key wickets) using ONLY the provided JSON stats. Every number must appear in the JSON stats. Return ONLY JSON: {"highlights":["...","...","..."]}'
        },
        {
          role: 'user',
          content: JSON.stringify(stats)
        }
      ]
    });

    const parsed = LlmSummarySchema.parse(JSON.parse(extractJson(raw)));
    const allGrounded = parsed.highlights.every((line) => allNumbersGrounded(line, stats));
    if (!allGrounded) {
      return {
        matchId: match.id,
        cycle: match.currentCycle,
        innings: stats.innings,
        highlights: template,
        stats,
        source: 'template'
      };
    }

    breaker.recordSuccess();
    return {
      matchId: match.id,
      cycle: match.currentCycle,
      innings: stats.innings,
      highlights: parsed.highlights,
      stats,
      source: 'llm'
    };
  } catch (err) {
    if (!(err instanceof LlmBudgetError)) {
      breaker.recordFailure();
    }
    return {
      matchId: match.id,
      cycle: match.currentCycle,
      innings: stats.innings,
      highlights: template,
      stats,
      source: 'template'
    };
  }
}
