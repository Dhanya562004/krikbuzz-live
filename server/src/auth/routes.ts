import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { AppConfig } from '../config';
import { HttpError } from '../errors';
import { createIpRateLimitMiddleware, SlidingWindowLimiter } from '../security/rateLimit';
import { PublicUser } from '../types';
import { signToken } from './jwt';

const SignupSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address.'),
  password: z.string().min(8, 'Password must be at least 8 characters long.').max(128),
  name: z.string().trim().min(1, 'Name is required.').max(80)
});

const LoginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Please provide a valid email address.'),
  password: z.string().min(1, 'Password is required.').max(128)
});

const INVALID_CREDENTIALS_MSG = 'Invalid email or password.';

function toPublicUser(row: Record<string, unknown>): PublicUser {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: row.role === 'admin' ? 'admin' : 'fan',
    createdAt: new Date(String(row.created_at)).toISOString()
  };
}

export function createAuthRouter(pool: Pool, config: AppConfig): Router {
  const router = Router();
  const limiter = new SlidingWindowLimiter(
    config.nodeEnv === 'test' ? 200 : 20,
    15 * 60 * 1000
  );
  const authRateLimit = createIpRateLimitMiddleware(
    limiter,
    'Too many auth attempts. Please wait and try again.'
  );

  router.post('/signup', authRateLimit, async (req: Request, res: Response, next: NextFunction) => {
    try {
      // Zod strips unknown fields, so any supplied "role" is always ignored.
      const input = SignupSchema.parse(req.body);
      const passwordHash = await bcrypt.hash(input.password, 10);
      const userId = crypto.randomUUID();

      let row: Record<string, unknown>;
      try {
        const result = await pool.query(
          `INSERT INTO users (id, email, name, password_hash, role)
           VALUES ($1, $2, $3, $4, 'fan')
           RETURNING id, email, name, role, created_at`,
          [userId, input.email, input.name, passwordHash]
        );
        row = result.rows[0];
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr?.code === '23505') {
          throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
        }
        throw err;
      }

      const user = toPublicUser(row);
      const token = signToken(
        { sub: user.id, role: user.role, email: user.email },
        config.jwtSecret,
        config.jwtExpiresIn
      );
      res.status(201).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authRateLimit, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = LoginSchema.parse(req.body);
      const result = await pool.query(
        'SELECT id, email, name, role, password_hash, created_at FROM users WHERE email = $1',
        [input.email]
      );

      if (result.rowCount === 0) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS_MSG);
      }

      const row = result.rows[0];
      const ok = await bcrypt.compare(input.password, String(row.password_hash));
      if (!ok) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', INVALID_CREDENTIALS_MSG);
      }

      const user = toPublicUser(row);
      const token = signToken(
        { sub: user.id, role: user.role, email: user.email },
        config.jwtSecret,
        config.jwtExpiresIn
      );
      res.status(200).json({ token, user });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
