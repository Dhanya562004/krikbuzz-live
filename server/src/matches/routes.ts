import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { listMatches } from './store';

export function createMatchesRouter(pool: Pool): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const matches = await listMatches(pool);
      res.status(200).json({ matches });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
