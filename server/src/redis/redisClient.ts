import Redis from 'ioredis';
import { ChatRateLimiter, InMemoryChatRateLimiter } from '../chat/routes';
import { Broadcaster, InMemoryBroadcaster } from '../realtime/broadcaster';
import { RedisBroadcaster } from './redisBroadcaster';
import { RedisChatRateLimiter } from './redisRateLimiter';
import { AlwaysLeaderLock, RedisSimulatorLock, SimulatorLock } from './simLock';

export interface RealtimeAdapters {
  broadcaster: Broadcaster;
  chatRateLimiter: ChatRateLimiter;
  simulatorLock: SimulatorLock;
  mode: 'memory' | 'redis';
  close(): Promise<void>;
}

/**
 * Creates optional Redis pub/sub, distributed simulator lock, and shared rate limiter
 * ONLY when REDIS_URL is configured. Otherwise returns single-instance in-memory adapters.
 */
export async function createRealtimeAdapters(redisUrl: string): Promise<RealtimeAdapters> {
  if (!redisUrl) {
    return {
      broadcaster: new InMemoryBroadcaster(),
      chatRateLimiter: new InMemoryChatRateLimiter(),
      simulatorLock: new AlwaysLeaderLock(),
      mode: 'memory',
      close: async () => {}
    };
  }

  const opts = {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    connectTimeout: 3000,
    lazyConnect: true
  };

  const cmd = new Redis(redisUrl, opts);
  const sub = new Redis(redisUrl, opts);

  cmd.on('error', (err) => console.warn('[redis:cmd]', err.message));
  sub.on('error', (err) => console.warn('[redis:sub]', err.message));

  try {
    await Promise.all([cmd.connect(), sub.connect()]);
    console.log('[krikbuzz] Redis enabled (pub/sub, sim lock, chat rate limit)');

    const close = async () => {
      await Promise.allSettled([cmd.quit(), sub.quit()]);
    };

    return {
      broadcaster: new RedisBroadcaster(cmd, sub, close),
      chatRateLimiter: new RedisChatRateLimiter(cmd),
      simulatorLock: new RedisSimulatorLock(cmd),
      mode: 'redis',
      close
    };
  } catch (err) {
    console.warn(
      '[krikbuzz] Redis unavailable at startup, falling back to in-memory mode:',
      err instanceof Error ? err.message : err
    );
    cmd.disconnect();
    sub.disconnect();
    return {
      broadcaster: new InMemoryBroadcaster(),
      chatRateLimiter: new InMemoryChatRateLimiter(),
      simulatorLock: new AlwaysLeaderLock(),
      mode: 'memory',
      close: async () => {}
    };
  }
}
