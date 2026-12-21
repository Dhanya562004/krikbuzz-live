import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { createAuthMiddleware } from '../auth/middleware';
import { AppConfig } from '../config';
import { HttpError } from '../errors';
import { computeScoreboard } from './scoreboard';
import { MatchSimulator } from './simulator';
import { getBallsForCycle, getBallsSince, getMatchById, listMatches } from './store';

const SimulateBodySchema = z.object({
  action: z.enum(['start', 'stop', 'reset', 'step'])
});

function parseSinceParam(raw: unknown): number {
  if (raw === undefined) return 0;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new HttpError(400, 'INVALID_SINCE', 'Query parameter "since" must be a non-negative integer.');
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new HttpError(400, 'INVALID_SINCE', 'Query parameter "since" must be a non-negative integer.');
  }
  return value;
}

export function createMatchesRouter(
  pool: Pool,
  config: AppConfig,
  simulator: MatchSimulator
): Router {
  const router = Router();
  const { requireAuth, requireAdmin } = createAuthMiddleware(pool, config.jwtSecret);

  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const matches = await listMatches(pool);
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/balls', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const since = parseSinceParam(req.query.since);
      const match = await getMatchById(pool, matchId);
      if (!match) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
      }
      const balls = await getBallsSince(pool, matchId, since);
      res.status(200).json({ balls });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/scoreboard', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await getMatchById(pool, matchId);
      if (!match) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
      }
      const cycleBalls = await getBallsForCycle(pool, matchId, match.currentCycle);
      const scoreboard = computeScoreboard(cycleBalls, {
        teamA: match.teamA,
        teamB: match.teamB,
        oversLimit: match.oversLimit,
        cycle: match.currentCycle
      });
      res.status(200).json({ match, scoreboard });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/simulate',
    requireAuth,
    requireAdmin,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await getMatchById(pool, matchId);
        if (!match) {
          throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
        }
        if (matchId !== 'demo') {
          throw new HttpError(400, 'SIMULATOR_UNSUPPORTED', 'Only the "demo" match has a simulator.');
        }

        const { action } = SimulateBodySchema.parse(req.body);

        if (action === 'start') {
          simulator.start();
          res.status(200).json({ action, status: await simulator.getStatus() });
          return;
        }
        if (action === 'stop') {
          simulator.stop();
          res.status(200).json({ action, status: await simulator.getStatus() });
          return;
        }
        if (action === 'reset') {
          const updatedMatch = await simulator.reset();
          res.status(200).json({ action, match: updatedMatch, status: await simulator.getStatus() });
          return;
        }

        const stepped = await simulator.step();
        if (!stepped) {
          throw new HttpError(409, 'SIMULATOR_BUSY', 'Simulator is already processing a ball.');
        }
        res.status(200).json({ action, ball: stepped.ball, scoreboard: stepped.scoreboard });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
