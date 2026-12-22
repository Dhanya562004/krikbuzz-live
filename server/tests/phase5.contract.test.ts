import dotenv from 'dotenv';
import http from 'http';
import path from 'path';
import request from 'supertest';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { LlmClient } from '../src/ai/llmClient';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';
import { applySchema, createPool, seedDemoMatch } from '../src/db';
import { InMemoryBroadcaster } from '../src/realtime/broadcaster';
import { MatchWsHub } from '../src/realtime/wsHub';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const dbUrl =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz';

const config = loadConfig({
  NODE_ENV: 'test',
  DATABASE_URL: dbUrl,
  JWT_SECRET: 'test-secret-key-for-phase5-vitest-123'
});

describe('Phase 5 fan chat, moderation & rate limiting', () => {
  let pool: Pool;
  let broadcaster: InMemoryBroadcaster;
  let server: http.Server;
  let wsHub: MatchWsHub;
  let app: ReturnType<typeof createApp>;
  let wsPort: number;
  let fanToken: string;
  let spamToken: string;
  let llmBehavior: 'allow' | 'block' | 'timeout' = 'allow';

  const stamp = Date.now();
  const fanEmail = `p5-fan-${stamp}@example.com`;
  const spamEmail = `p5-spam-${stamp}@example.com`;

  const controllableLlm: LlmClient = {
    isConfigured: () => true,
    complete: async () => {
      if (llmBehavior === 'block') {
        return '{"allowed":false,"reason":"Flagged by AI moderator"}';
      }
      if (llmBehavior === 'timeout') {
        throw new Error('AbortError: timed out after 3000ms');
      }
      return '{"allowed":true,"reason":"ok"}';
    }
  };

  beforeAll(async () => {
    pool = createPool(config.databaseUrl);
    await applySchema(pool);
    await seedDemoMatch(pool);
    await pool.query('DELETE FROM chat_messages WHERE match_id = $1', ['demo']);

    broadcaster = new InMemoryBroadcaster();
    app = createApp({ pool, config, broadcaster, llm: controllableLlm });
    server = http.createServer(app);
    wsHub = new MatchWsHub(server, pool, broadcaster);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const addr = server.address();
    wsPort = typeof addr === 'object' && addr ? addr.port : 0;

    const r1 = await request(app).post('/api/auth/signup').send({
      name: 'Chat Fan',
      email: fanEmail,
      password: 'Password123!'
    });
    fanToken = r1.body.token;

    const r2 = await request(app).post('/api/auth/signup').send({
      name: 'Rate Fan',
      email: spamEmail,
      password: 'Password123!'
    });
    spamToken = r2.body.token;
  });

  afterAll(async () => {
    await wsHub?.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (pool) {
      await pool.query('DELETE FROM chat_messages WHERE match_id = $1', ['demo']);
      await pool.query('DELETE FROM users WHERE email = ANY($1)', [[fanEmail, spamEmail]]);
      await pool.end();
    }
  });

  it('rejects unauthenticated, unknown-match, blank, and >300-char messages', async () => {
    const noAuth = await request(app).post('/api/matches/demo/chat').send({ text: 'Hi!' });
    expect(noAuth.status).toBe(401);

    const noMatch = await request(app)
      .post('/api/matches/ghost/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Hi!' });
    expect(noMatch.status).toBe(404);

    const blank = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: '   ' });
    expect(blank.status).toBe(400);

    const tooLong = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'a'.repeat(301) });
    expect(tooLong.status).toBe(400);
  });

  it('escapes HTML, persists accepted messages, and broadcasts via WebSocket', async () => {
    llmBehavior = 'allow';
    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/ws?matchId=demo&since=999`);
    const gotChat = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No chat WS event')), 4000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === 'chat') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });
    await new Promise<void>((resolve) => ws.once('open', resolve));

    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'What a shot! <script>alert(1)</script>' });
    expect(res.status).toBe(201);
    expect(res.body.message.text).toContain('&lt;script&gt;');
    expect(res.body.message.text).not.toContain('<script>');

    const wsMsg = await gotChat;
    ws.close();
    expect(wsMsg.id).toBe(res.body.message.id);
    expect(wsMsg.userName).toBe('Chat Fan');

    const history = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(1);
  });

  it('blocks locally abusive and AI-flagged messages (422) without storing or broadcasting', async () => {
    const receivedChatEvents: unknown[] = [];
    const unsub = broadcaster.subscribe('demo', (raw) => {
      const parsed = JSON.parse(raw) as { type?: string };
      if (parsed.type === 'chat') receivedChatEvents.push(parsed);
    });

    const localBlocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'f*ck this umpire' });
    expect(localBlocked.status).toBe(422);
    expect(localBlocked.body.error).toBe('MODERATION_BLOCKED');

    llmBehavior = 'block';
    const aiBlocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'borderline mean message' });
    expect(aiBlocked.status).toBe(422);
    expect(aiBlocked.body.error).toBe('MODERATION_BLOCKED');

    unsub();
    expect(receivedChatEvents).toHaveLength(0);

    const history = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(history.body.messages).toHaveLength(1); // only the earlier valid message
  });

  it('falls back to local allow when AI moderation times out or errors', async () => {
    llmBehavior = 'timeout';
    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ text: 'Clean boundary call!' });
    expect(res.status).toBe(201);
  });

  it('enforces 5 messages per 10 seconds per user and returns 429 with Retry-After', async () => {
    llmBehavior = 'allow';
    for (let i = 1; i <= 5; i++) {
      const ok = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${spamToken}`)
        .send({ text: `Cheering message ${i}` });
      expect(ok.status).toBe(201);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${spamToken}`)
      .send({ text: 'Too fast message 6' });
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('RATE_LIMITED');
    expect(Number(sixth.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });

  it('does not count a blocked (422) message toward the 5 allowed chat slots', async () => {
    const freshEmail = `p5-fresh-${Date.now()}@example.com`;
    const su = await request(app).post('/api/auth/signup').send({
      name: 'Clean After Abuse',
      email: freshEmail,
      password: 'Password123!'
    });
    const tok = su.body.token as string;

    try {
      const abused = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${tok}`)
        .send({ text: 'f*ck this' });
      expect(abused.status).toBe(422);

      llmBehavior = 'allow';
      for (let i = 1; i <= 5; i++) {
        const ok = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${tok}`)
          .send({ text: `Clean cheer ${i}` });
        expect(ok.status).toBe(201);
      }
    } finally {
      await pool.query('DELETE FROM users WHERE email = $1', [freshEmail]);
    }
  });

  it('caps blocked abuse attempts at 20 per 10 seconds and returns 429 on the 21st', async () => {
    const abuserEmail = `p5-abuse-${Date.now()}@example.com`;
    const su = await request(app).post('/api/auth/signup').send({
      name: 'Abuse Spammer',
      email: abuserEmail,
      password: 'Password123!'
    });
    const tok = su.body.token as string;

    try {
      for (let i = 1; i <= 20; i++) {
        const blocked = await request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${tok}`)
          .send({ text: `f*ck spam ${i}` });
        expect(blocked.status).toBe(422);
      }

      const twentyFirst = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${tok}`)
        .send({ text: 'f*ck spam 21' });
      expect(twentyFirst.status).toBe(429);
      expect(twentyFirst.body.error).toBe('RATE_LIMITED');
      expect(Number(twentyFirst.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await pool.query('DELETE FROM users WHERE email = $1', [abuserEmail]);
    }
  });
});
