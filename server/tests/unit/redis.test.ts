import { EventEmitter } from 'events';
import { describe, expect, it } from 'vitest';
import { RedisBroadcaster } from '../../src/redis/redisBroadcaster';
import { createRealtimeAdapters } from '../../src/redis/redisClient';
import { RedisChatRateLimiter } from '../../src/redis/redisRateLimiter';
import { RedisSimulatorLock } from '../../src/redis/simLock';

class FakePubSub extends EventEmitter {
  public readonly published: Array<{ channel: string; message: string }> = [];
  public failPublish = false;

  async publish(channel: string, message: string): Promise<number> {
    if (this.failPublish) throw new Error('Redis connection down');
    this.published.push({ channel, message });
    this.emit('message', channel, message);
    return 1;
  }

  async subscribe(_channel: string): Promise<void> {}
  async unsubscribe(_channel: string): Promise<void> {}
}

describe('Redis adapters & multi-instance coordination', () => {
  it('uses in-memory adapters when REDIS_URL is blank', async () => {
    const adapters = await createRealtimeAdapters('');
    expect(adapters.mode).toBe('memory');
    expect(await adapters.simulatorLock.tryAcquire()).toBe(true);
    await adapters.close();
  });

  it('RedisBroadcaster routes pub/sub messages and falls back locally on publish error', async () => {
    const fake = new FakePubSub();
    const broadcaster = new RedisBroadcaster(fake, fake);
    const seen: string[] = [];
    broadcaster.subscribe('demo', (msg) => seen.push(msg));

    broadcaster.publish('demo', '{"type":"ball","seq":1}');
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['{"type":"ball","seq":1}']);

    fake.failPublish = true;
    broadcaster.publish('demo', '{"type":"ball","seq":2}');
    await new Promise((r) => setTimeout(r, 10));
    expect(seen).toEqual(['{"type":"ball","seq":1}', '{"type":"ball","seq":2}']);
  });

  it('RedisSimulatorLock enforces single leader, atomic renew, and safe release', async () => {
    let holder: string | null = null;
    const makeFakeRedis = () => ({
      async set(_key: string, value: string, _px: 'PX', _ttl: number, _nx: 'NX') {
        if (holder !== null) return null;
        holder = value;
        return 'OK' as const;
      },
      async eval(script: string, _numKeys: number, ...args: (string | number)[]) {
        // args = [KEYS[1], ARGV[1] (instanceId), ARGV[2] (ttlMs?)]
        const instanceId = String(args[1]);
        if (script.includes('pexpire')) {
          return holder === instanceId ? 1 : 0;
        }
        if (script.includes('del')) {
          if (holder === instanceId) {
            holder = null;
            return 1;
          }
          return 0;
        }
        return 0;
      }
    });

    const lockA = new RedisSimulatorLock(makeFakeRedis(), 'k', 10_000, 'inst-a');
    const lockB = new RedisSimulatorLock(makeFakeRedis(), 'k', 10_000, 'inst-b');

    expect(await lockA.tryAcquire()).toBe(true);
    expect(await lockB.tryAcquire()).toBe(false);
    expect(await lockA.renew()).toBe(true);
    expect(await lockB.renew()).toBe(false);

    // Instance B cannot release Instance A's lock
    await lockB.release();
    expect(holder).toBe('inst-a');

    // Once A releases, B can acquire leadership
    await lockA.release();
    expect(await lockB.tryAcquire()).toBe(true);
  });

  it('RedisChatRateLimiter falls back to in-memory limiter on Redis failure', async () => {
    const failingRedis = {
      async eval() {
        throw new Error('Redis timeout');
      }
    };
    const limiter = new RedisChatRateLimiter(failingRedis, 5, 10_000);
    for (let i = 0; i < 5; i++) {
      expect((await limiter.check('user-x')).allowed).toBe(true);
    }
    const sixth = await limiter.check('user-x');
    expect(sixth.allowed).toBe(false);
    expect(sixth.retryAfterSec).toBeGreaterThanOrEqual(1);
  });
});
