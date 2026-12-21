import { ChatRateLimiter, InMemoryChatRateLimiter } from '../chat/routes';
import { RateLimitResult } from '../security/rateLimit';

export interface RateLimitRedisLike {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

const SLIDING_WINDOW_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local maxReq = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, '-inf', now - windowMs)
local count = redis.call('ZCARD', key)
if count >= maxReq then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local oldestTs = tonumber(oldest[2]) or now
  local retryMs = math.max(1000, (oldestTs + windowMs) - now)
  return {0, math.ceil(retryMs / 1000)}
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)
return {1, 0}
`;

/**
 * Shared Redis sliding-window chat rate limiter (5 msgs / 10s per user).
 * Falls back to in-memory limiter if Redis errors.
 */
export class RedisChatRateLimiter implements ChatRateLimiter {
  private readonly redis: RateLimitRedisLike;
  private readonly fallback = new InMemoryChatRateLimiter();
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private seq = 0;

  constructor(
    redis: RateLimitRedisLike,
    maxRequests: number = 5,
    windowMs: number = 10_000
  ) {
    this.redis = redis;
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  async check(userId: string): Promise<RateLimitResult> {
    const now = Date.now();
    this.seq += 1;
    const member = `${now}-${this.seq}`;
    try {
      const res = (await this.redis.eval(
        SLIDING_WINDOW_SCRIPT,
        1,
        `krikbuzz:rl:chat:${userId}`,
        now,
        this.windowMs,
        this.maxRequests,
        member
      )) as [number, number];

      const allowed = Number(res?.[0]) === 1;
      const retryAfterSec = allowed ? 0 : Math.max(1, Number(res?.[1] ?? 1));
      return { allowed, retryAfterSec, remaining: allowed ? 1 : 0 };
    } catch (err) {
      console.warn(
        '[redisRateLimit] falling back to in-memory limiter:',
        err instanceof Error ? err.message : err
      );
      return this.fallback.check(userId);
    }
  }
}
