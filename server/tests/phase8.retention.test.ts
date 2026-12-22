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
import { pruneOldCycleBalls } from '../src/matches/retention';
import { MatchSimulator } from '../src/matches/simulator';
import { insertNextBall } from '../src/matches/store';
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
  JWT_SECRET: 'test-secret-key-for-phase8-retention-123'
});

describe('Ball retention (keep latest 10 cycles)', () => {
  let pool: Pool;
  let simulator: MatchSimulator;
  let server: http.Server;
  let wsHub: MatchWsHub;
  let app: ReturnType<typeof createApp>;
  let wsPort: number;
  const fanEmail = `ret-fan-${Date.now()}@example.com`;
  let fanId = '';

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

    const broadcaster = new InMemoryBroadcaster();
    simulator = new MatchSimulator(pool, 'demo', 1000, 0);
    wireSimulatorToBroadcaster(simulator, broadcaster);
    app = createApp({ pool, config, simulator, broadcaster });
    server = http.createServer(app);
    wsHub = new MatchWsHub(server, pool, broadcaster);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    wsPort = typeof addr === 'object' && addr ? addr.port : 0;

    const su = await request(app).post('/api/auth/signup').send({
      name: 'Retention Fan',
      email: fanEmail,
      password: 'Password123!'
    });
    fanId = su.body.user.id;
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
      await pool.query('DELETE FROM users WHERE email = $1', [fanEmail]);
      await pool.end();
    }
  });

  it('prunes cycles older than the latest 10, preserves current cycle/seq/leaderboard/ask, and replays from oldest kept ball', async () => {
    // Insert 12 cycles (1 ball each -> seq 1..12)
    for (let cycle = 1; cycle <= 12; cycle++) {
      await insertNextBall(pool, 'demo', {
        cycle,
        innings: 1,
        over: 0,
        ballInOver: 1,
        legal: true,
        batter: 'Aarav Nair',
        bowler: 'Chirag Bansal',
        runsBat: cycle === 12 ? 4 : 1,
        extras: 0,
        extraType: null,
        totalRuns: cycle === 12 ? 4 : 1,
        wicket: false,
        dismissal: null
      });
    }
    await pool.query('UPDATE matches SET current_cycle = 12 WHERE id = $1', ['demo']);

    // Add a scored prediction in cycle 1 (which will have its balls deleted!)
    await pool.query(
      `INSERT INTO predictions (id, match_id, user_id, cycle, innings, over, bucket, points, scored)
       VALUES ($1, 'demo', $2, 1, 1, 0, '0-5', 10, TRUE)`,
      [`pred-ret-${Date.now()}`, fanId]
    );

    const deleted = await pruneOldCycleBalls(pool, 'demo', 10);
    expect(deleted).toBe(2); // cycles 1 and 2 removed; cycles 3..12 kept

    // Next ball must continue at seq 13 (never resets!)
    const stepped = await simulator.step(() => 0.5); // 1 run
    expect(stepped).not.toBeNull();
    expect(stepped!.ball.seq).toBe(13);
    expect(stepped!.ball.cycle).toBe(12);

    // HTTP /balls?since=0 starts from oldest kept ball (seq 3) in order, no dupes
    const ballsRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([
      3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13
    ]);

    // WS reconnect with since=0 replays from oldest kept ball (seq 3..13), no dupes
    const wsSeqs: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws?matchId=demo&since=0`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error(`Only got ${wsSeqs.length} balls on WS replay`));
      }, 4000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          wsSeqs.push(msg.seq);
          if (wsSeqs.length === 11) {
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        }
      });
    });
    expect(wsSeqs).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

    // Scoreboard, leaderboard points, and Ask-the-match still work cleanly
    const sbRes = await request(app).get('/api/matches/demo/scoreboard');
    expect(sbRes.status).toBe(200);
    expect(sbRes.body.scoreboard.cycle).toBe(12);
    expect(sbRes.body.scoreboard.runs).toBe(5);

    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard[0].points).toBe(10);

    const askRes = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the current score?' });
    expect(askRes.status).toBe(200);
    expect(askRes.body.answer).toContain('5/0');

    // Never deletes the current cycle even with keepCycles = 0
    await pruneOldCycleBalls(pool, 'demo', 0);
    const currentCheck = await pool.query(
      'SELECT COUNT(*) AS cnt FROM balls WHERE match_id = $1 AND cycle = 12',
      ['demo']
    );
    expect(Number(currentCheck.rows[0].cnt)).toBe(2);
  });
});
