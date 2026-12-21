import dotenv from 'dotenv';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { seedAdminUser } from '../src/auth/seed';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { MatchSimulator } from '../src/matches/simulator';
import { getMaxSeq } from '../src/matches/store';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: dbUrl,
  JWT_SECRET: 'test-secret-key-for-phase2-vitest-123',
  ADMIN_EMAIL: 'admin-p2@krikbuzz.live',
  ADMIN_PASSWORD: 'AdminTestPassword1!'
});

describe('Phase 2 contract & simulator tests', () => {
  let pool: Pool;
  let simulator: MatchSimulator;
  let app: ReturnType<typeof createApp>;
  let fanToken: string;
  let adminToken: string;
  const fanEmail = `fan-p2-${Date.now()}@example.com`;

  beforeAll(async () => {
    pool = createPool(config.databaseUrl);
    await applySchema(pool);
    await seedDemoMatch(pool);
    await seedAdminUser(pool, config);
    await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
    await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
      'demo',
      'live'
    ]);

    simulator = new MatchSimulator(pool, 'demo', 1000, 0);
    app = createApp({ pool, config, simulator });

    const fanRes = await request(app).post('/api/auth/signup').send({
      email: fanEmail,
      password: 'Password123!',
      name: 'Phase 2 Fan'
    });
    fanToken = fanRes.body.token;

    const adminRes = await request(app).post('/api/auth/login').send({
      email: config.adminEmail,
      password: config.adminPassword
    });
    adminToken = adminRes.body.token;
  });

  afterAll(async () => {
    if (simulator) simulator.stop();
    if (pool) {
      await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
      await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
        'demo',
        'live'
      ]);
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [[fanEmail, config.adminEmail]]);
      await pool.end();
    }
  });

  it('GET /api/matches/:id/balls validates since and unknown match', async () => {
    const bad = await request(app).get('/api/matches/demo/balls?since=abc');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('INVALID_SINCE');

    const neg = await request(app).get('/api/matches/demo/balls?since=-1');
    expect(neg.status).toBe(400);

    const missing = await request(app).get('/api/matches/nonexistent/balls');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('MATCH_NOT_FOUND');

    const empty = await request(app).get('/api/matches/demo/balls');
    expect(empty.status).toBe(200);
    expect(empty.body.balls).toEqual([]);
  });

  it('POST /api/matches/:id/simulate enforces 401/403 and validates action', async () => {
    const noAuth = await request(app).post('/api/matches/demo/simulate').send({ action: 'step' });
    expect(noAuth.status).toBe(401);

    const fan = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'step' });
    expect(fan.status).toBe(403);

    const badAction = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'explode' });
    expect(badAction.status).toBe(400);

    const unknown = await request(app)
      .post('/api/matches/nope/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(unknown.status).toBe(404);
  });

  it('persists balls with strictly increasing gapless seq and supports since replay', async () => {
    const seqs: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await request(app)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step' });
      expect(res.status).toBe(200);
      seqs.push(res.body.ball.seq);
    }
    expect(seqs).toEqual([1, 2, 3, 4]);

    const sinceRes = await request(app).get('/api/matches/demo/balls?since=2');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4]);

    const sbRes = await request(app).get('/api/matches/demo/scoreboard');
    expect(sbRes.status).toBe(200);
    expect(sbRes.body.scoreboard.lastSeq).toBe(4);
    expect(sbRes.body.scoreboard.cycle).toBe(1);
  });

  it('persists ball in Postgres BEFORE notifying listeners', async () => {
    let seenInDbDuringCallback = false;
    let pendingCheck: Promise<void> = Promise.resolve();
    const unsubscribe = simulator.onBall((ball) => {
      pendingCheck = pool
        .query('SELECT seq FROM balls WHERE match_id = $1 AND seq = $2', ['demo', ball.seq])
        .then((r) => {
          seenInDbDuringCallback = r.rowCount === 1;
        });
    });

    const res = await simulator.step(() => 0.5);
    unsubscribe();
    await pendingCheck;

    expect(res).not.toBeNull();
    expect(seenInDbDuringCallback).toBe(true);
  });

  it('resumes safely after restart without resetting seq', async () => {
    const beforeSeq = await getMaxSeq(pool, 'demo');
    const restartedSimulator = new MatchSimulator(pool, 'demo', 1000, 0);
    const next = await restartedSimulator.step(() => 0.92); // wide
    expect(next).not.toBeNull();
    expect(next!.ball.seq).toBe(beforeSeq + 1);
    expect(next!.ball.legal).toBe(false);
    expect(next!.ball.extraType).toBe('wide');
  });

  it('reset starts a new cycle while seq keeps increasing forever', async () => {
    const beforeSeq = await getMaxSeq(pool, 'demo');
    const resetRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'reset' });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.match.currentCycle).toBe(2);

    const sbAfterReset = await request(app).get('/api/matches/demo/scoreboard');
    expect(sbAfterReset.status).toBe(200);
    expect(sbAfterReset.body.scoreboard.cycle).toBe(2);
    expect(sbAfterReset.body.scoreboard.runs).toBe(0);
    expect(sbAfterReset.body.scoreboard.overs).toBe('0.0');

    const stepRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.ball.cycle).toBe(2);
    expect(stepRes.body.ball.seq).toBe(beforeSeq + 1);
  });
});
