import http from 'http';
import { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { MatchSimulator } from '../matches/simulator';
import { Scoreboard } from '../matches/scoreboard';
import { getBallsSince, getMatchById } from '../matches/store';
import { recordBallFanoutFinished } from '../metrics';
import { Ball } from '../types';
import { Broadcaster } from './broadcaster';

interface BufferedMessage {
  seq?: number;
  payload: string;
}

interface ClientState {
  ws: WebSocket;
  matchId: string;
  mode: 'buffering' | 'live';
  buffer: BufferedMessage[];
  lastSentSeq: number;
  isAlive: boolean;
}

export interface WsHubOptions {
  heartbeatMs?: number;
  maxPayloadBytes?: number;
  loadReplay?: (pool: Pool, matchId: string, sinceSeq: number) => Promise<Ball[]>;
}

export function compactScoreboardForWs(sb: Scoreboard) {
  return {
    cycle: sb.cycle,
    status: sb.status,
    innings: sb.innings,
    runs: sb.runs,
    wickets: sb.wickets,
    legalBalls: sb.legalBalls,
    overs: sb.overs,
    runRate: sb.runRate,
    extras: sb.extras,
    target: sb.target,
    runsNeeded: sb.runsNeeded,
    currentBatter: sb.currentBatter,
    currentBowler: sb.currentBowler,
    nextOver: sb.nextOver,
    resultText: sb.resultText,
    lastSeq: sb.lastSeq
  };
}

/**
 * Serialize a ball ONCE and broadcast the exact same string to every subscriber.
 */
export function wireSimulatorToBroadcaster(
  simulator: MatchSimulator,
  broadcaster: Broadcaster
): () => void {
  return simulator.onBall((ball: Ball, scoreboard: Scoreboard) => {
    const ballPayload = JSON.stringify({ type: 'ball', ...ball });
    broadcaster.publish(ball.matchId, ballPayload);

    if (ball.legal && ball.ballInOver === 1) {
      broadcaster.publish(
        ball.matchId,
        JSON.stringify({
          type: 'over_start',
          matchId: ball.matchId,
          cycle: ball.cycle,
          innings: ball.innings,
          over: ball.over,
          bowler: ball.bowler
        })
      );
    }

    broadcaster.publish(
      ball.matchId,
      JSON.stringify({
        type: 'scoreboard',
        matchId: ball.matchId,
        scoreboard: compactScoreboardForWs(scoreboard)
      })
    );
  });
}

function parseWsSince(raw: string | null): number {
  if (!raw || !/^\d+$/.test(raw)) return 0;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 0 ? num : 0;
}

function extractBallSeq(payload: string): number | undefined {
  // Fast path: avoid full JSON.parse() on every broadcast (especially large scoreboard frames).
  if (!payload.startsWith('{"type":"ball"')) {
    return undefined;
  }
  const match = /"seq"\s*:\s*(\d+)/.exec(payload);
  if (match) {
    return Number(match[1]);
  }
  try {
    const parsed = JSON.parse(payload) as { type?: string; seq?: unknown };
    if (parsed.type === 'ball' && typeof parsed.seq === 'number') {
      return parsed.seq;
    }
  } catch {
    // Malformed payload — treat as non-ball message
  }
  return undefined;
}

function safeSend(ws: WebSocket, payload: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(payload);
    } catch {
      // Connection dropped mid-send; close/error handler will clean up.
    }
  }
}

export class MatchWsHub {
  private readonly wss: WebSocketServer;
  private readonly pool: Pool;
  private readonly broadcaster: Broadcaster;
  private readonly clientsByMatch = new Map<string, Set<ClientState>>();
  private readonly unsubByMatch = new Map<string, () => void>();
  private readonly matchExistsCache = new Map<string, { exists: boolean; expiresAt: number }>();
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly loadReplay: (pool: Pool, matchId: string, sinceSeq: number) => Promise<Ball[]>;

  constructor(
    server: http.Server,
    pool: Pool,
    broadcaster: Broadcaster,
    opts: WsHubOptions = {}
  ) {
    this.pool = pool;
    this.broadcaster = broadcaster;
    this.loadReplay = opts.loadReplay ?? getBallsSince;

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: opts.maxPayloadBytes ?? 16 * 1024,
      perMessageDeflate: false
    });

    this.wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req);
    });

    this.wss.on('error', (err) => {
      console.error('[ws] server error:', err.message);
    });

    const heartbeatMs = opts.heartbeatMs ?? 25_000;
    this.heartbeatTimer = setInterval(() => this.runHeartbeat(), heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  getClientCount(matchId?: string): number {
    if (matchId) return this.clientsByMatch.get(matchId)?.size ?? 0;
    let total = 0;
    for (const set of this.clientsByMatch.values()) total += set.size;
    return total;
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const unsub of this.unsubByMatch.values()) {
      unsub();
    }
    this.unsubByMatch.clear();
    this.clientsByMatch.clear();

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
      for (const ws of this.wss.clients) {
        try {
          ws.terminate();
        } catch {
          // Ignore already-closed sockets
        }
      }
    });
  }

  private runHeartbeat(): void {
    for (const set of this.clientsByMatch.values()) {
      for (const client of set) {
        if (!client.isAlive) {
          try {
            client.ws.terminate();
          } catch {
            // Ignore termination error
          }
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          // Ignore ping failure; socket will terminate next cycle or close.
        }
      }
    }
  }

  private registerClient(client: ClientState): void {
    let set = this.clientsByMatch.get(client.matchId);
    if (!set) {
      set = new Set<ClientState>();
      this.clientsByMatch.set(client.matchId, set);
      // One broadcaster subscription per match fan-outs to all sockets in that room.
      const unsub = this.broadcaster.subscribe(client.matchId, (payload) => {
        this.deliverToMatch(client.matchId, payload);
      });
      this.unsubByMatch.set(client.matchId, unsub);
    }
    set.add(client);
  }

  private unregisterClient(client: ClientState): void {
    const set = this.clientsByMatch.get(client.matchId);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) {
      this.clientsByMatch.delete(client.matchId);
      const unsub = this.unsubByMatch.get(client.matchId);
      if (unsub) {
        unsub();
        this.unsubByMatch.delete(client.matchId);
      }
    }
  }

  private deliverToMatch(matchId: string, payload: string): void {
    const set = this.clientsByMatch.get(matchId);
    if (!set || set.size === 0) return;

    const seq = extractBallSeq(payload);
    for (const client of set) {
      if (client.mode === 'buffering') {
        client.buffer.push({ seq, payload });
      } else {
        if (seq !== undefined) {
          if (seq <= client.lastSentSeq) continue;
          client.lastSentSeq = seq;
        }
        safeSend(client.ws, payload);
      }
    }
    if (seq !== undefined) {
      recordBallFanoutFinished(seq);
    }
  }

  private async checkMatchExists(matchId: string): Promise<boolean> {
    const now = Date.now();
    const cached = this.matchExistsCache.get(matchId);
    if (cached && cached.expiresAt > now) {
      return cached.exists;
    }
    const match = await getMatchById(this.pool, matchId);
    const exists = Boolean(match);
    // Cache hits for 30s and misses briefly (5s) so 50+ concurrent connects don't stampede Postgres.
    this.matchExistsCache.set(matchId, { exists, expiresAt: now + (exists ? 30_000 : 5_000) });
    return exists;
  }

  private async handleConnection(ws: WebSocket, req: http.IncomingMessage): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url || '/ws', 'http://localhost');
    } catch {
      ws.close(4400, 'Invalid URL');
      return;
    }

    const matchId = (url.searchParams.get('matchId') || '').trim();
    const since = parseWsSince(url.searchParams.get('since'));

    if (!matchId) {
      ws.close(4400, 'matchId is required');
      return;
    }

    // Always attach error/close guards immediately so bad sockets cannot crash the server.
    let registeredClient: ClientState | null = null;
    ws.on('error', () => {
      if (registeredClient) this.unregisterClient(registeredClient);
    });
    ws.on('close', () => {
      if (registeredClient) this.unregisterClient(registeredClient);
    });

    try {
      const exists = await this.checkMatchExists(matchId);
      if (!exists) {
        ws.close(4404, 'Match not found');
        return;
      }
      if (ws.readyState !== WebSocket.OPEN) return;

      // Step 1: Register socket in "buffering" mode BEFORE querying DB replay.
      const client: ClientState = {
        ws,
        matchId,
        mode: 'buffering',
        buffer: [],
        lastSentSeq: since,
        isAlive: true
      };
      registeredClient = client;

      ws.on('pong', () => {
        client.isAlive = true;
      });

      this.registerClient(client);

      // Step 2: Query and send missed balls strictly > since ascending.
      const missedBalls = await this.loadReplay(this.pool, matchId, since);
      if (ws.readyState !== WebSocket.OPEN) {
        this.unregisterClient(client);
        return;
      }

      // Yield every 200 replayed balls so large catch-ups stay fast without blocking
      // the event loop for live fans. Socket remains in "buffering" mode throughout.
      for (let i = 0; i < missedBalls.length; i++) {
        const ball = missedBalls[i];
        if (ball.seq > client.lastSentSeq) {
          safeSend(ws, JSON.stringify({ type: 'ball', ...ball }));
          client.lastSentSeq = ball.seq;
        }
        if ((i + 1) % 200 === 0 && i + 1 < missedBalls.length) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (ws.readyState !== WebSocket.OPEN) {
            this.unregisterClient(client);
            return;
          }
        }
      }

      // Step 3 & 4 (synchronous, no await in between!): flush buffer > lastSentSeq, switch to live.
      const pending = client.buffer;
      client.buffer = [];
      for (const msg of pending) {
        if (msg.seq !== undefined) {
          if (msg.seq <= client.lastSentSeq) continue;
          client.lastSentSeq = msg.seq;
        }
        safeSend(ws, msg.payload);
      }
      client.mode = 'live';
    } catch (err) {
      console.error('[ws] connection setup error:', err instanceof Error ? err.message : err);
      if (registeredClient) this.unregisterClient(registeredClient);
      try {
        ws.close(1011, 'Internal server error');
      } catch {
        // Ignore close failure
      }
    }
  }
}
