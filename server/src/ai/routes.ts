import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors';
import { getBallsForCycle, getMatchById } from '../matches/store';
import { answerMatchQuestion } from './ask';
import { CircuitBreaker, LlmClient } from './llmClient';
import { buildInningsSummary } from './summary';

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

export function createAiRouter(pool: Pool, llm: LlmClient | null): Router {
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
      const summary = await buildInningsSummary(
        cycleBalls,
        match,
        llm,
        requestedInnings,
        breaker
      );
      res.status(200).json(summary);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
