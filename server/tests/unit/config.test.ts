import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config';

describe('loadConfig', () => {
  it('refuses to start in production without JWT_SECRET', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        DATABASE_URL: 'postgres://localhost/db'
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('refuses short JWT_SECRET in production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        JWT_SECRET: 'short'
      })
    ).toThrow(/JWT_SECRET/);
  });

  it('accepts a valid production config', () => {
    const cfg = loadConfig({
      NODE_ENV: 'production',
      JWT_SECRET: 'a-very-long-production-secret-1234',
      PORT: '8080'
    });
    expect(cfg.port).toBe(8080);
    expect(cfg.nodeEnv).toBe('production');
  });

  it('defaults BALL_INTERVAL_MS to 3000', () => {
    const cfg = loadConfig({});
    expect(cfg.ballIntervalMs).toBe(3000);
  });
});
