import dotenv from 'dotenv';
import http from 'http';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { MatchSimulator } from '../src/matches/simulator';
import { startNewCycle } from '../src/matches/store';
import { wirePredictionScoring } from '../src/predictions/routes';
import { scoreOverIfComplete } from '../src/predictions/store';
import { InMemoryBroadcaster } from '../src/realtime/broadcaster';
import { MatchWsHub, wireSimulatorToBroadcaster } from '../src/realtime/wsHub';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: dbUrl,
  JWT_SECRET: 'test-secret-key-for-phase4-vitest-123'
});

async function signupUser(app: ReturnType<typeof createApp>, name: string, email: string) {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'Password123!'
  });
  return { token: res.body.token as string, id: res.body.user.id as string };
}

describe('Phase 4 predictions, locking, scoring & live leaderboard', () => {
  let pool: Pool;
  let simulator: MatchSimulator;
  let broadcaster: InMemoryBroadcaster;
  let server: http.Server;
  let wsHub: MatchWsHub;
  let app: ReturnType<typeof createApp>;
  let wsPort: number;

  const stamp = Date.now();
  const emails = [
    `p4-a-${stamp}@example.com`,
    `p4-b-${stamp}@example.com`,
    `p4-c-${stamp}@example.com`
  ];
  let fanA: { token: string; id: string };
  let fanB: { token: string; id: string };
  let fanC: { token: string; id: string };

  beforeAll(async () => {
    pool = createPool(config.databaseUrl);
    await applySchema(pool);
    await seedDemoMatch(pool);
    await pool.query('DELETE FROM predictions WHERE match_id = $1', ['demo']);
    await pool.query('DELETE FROM over_results WHERE match_id = $1', ['demo']);
    await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
    await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
      'demo',
      'live'
    ]);

    simulator = new MatchSimulator(pool, 'demo', 1000, 0);
    broadcaster = new InMemoryBroadcaster();
    wireSimulatorToBroadcaster(simulator, broadcaster);
    wirePredictionScoring(simulator, pool, broadcaster);

    app = createApp({ pool, config, simulator });
    server = http.createServer(app);
    wsHub = new MatchWsHub(server, pool, broadcaster);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    wsPort = typeof addr === 'object' && addr ? addr.port : 0;

    fanA = await signupUser(app, 'Alice', emails[0]);
    fanB = await signupUser(app, 'Bob', emails[1]);
    fanC = await signupUser(app, 'Cara', emails[2]);
  });

  afterAll(async () => {
    simulator?.stop();
    await wsHub?.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (pool) {
      await pool.query('DELETE FROM predictions WHERE match_id = $1', ['demo']);
      await pool.query('DELETE FROM over_results WHERE match_id = $1', ['demo']);
      await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
      await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
        'demo',
        'live'
      ]);
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [emails]);
      await pool.end();
    }
  });

  it('rejects unauthenticated, invalid, and unknown-match submissions', async () => {
    const noAuth = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(noAuth.status).toBe(401);

    const badBucket = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 0, bucket: '1-3' });
    expect(badBucket.status).toBe(400);

    const unknownMatch = await request(app)
      .post('/api/matches/missing/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(unknownMatch.status).toBe(404);
  });

  it('rejects non-next overs with NOT_NEXT_OVER', async () => {
    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 2, bucket: '6-10' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('NOT_NEXT_OVER');
  });

  it('prevents duplicate predictions including concurrent race requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${fanA.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' })
      )
    );

    const created = results.filter((r) => r.status === 201);
    const duplicates = results.filter(
      (r) => r.status === 409 && r.body.error === 'DUPLICATE_PREDICTION'
    );
    expect(created).toHaveLength(1);
    expect(duplicates).toHaveLength(4);
  });

  it('locks predictions immediately when the first ball of the over is bowled', async () => {
    // Emit ball 1 of over 0
    await simulator.step(() => 0.4); // 1 run

    // Bob tries to predict over 0 after ball 1 -> OVER_LOCKED
    const late = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('OVER_LOCKED');

    // Over 1 (the next over) is now open for all 3 fans!
    const pA = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    const pB = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanB.token}`)
      .send({ innings: 1, over: 1, bucket: '0-5' });
    const pC = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanC.token}`)
      .send({ innings: 1, over: 1, bucket: '11+' });

    expect(pA.status).toBe(201);
    expect(pB.status).toBe(201);
    expect(pC.status).toBe(201);
  });

  it('scores completed over idempotently (incl. extras), ranks leaderboard, and broadcasts WS update', async () => {
    // Finish over 0 (5 more legal dot balls)
    for (let i = 0; i < 5; i++) {
      await simulator.step(() => 0.1);
    }

    // Listen for the live WS leaderboard message when over 1 completes
    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws?matchId=demo&since=999`);
    const wsLeaderboard = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No leaderboard WS message received')), 4000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === 'leaderboard' && msg.over === 1) {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    await new Promise<void>((resolve) => ws.once('open', resolve));

    // Bowl over 1 to total 7 runs (bucket "6-10"): 1 wide (+1) + 6 legal singles (+6) = 7
    await simulator.step(() => 0.92); // wide (+1)
    for (let i = 0; i < 6; i++) {
      await simulator.step(() => 0.4); // 1 run each
    }

    const msg = await wsLeaderboard;
    ws.close();
    expect(msg.runs).toBe(7);
    expect(msg.bucket).toBe('6-10');

    // Verify Alice (over 0 adjacent +3, over 1 exact +10 = 13), Bob (adjacent 0-5) = 3, Cara (adjacent 11+) = 3
    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual([
      { rank: 1, userId: fanA.id, name: 'Alice', points: 13, predictions: 2 },
      { rank: 2, userId: fanB.id, name: 'Bob', points: 3, predictions: 1 },
      { rank: 2, userId: fanC.id, name: 'Cara', points: 3, predictions: 1 }
    ]);

    // Retrying scoring on the same over MUST be idempotent (never double-score).
    const retry = await scoreOverIfComplete(pool, 'demo', 1, 1, 1);
    expect(retry.scored).toBe(false);

    const lbAfterRetry = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbAfterRetry.body.leaderboard[0].points).toBe(13);

    // Check /predictions/mine returns actualRuns and actualBucket
    const mine = await request(app)
      .get('/api/matches/demo/predictions/mine')
      .set('Authorization', `Bearer ${fanA.token}`);
    expect(mine.status).toBe(200);
    const over1Pick = mine.body.predictions.find((p: { over: number }) => p.over === 1);
    expect(over1Pick.scored).toBe(true);
    expect(over1Pick.actualRuns).toBe(7);
    expect(over1Pick.actualBucket).toBe('6-10');
    expect(over1Pick.points).toBe(10);
  });

  it('isolates predictions cleanly across innings and cycles', async () => {
    await startNewCycle(pool, 'demo');
    // Alice already predicted (cycle=1, inn=1, over=0) earlier; cycle=2 over=0 MUST be accepted!
    const cycle2Inn1 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(cycle2Inn1.status).toBe(201);
    expect(cycle2Inn1.body.prediction.cycle).toBe(2);

    // Finish innings 1 of cycle 2 with 10 wickets so innings 2 over 0 opens
    for (let i = 0; i < 10; i++) {
      await simulator.step(() => 0.99);
    }

    // Alice can predict (cycle=2, inn=2, over=0) without colliding with (cycle=2, inn=1, over=0)
    const cycle2Inn2 = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fanA.token}`)
      .send({ innings: 2, over: 0, bucket: '11+' });
    expect(cycle2Inn2.status).toBe(201);
    expect(cycle2Inn2.body.prediction.cycle).toBe(2);
    expect(cycle2Inn2.body.prediction.innings).toBe(2);
  });
});
