import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter } from '../../src/security/rateLimit';

describe('SlidingWindowLimiter', () => {
  it('allows up to maxRequests within window and blocks the next', () => {
    const limiter = new SlidingWindowLimiter(5, 10_000);
    const t0 = 1_000;

    for (let i = 0; i < 5; i++) {
      expect(limiter.check('user-1', t0 + i * 100).allowed).toBe(true);
    }

    const blocked = limiter.check('user-1', t0 + 1_000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThanOrEqual(1);
  });

  it('allows again after oldest request slides out of the window', () => {
    const limiter = new SlidingWindowLimiter(2, 10_000);
    expect(limiter.check('u', 0).allowed).toBe(true);
    expect(limiter.check('u', 5_000).allowed).toBe(true);
    expect(limiter.check('u', 6_000).allowed).toBe(false);
    expect(limiter.check('u', 10_001).allowed).toBe(true);
  });

  it('tracks users independently', () => {
    const limiter = new SlidingWindowLimiter(1, 10_000);
    expect(limiter.check('a', 0).allowed).toBe(true);
    expect(limiter.check('b', 0).allowed).toBe(true);
    expect(limiter.check('a', 100).allowed).toBe(false);
  });
});
