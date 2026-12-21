import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware';
import { AppConfig } from '../config';
import { HttpError } from '../errors';
import { Scoreboard } from '../matches/scoreboard';
import { MatchSimulator } from '../matches/simulator';
import { getMatchById } from '../matches/store';
import { Broadcaster } from '../realtime/broadcaster';
import { Ball } from '../types';
import {
  getLeaderboard,
  getMyPredictions,
  scoreOverIfComplete,
  submitPrediction
} from './store';

const PredictionBodySchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0),
  bucket: z.enum(['0-5', '6-10', '11+'])
});

export function shouldScoreOverAfterBall(ball: Ball, scoreboard: Scoreboard): boolean {
  if (ball.legal && ball.ballInOver === 6) return true;
  if (ball.innings === 1 && scoreboard.innings1.completed) return true;
  if (ball.innings === 2 && scoreboard.status === 'completed') return true;
  return false;
}

/**
 * Triggers idempotent over scoring AFTER a ball commits and broadcasts leaderboard updates.
 * Never blocks the ball broadcast path.
 */
export function wirePredictionScoring(
  simulator: MatchSimulator,
  pool: Pool,
  broadcaster: Broadcaster
): () => void {
  return simulator.onBall((ball, scoreboard) => {
    if (!shouldScoreOverAfterBall(ball, scoreboard)) return;
    void (async () => {
      try {
        const result = await scoreOverIfComplete(
          pool,
          ball.matchId,
          ball.cycle,
          ball.innings,
          ball.over
        );
        if (!result.scored) return;
        const leaderboard = await getLeaderboard(pool, ball.matchId);
        broadcaster.publish(
          ball.matchId,
          JSON.stringify({
            type: 'leaderboard',
            matchId: ball.matchId,
            cycle: ball.cycle,
            innings: ball.innings,
            over: ball.over,
            runs: result.runs,
            bucket: result.bucket,
            leaderboard
          })
        );
      } catch (err) {
        console.error(
          '[predictions] scoring error:',
          err instanceof Error ? err.message : err
        );
      }
    })();
  });
}

export function createPredictionsRouter(pool: Pool, config: AppConfig): Router {
  const router = Router({ mergeParams: true });
  const { requireAuth } = createAuthMiddleware(pool, config.jwtSecret);

  router.post(
    '/:id/predictions',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const input = PredictionBodySchema.parse(req.body);
        const prediction = await submitPrediction(pool, {
          matchId,
          userId: req.user!.id,
          innings: input.innings,
          over: input.over,
          bucket: input.bucket
        });
        res.status(201).json({ prediction });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/:id/predictions/mine',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await getMatchById(pool, matchId);
        if (!match) {
          throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
        }
        const predictions = await getMyPredictions(pool, matchId, req.user!.id);
        res.status(200).json({ predictions });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get(
    '/:id/leaderboard',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await getMatchById(pool, matchId);
        if (!match) {
          throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
        }
        const leaderboard = await getLeaderboard(pool, matchId);
        res.status(200).json({ leaderboard });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
