import dotenv from 'dotenv';
import http from 'http';
import path from 'path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { MatchSimulator } from '../src/matches/simulator';
import { getBallsSince } from '../src/matches/store';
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
  JWT_SECRET: 'test-secret-key-for-phase3-vitest-123'
});

interface RecordedClient {
  ws: WebSocket;
  ballSeqs: number[];
  types: Set<string>;
  receivedAt: Map<number, number>;
}

function connectClient(url: string): Promise<RecordedClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const client: RecordedClient = {
      ws,
      ballSeqs: [],
      types: new Set(),
      receivedAt: new Map()
    };

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
      client.types.add(msg.type);
      if (msg.type === 'ball' && typeof msg.seq === 'number') {
        client.ballSeqs.push(msg.seq);
        client.receivedAt.set(msg.seq, Date.now());
      }
    });

    ws.once('open', () => resolve(client));
    ws.once('error', reject);
  });
}

function waitFor(condition: () => boolean, timeoutMs: number = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (condition()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
      }
    }, 15);
  });
}

function closeClient(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    ws.once('close', () => resolve());
    ws.close();
  });
}

describe('Phase 3 WebSocket hub, replay, buffering & 50-client fan-out', () => {
  let pool: Pool;
  let server: http.Server;
  let wsHub: MatchWsHub;
  let simulator: MatchSimulator;
  let broadcaster: InMemoryBroadcaster;
  let port: number;
  let baseUrl: string;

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
    broadcaster = new InMemoryBroadcaster();
    wireSimulatorToBroadcaster(simulator, broadcaster);

    const app = createApp({ pool, config, simulator });
    server = http.createServer(app);
    wsHub = new MatchWsHub(server, pool, broadcaster, { heartbeatMs: 10_000 });

    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    simulator?.stop();
    await wsHub?.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (pool) {
      await pool.query('DELETE FROM balls WHERE match_id = $1', ['demo']);
      await pool.query('UPDATE matches SET current_cycle = 1, status = $2 WHERE id = $1', [
        'demo',
        'live'
      ]);
      await pool.end();
    }
  });

  it('closes cleanly with 4404 for unknown matchId', async () => {
    const closeCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`${baseUrl}?matchId=unknown-match`);
      ws.on('close', (code) => resolve(code));
    });
    expect(closeCode).toBe(4404);
  });

  it('replays missed balls after disconnect with zero gaps and zero duplicates', async () => {
    // Emit initial balls 1, 2
    await simulator.step(() => 0.1);
    await simulator.step(() => 0.4);

    const c1 = await connectClient(`${baseUrl}?matchId=demo&since=0`);
    await waitFor(() => c1.ballSeqs.length === 2);
    expect(c1.ballSeqs).toEqual([1, 2]);

    // Disconnect and emit balls 3, 4, 5 while offline
    const lastSeq = c1.ballSeqs[c1.ballSeqs.length - 1];
    await closeClient(c1.ws);

    await simulator.step(() => 0.8);
    await simulator.step(() => 0.92); // wide
    await simulator.step(() => 0.2);

    // Reconnect with since=2 and also verify distinct message types on next live ball
    const c2 = await connectClient(`${baseUrl}?matchId=demo&since=${lastSeq}`);
    await waitFor(() => c2.ballSeqs.length === 3);
    expect(c2.ballSeqs).toEqual([3, 4, 5]);

    await simulator.step(() => 0.5);
    await waitFor(() => c2.ballSeqs.length === 4);
    expect(c2.ballSeqs).toEqual([3, 4, 5, 6]);
    expect(c2.types.has('ball')).toBe(true);
    expect(c2.types.has('scoreboard')).toBe(true);

    // Invalid since coerces to 0 and replays all 6 balls
    const c3 = await connectClient(`${baseUrl}?matchId=demo&since=not-a-number`);
    await waitFor(() => c3.ballSeqs.length === 6);
    expect(c3.ballSeqs).toEqual([1, 2, 3, 4, 5, 6]);

    await closeClient(c2.ws);
    await closeClient(c3.ws);
  });

  it('buffers live events during replay so concurrent balls are never lost or duplicated', async () => {
    let emittedDuringReplay = false;
    const raceServer = http.createServer();
    const raceHub = new MatchWsHub(raceServer, pool, broadcaster, {
      loadReplay: async (p, matchId, sinceSeq) => {
        const rows = await getBallsSince(p, matchId, sinceSeq);
        // Simulate a live ball arriving WHILE the DB replay query is still in flight
        if (!emittedDuringReplay) {
          emittedDuringReplay = true;
          await simulator.step(() => 0.35);
        }
        return rows;
      }
    });

    await new Promise<void>((resolve) => raceServer.listen(0, resolve));
    const addr = raceServer.address();
    const racePort = typeof addr === 'object' && addr ? addr.port : 0;

    const client = await connectClient(`ws://127.0.0.1:${racePort}/ws?matchId=demo&since=4`);
    await waitFor(() => client.ballSeqs.length === 3);
    // Balls 5, 6 were replayed; ball 7 fired during replay and MUST be flushed right after with no dupes
    expect(client.ballSeqs).toEqual([5, 6, 7]);

    await closeClient(client.ws);
    await raceHub.close();
    await new Promise<void>((resolve) => raceServer.close(() => resolve()));
  });

  it('delivers balls to 50 concurrent WebSocket clients within 1 second with no gaps or dupes', async () => {
    const clientCount = 50;
    const clients = await Promise.all(
      Array.from({ length: clientCount }, () => connectClient(`${baseUrl}?matchId=demo&since=7`))
    );
    await waitFor(() => wsHub.getClientCount('demo') === clientCount);

    const emittedSeqs: number[] = [];
    const emitTimes = new Map<number, number>();
    for (let i = 0; i < 3; i++) {
      const start = Date.now();
      const res = await simulator.step(() => 0.1 + i * 0.25);
      expect(res).not.toBeNull();
      const seq = res!.ball.seq;
      emittedSeqs.push(seq);
      emitTimes.set(seq, start);
    }

    await waitFor(() => clients.every((c) => c.ballSeqs.length === emittedSeqs.length), 5000);

    let maxLatencyMs = 0;
    for (const c of clients) {
      expect(c.ballSeqs).toEqual(emittedSeqs);
      for (const seq of emittedSeqs) {
        const latency = (c.receivedAt.get(seq) ?? 0) - (emitTimes.get(seq) ?? 0);
        if (latency > maxLatencyMs) maxLatencyMs = latency;
      }
    }

    expect(maxLatencyMs).toBeLessThan(1000);
    await Promise.all(clients.map((c) => closeClient(c.ws)));
  });
});
