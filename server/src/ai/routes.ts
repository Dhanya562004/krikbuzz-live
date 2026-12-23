import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors';
import { computeScoreboard } from '../matches/scoreboard';
import { getBallsForCycle, getMatchById } from '../matches/store';
import { answerMatchQuestion } from './ask';
import { CircuitBreaker, LlmClient } from './llmClient';
import { buildInningsSummary } from './summary';
import { InningsSummaryManager } from './summaryCache';

const AskBodySchema = z.object({
  question: z
    .string()
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(1, 'Question is required.')
        .max(300, 'Question must be 300 characters or fewer.')
    )
});

export function createAiRouter(
  pool: Pool,
  llm: LlmClient | null,
  summaryManager: InningsSummaryManager = new InningsSummaryManager()
): Router {
  const router = Router({ mergeParams: true });
  const breaker = new CircuitBreaker(5, 60_000);

  router.post('/:id/ask', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const { question } = AskBodySchema.parse(req.body);
      const match = await getMatchById(pool, matchId);
      if (!match) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
      }

      const { answer } = await answerMatchQuestion(pool, matchId, question, llm, breaker);
      // Always 200 for grounded answers AND refusals.
      res.status(200).json({ answer });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/summary', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await getMatchById(pool, matchId);
      if (!match) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
      }

      let requestedInnings: 1 | 2 | undefined;
      if (req.query.innings !== undefined) {
        if (req.query.innings !== '1' && req.query.innings !== '2') {
          throw new HttpError(400, 'INVALID_INNINGS', 'Query parameter "innings" must be 1 or 2.');
        }
        requestedInnings = req.query.innings === '2' ? 2 : 1;
      }

      const cycleBalls = await getBallsForCycle(pool, matchId, match.currentCycle);
      const sb = computeScoreboard(cycleBalls, {
        teamA: match.teamA,
        teamB: match.teamB,
        oversLimit: match.oversLimit,
        cycle: match.currentCycle
      });
      const hasInn2Balls = cycleBalls.some(
        (b) => b.cycle === match.currentCycle && b.innings === 2
      );
      const targetInnings: 1 | 2 = requestedInnings ?? (hasInn2Balls ? 2 : 1);
      const isFinalized =
        targetInnings === 1 ? sb.innings1.completed : sb.status === 'completed';

      const summary = await summaryManager.getOrBuild(
        matchId,
        match.currentCycle,
        targetInnings,
        isFinalized,
        () => buildInningsSummary(cycleBalls, match, llm, targetInnings, breaker)
      );
      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
