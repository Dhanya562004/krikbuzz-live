import { NextFunction, Request, Response } from 'express';
import { Pool } from 'pg';
import { HttpError } from '../errors';
import { PublicUser } from '../types';
import { verifyToken } from './jwt';

declare global {
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

export function createAuthMiddleware(pool: Pool, jwtSecret: string) {
  async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
    try {
      const header = req.headers.authorization;
      if (!header || !header.startsWith('Bearer ')) {
        throw new HttpError(401, 'UNAUTHORIZED', 'Authentication token is required.');
      }

      const token = header.slice('Bearer '.length).trim();
      if (!token) {
        throw new HttpError(401, 'UNAUTHORIZED', 'Authentication token is required.');
      }

      let payload;
      try {
        payload = verifyToken(token, jwtSecret);
      } catch {
        throw new HttpError(401, 'INVALID_TOKEN', 'Invalid or expired authentication token.');
      }

      const result = await pool.query(
        'SELECT id, email, name, role, created_at FROM users WHERE id = $1',
        [payload.sub]
      );
      if (result.rowCount === 0) {
        throw new HttpError(401, 'UNAUTHORIZED', 'Account no longer exists.');
      }

      const row = result.rows[0];
      req.user = {
        id: row.id,
        email: row.email,
        name: row.name,
        role: row.role,
        createdAt: new Date(row.created_at).toISOString()
      };
      next();
    } catch (err) {
      next(err);
    }
  }

  function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
    if (!req.user) {
      next(new HttpError(401, 'UNAUTHORIZED', 'Authentication token is required.'));
      return;
    }
    if (req.user.role !== 'admin') {
      next(new HttpError(403, 'FORBIDDEN', 'Admin access is required for this action.'));
      return;
    }
    next();
  }

  return { requireAuth, requireAdmin };
}
