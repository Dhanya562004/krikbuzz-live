import dotenv from 'dotenv';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LlmClient } from '../src/ai/llmClient';
import { InningsSummaryManager, wireInningsSummary } from '../src/ai/summaryCache';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { MatchSimulator } from '../src/matches/simulator';
import { InMemoryBroadcaster } from '../src/realtime/broadcaster';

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

  it('auto-builds innings-end summary mid-over only when viewers are connected, caches it, and broadcasts once', async () => {
    let llmCalls = 0;
    let viewerCount = 0;
    const summaryLlm: LlmClient = {
      isConfigured: () => true,
      complete: async () => {
        llmCalls += 1;
        return JSON.stringify({
          highlights: [
            'Target chased in innings 2.',
            'Best over was the 1st over with 12 runs.',
            'Zero wickets fell in the chase.'
          ]
        });
      }
    };

    const broadcaster = new InMemoryBroadcaster();
    const publishedSummaries: Array<Record<string, unknown>> = [];
    broadcaster.subscribe('demo', (payload) => {
      const msg = JSON.parse(payload) as Record<string, unknown>;
      if (msg.type === 'summary') publishedSummaries.push(msg);
    });

    const manager = new InningsSummaryManager();
    const unsub = wireInningsSummary(
      simulator,
      pool,
      broadcaster,
      summaryLlm,
      manager,
      () => viewerCount
    );
    const localApp = createApp({
      pool,
      config,
      simulator,
      broadcaster,
      llm: summaryLlm,
      summaryManager: manager
    });

    try {
      // 1. Finish innings 1 mid-over (9 more wickets -> 10 all out at 10 runs) with 0 viewers connected.
      for (let i = 0; i < 9; i++) {
        await simulator.step(() => 0.99);
      }
      await new Promise((r) => setTimeout(r, 50));
      expect(llmCalls).toBe(0);
      expect(publishedSummaries).toHaveLength(0);

      // 2. Connect 1 viewer and chase target (11) mid-over in innings 2 (6 + 6 = 12 in 0.2 overs).
      viewerCount = 1;
      await simulator.step(() => 0.89); // 6
      await simulator.step(() => 0.89); // 6 -> match completed mid-over!

      for (let i = 0; i < 20 && publishedSummaries.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(publishedSummaries).toHaveLength(1);
      expect(llmCalls).toBe(1);
      const pushed = publishedSummaries[0].summary as { innings: number; source: string };
      expect(pushed.innings).toBe(2);
      expect(pushed.source).toBe('llm');

      // 3. Subsequent HTTP GET /summary returns cached summary with NO second LLM call.
      const cachedRes = await request(localApp).get('/api/matches/demo/summary?innings=2');
      expect(cachedRes.status).toBe(200);
      expect(cachedRes.body.source).toBe('llm');
      expect(llmCalls).toBe(1);
    } finally {
      unsub();
    }
  });
});
