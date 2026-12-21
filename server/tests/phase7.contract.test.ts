import dotenv from 'dotenv';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { MatchSimulator } from '../src/matches/simulator';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: dbUrl,
  JWT_SECRET: 'test-secret-key-for-phase7-vitest-123'
});

describe('Phase 7 summary endpoint & optional Redis mode', () => {
  let pool: Pool;
  let simulator: MatchSimulator;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    pool = createPool(config.databaseUrl);
    await applySchema(pool);
    await seedDemoMatch(pool);
    await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
    await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
      'demo',
      'live'
    ]);

    simulator = new MatchSimulator(pool, 'demo', 1000, 0);
    app = createApp({ pool, config, simulator });
  });

  afterAll(async () => {
    simulator?.stop();
    if (pool) {
      await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
      await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
        'demo',
        'live'
      ]);
      await pool.end();
    }
  });

  it('GET /api/matches/:id/summary validates matchId and innings parameter', async () => {
    const missing = await request(app).get('/api/matches/missing/summary');
    expect(missing.status).toBe(404);

    const badInn = await request(app).get('/api/matches/demo/summary?innings=3');
    expect(badInn.status).toBe(400);
    expect(badInn.body.error).toBe('INVALID_INNINGS');
  });

  it('returns exactly 3 grounded highlights from persisted PostgreSQL deliveries', async () => {
    await simulator.step(() => 0.8); // 4
    await simulator.step(() => 0.89); // 6
    await simulator.step(() => 0.99); // wicket

    const res = await request(app).get('/api/matches/demo/summary?innings=1');
    expect(res.status).toBe(200);
    expect(res.body.innings).toBe(1);
    expect(res.body.highlights).toHaveLength(3);
    expect(res.body.stats.runs).toBe(10);
    expect(res.body.stats.wickets).toBe(1);
    expect(res.body.stats.fours).toBe(1);
    expect(res.body.stats.sixes).toBe(1);
  });
});
