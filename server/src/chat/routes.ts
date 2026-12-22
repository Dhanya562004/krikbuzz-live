import { NextFunction, Request, Response, Router } from 'express';
import { Pool } from 'pg';
import { z } from 'zod';
import { LlmClient } from '../ai/llmClient';
import { createAuthMiddleware } from '../auth/middleware';
import { AppConfig } from '../config';
import { HttpError } from '../errors';
import { getMatchById } from '../matches/store';
import { Broadcaster } from '../realtime/broadcaster';
import { RateLimitResult, SlidingWindowLimiter } from '../security/rateLimit';
import { escapeHtml, moderateChatMessage } from './moderation';
import { getRecentChatMessages, insertChatMessage } from './store';

const ChatBodySchema = z.object({
  text: z
    .string()
    .transform((s) => s.trim())
    .pipe(
      z
        .string()
        .min(1, 'Message cannot be empty.')
        .max(300, 'Message must be 300 characters or fewer.')
    )
});

export interface ChatRateLimiter {
  check(userId: string): Promise<RateLimitResult> | RateLimitResult;
}

export class InMemoryChatRateLimiter implements ChatRateLimiter {
  private readonly limiter = new SlidingWindowLimiter(5, 10_000);

  check(userId: string): RateLimitResult {
    return this.limiter.check(userId);
  }
}

export interface ChatRouterDeps {
  pool: Pool;
  config: AppConfig;
  broadcaster: Broadcaster;
  llm: LlmClient | null;
  rateLimiter?: ChatRateLimiter;
}

export function createChatRouter({
  pool,
  config,
  broadcaster,
  llm,
  rateLimiter
}: ChatRouterDeps): Router {
  const router = Router({ mergeParams: true });
  const { requireAuth } = createAuthMiddleware(pool, config.jwtSecret);
  const allowedLimiter = rateLimiter ?? new InMemoryChatRateLimiter();
  // Separate looser cap on blocked attempts (20 / 10s) so abuse spam cannot flood the moderation LLM.
  const blockedLimiter = new SlidingWindowLimiter(20, 10_000);

  router.get('/:id/chat', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const matchId = String(req.params.id);
      const match = await getMatchById(pool, matchId);
      if (!match) {
        throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
      }
      const rawLimit = req.query.limit;
      const limit =
        typeof rawLimit === 'string' && /^\d+$/.test(rawLimit) ? Number(rawLimit) : 50;
      const messages = await getRecentChatMessages(pool, matchId, limit);
      res.status(200).json({ messages });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/:id/chat',
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const matchId = String(req.params.id);
        const match = await getMatchById(pool, matchId);
        if (!match) {
          throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${matchId}" was not found.`);
        }

        const { text } = ChatBodySchema.parse(req.body);
        const userId = req.user!.id;

        // 1. Check the looser blocked-attempt cap (20 / 10s) first so abuse spam cannot flood the LLM.
        const preBlocked = blockedLimiter.peek(userId);
        if (!preBlocked.allowed) {
          throw new HttpError(
            429,
            'RATE_LIMITED',
            `Too many blocked chat attempts. Try again in ${preBlocked.retryAfterSec}s.`,
            preBlocked.retryAfterSec
          );
        }

        // 2. Moderate raw text BEFORE storing, broadcasting, or consuming an allowed-message slot.
        const mod = await moderateChatMessage(text, llm, 3000);
        if (!mod.allowed) {
          blockedLimiter.check(userId);
          throw new HttpError(422, 'MODERATION_BLOCKED', mod.reason);
        }

        // 3. Only ALLOWED messages count toward the 5 messages / 10 seconds limit.
        const rate = await allowedLimiter.check(userId);
        if (!rate.allowed) {
          throw new HttpError(
            429,
            'RATE_LIMITED',
            `Slow down! You can send up to 5 messages every 10 seconds. Try again in ${rate.retryAfterSec}s.`,
            rate.retryAfterSec
          );
        }

        const safeText = escapeHtml(text);
        const message = await insertChatMessage(pool, {
          matchId,
          userId: req.user!.id,
          userName: req.user!.name,
          text: safeText
        });

        broadcaster.publish(
          matchId,
          JSON.stringify({
            type: 'chat',
            ...message
          })
        );

        res.status(201).json({ message });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
