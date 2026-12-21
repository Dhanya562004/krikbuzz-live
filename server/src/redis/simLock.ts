import crypto from 'crypto';

export interface LockRedisLike {
  set(key: string, value: string, pxMode: 'PX', ttlMs: number, nxMode: 'NX'): Promise<'OK' | null>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export interface SimulatorLock {
  tryAcquire(): Promise<boolean>;
  renew(): Promise<boolean>;
  release(): Promise<void>;
  isLeader(): boolean;
}

/**
 * Default single-instance lock: always owns the simulator when REDIS_URL is unset.
 */
export class AlwaysLeaderLock implements SimulatorLock {
  async tryAcquire(): Promise<boolean> {
    return true;
  }
  async renew(): Promise<boolean> {
    return true;
  }
  async release(): Promise<void> {
    // Nothing to release in single-instance mode
  }
  isLeader(): boolean {
    return true;
  }
}

const RENEW_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("pexpire", KEYS[1], ARGV[2])
else
  return 0
end
`;

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`;

/**
 * Distributed Redis lock with TTL + atomic Lua renew/release.
 * Ensures only one instance emits simulator balls when scaled horizontally.
 */
export class RedisSimulatorLock implements SimulatorLock {
  private readonly redis: LockRedisLike;
  private readonly key: string;
  private readonly ttlMs: number;
  private readonly instanceId: string;
  private leader = false;

  constructor(
    redis: LockRedisLike,
    key: string = 'krikbuzz:sim:leader',
    ttlMs: number = 10_000,
    instanceId: string = crypto.randomUUID()
  ) {
    this.redis = redis;
    this.key = key;
    this.ttlMs = ttlMs;
    this.instanceId = instanceId;
  }

  isLeader(): boolean {
    return this.leader;
  }

  async tryAcquire(): Promise<boolean> {
    try {
      const res = await this.redis.set(this.key, this.instanceId, 'PX', this.ttlMs, 'NX');
      this.leader = res === 'OK';
      return this.leader;
    } catch (err) {
      console.warn('[simLock] Redis acquire failed:', err instanceof Error ? err.message : err);
      this.leader = false;
      return false;
    }
  }

  async renew(): Promise<boolean> {
    if (!this.leader) return this.tryAcquire();
    try {
      const res = await this.redis.eval(RENEW_SCRIPT, 1, this.key, this.instanceId, this.ttlMs);
      this.leader = Number(res) === 1;
      return this.leader;
    } catch (err) {
      console.warn('[simLock] Redis renew failed:', err instanceof Error ? err.message : err);
      this.leader = false;
      return false;
    }
  }

  async release(): Promise<void> {
    if (!this.leader) return;
    try {
      await this.redis.eval(RELEASE_SCRIPT, 1, this.key, this.instanceId);
    } catch (err) {
      console.warn('[simLock] Redis release failed:', err instanceof Error ? err.message : err);
    } finally {
      this.leader = false;
    }
  }
}
