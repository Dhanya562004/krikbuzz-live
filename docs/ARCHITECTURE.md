# Architecture — Krikbuzz Live

## Overview

Krikbuzz Live runs as **one deployable Node 20 service**: Express serves the built React app (`client/dist`), the REST API (`/api/*`), and the native WebSocket server (`/ws`) on the same host and port. This avoids CORS issues in production and keeps deployment simple.

```mermaid
flowchart LR
  Browser["React PWA Client (client/dist)"]
  Express["Express HTTP API (/api/*)"]
  WsHub["WebSocket Hub (/ws)"]
  Sim["Ball Simulator (3s loop)"]
  Broadcaster["Broadcaster (InMemory or Redis Pub/Sub)"]
  PG["PostgreSQL (plain SQL via pg)"]
  Redis["Redis (optional: REDIS_URL)"]
  LLM["OpenAI-compatible LLM (Gemini/Groq/OpenRouter)"]

  Browser -- "REST (JWT Bearer)" --> Express
  Browser -- "WS /ws?matchId&since" --> WsHub
  Sim -- "1. INSERT ball (FOR UPDATE seq)" --> PG
  Sim -- "2. publish ball / over_start / scoreboard" --> Broadcaster
  Broadcaster -- "fan-out" --> WsHub
  Express -- "SQL reads/writes" --> PG
  Express -- "chat / leaderboard events" --> Broadcaster
  Broadcaster -. "when REDIS_URL set" .-> Redis
  Sim -. "leader lock when REDIS_URL set" .-> Redis
  Express -- "moderation / ask / summary" --> LLM
  Sim -- "async commentary queue (after broadcast)" --> LLM
```

## Key Invariants

1. **Single source of truth for deliveries:** Every ball gets a strictly increasing, gapless `seq` inside a Postgres transaction (`SELECT ... FROM matches WHERE id = $1 FOR UPDATE` + `MAX(seq) + 1`). `seq` never resets across match cycles.
2. **Persist before broadcast:** The simulator commits each ball to Postgres **before** calling any listener. Live WebSocket delivery never awaits AI commentary or prediction scoring.
3. **Computed scoreboard:** `computeScoreboard(balls)` is a pure function over the current cycle's `balls` rows. No separate mutable scoreboard table can drift out of sync.
4. **Gapless WebSocket replay:** New sockets register in `buffering` mode *before* querying Postgres replay, send `seq > since` ascending, synchronously flush buffered live events with `seq > lastSentSeq`, and then switch to `live`.
5. **Serialize once:** Every live ball message is `JSON.stringify`-ed once and sent verbatim to every socket in the match room.
6. **Transactional predictions:** Prediction inserts lock the same match row as `insertNextBall`, verify the next open over server-side, and rely on `UNIQUE(match_id, user_id, cycle, innings, over)` to eliminate race duplicates. Over scoring inserts into `over_results` with `ON CONFLICT DO NOTHING` so retries never double-score.
7. **Grounded AI:** Neither commentary, Ask-the-Match, nor innings summary trusts raw LLM output directly. Whitelisted SQL produces facts; every number in LLM output is verified against source facts; failures/timeouts fall back to deterministic templates.

## Backend Modules (`server/src/`)

| Folder | Responsibility |
|--------|----------------|
| `config.ts`, `db.ts`, `errors.ts`, `types.ts` | Zod env config, `pg` pool/schema loader/transactions, central JSON error handler, shared types |
| `security/rateLimit.ts` | Sliding-window limiter reused by auth and chat |
| `auth/` | JWT sign/verify, DB-authoritative `requireAuth`/`requireAdmin`, idempotent admin seed, signup/login |
| `matches/` | Fictional rosters, pure `computeScoreboard`, transactional ball store, forever T20 simulator, REST routes |
| `realtime/` | `Broadcaster` interface + `InMemoryBroadcaster`, `MatchWsHub` with replay buffering & heartbeat |
| `predictions/` | Pure bucket/scoring/ranking helpers, transactional locking & idempotent scoring store, REST + WS hook |
| `chat/` | Local + LLM moderation pipeline, HTML escaping, Postgres chat store, rate-limited REST + WS broadcast |
| `ai/` | OpenAI-compatible client + circuit breaker, numeric verifier, async commentary queue, grounded Ask, 3-highlight summary |
| `redis/` | Optional `ioredis` adapters (`RedisBroadcaster`, `RedisSimulatorLock`, `RedisChatRateLimiter`) active only when `REDIS_URL` is set |

## File-Size Note

Most source files are well under 300 lines. Two files exceed 320 lines slightly due to inline SQL/intent cases and crease state logic: `server/src/ai/ask.ts` (416 lines) and `server/src/matches/simulator.ts` (341 lines).
