# Architecture — Krikbuzz Live

## Overview

Krikbuzz Live runs as **one deployable Node 20 service**: Express serves the built React app (`client/dist`), the REST API (`/api/*`), and the native WebSocket server (`/ws`) on the same host and port. This avoids CORS issues in production and keeps deployment simple.

```mermaid
flowchart LR
  Browser["React PWA Client (client/dist)"]
  Express["Express HTTP API (/api/*)"]
  WsHub["WebSocket Hub (/ws)"]
  Sim["Ball Simulator (3s loop)"]
  CommQ["CommentaryQueue (async, after ball)"]
  Broadcaster["Broadcaster (InMemory or Redis Pub/Sub)"]
  PG["PostgreSQL (plain SQL via pg)"]
  Redis["Redis (optional: REDIS_URL)"]
  LLM["OpenAI-compatible LLM (Gemini/Groq/OpenRouter)"]

  Browser -- "REST (JWT Bearer)" --> Express
  Browser -- "WS /ws?matchId&since" --> WsHub
  Sim -- "1. INSERT ball (FOR UPDATE seq)" --> PG
  Sim -- "2. publish ball / over_start / scoreboard" --> Broadcaster
  Sim -. "onBall enqueue" .-> CommQ
  Broadcaster -- "fan-out" --> WsHub
  Express -- "SQL reads/writes" --> PG
  Express -- "chat / leaderboard events" --> Broadcaster
  Broadcaster -. "when REDIS_URL set" .-> Redis
  Sim -. "leader lock when REDIS_URL set" .-> Redis
  Express -- "moderation / ask / summary" --> LLM
  CommQ -- "3. LLM (notable + budget) or template" --> LLM
  CommQ -- "4. UPDATE balls.commentary" --> PG
  CommQ -- "5. publish commentary" --> Broadcaster
```

## Key Invariants

1. **Single source of truth for deliveries:** Every ball gets a strictly increasing, gapless `seq` inside a Postgres transaction (`SELECT ... FROM matches WHERE id = $1 FOR UPDATE` + `MAX(seq) + 1`). `seq` never resets across match cycles.
2. **Persist before broadcast:** The simulator commits each ball to Postgres **before** calling any listener. Live WebSocket delivery never awaits AI commentary or prediction scoring.
3. **Computed scoreboard:** `computeScoreboard(balls)` is a pure function over the current cycle's `balls` rows. No separate mutable scoreboard table can drift out of sync.
4. **Gapless WebSocket replay:** New sockets register in `buffering` mode *before* querying Postgres replay, send `seq > since` ascending, synchronously flush buffered live events with `seq > lastSentSeq`, and then switch to `live`.
5. **Serialize once:** Every live ball message is `JSON.stringify`-ed once and sent verbatim to every socket in the match room.
6. **Transactional predictions:** Prediction inserts lock the same match row as `insertNextBall`, verify the next open over server-side, and rely on `UNIQUE(match_id, user_id, cycle, innings, over)` to eliminate race duplicates. Over scoring inserts into `over_results` with `ON CONFLICT DO NOTHING` so retries never double-score.
7. **Grounded & budget-aware AI:** Neither commentary, Ask-the-Match, nor innings summary trusts raw LLM output directly. Whitelisted SQL produces facts; every number (and commentary event/player/number word) in LLM output is verified against source facts; failures/timeouts fall back to deterministic templates. Because of Groq free-tier limits (10 req/min, 100 req/day on `openai/gpt-oss-20b`), commentary is **hybrid** (`commentarySource`: `"llm"` or `"template"`): only notable balls (wicket, 6, 4, last legal ball of an over) at most once per 15s and only when remaining daily requests `> 60` call the LLM. Ask, moderation, and innings summary always take priority.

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

Most source files are well under 300 lines. Six backend files exceed 300 lines: `server/src/matches/simulator.ts` (476 lines), `server/src/ai/ask.ts` (427 lines), `server/src/matches/scoreboard.ts` (371 lines), `server/src/realtime/wsHub.ts` (370 lines), `server/src/ai/llmClient.ts` (309 lines), and `server/src/ai/commentaryCheck.ts` (302 lines).

## Data Model (PostgreSQL — `db/schema.sql`)

All tables are created idempotently (`CREATE TABLE IF NOT EXISTS`) on server boot. Primary keys use `TEXT` IDs generated with Node `crypto.randomUUID()` so no Postgres extension is required.

| Table | Key Columns | Constraints & Indexes |
|-------|-------------|-----------------------|
| `users` | `id`, `email`, `name`, `password_hash`, `role`, `created_at` | `email UNIQUE`, `CHECK (role IN ('fan','admin'))` |
| `matches` | `id`, `name`, `status`, `team_a`, `team_b`, `overs_limit`, `current_cycle`, `created_at`, `updated_at` | `CHECK (status IN ('upcoming','live','innings_break','completed'))` |
| `balls` | `id`, `match_id`, `seq`, `cycle`, `innings`, `over`, `ball_in_over`, `legal`, `batter`, `bowler`, `runs_bat`, `extras`, `extra_type`, `total_runs`, `wicket`, `dismissal`, `commentary`, `commentary_source`, `created_at` | `UNIQUE(match_id, seq)`, index `(match_id, cycle, seq)` |
| `predictions` | `id`, `match_id`, `user_id`, `cycle`, `innings`, `over`, `bucket`, `points`, `scored`, `created_at` | `UNIQUE(match_id, user_id, cycle, innings, over)`, index `(match_id, user_id)` |
| `over_results` | `match_id`, `cycle`, `innings`, `over`, `runs`, `bucket`, `scored_at` | `PRIMARY KEY (match_id, cycle, innings, over)` (idempotent scoring) |
| `chat_messages` | `id`, `match_id`, `user_id`, `user_name`, `text`, `created_at` | index `(match_id, created_at DESC)` |

## Trade-offs

- **Single deployable service vs. split frontend/backend:** Serving `client/dist`, `/api/*`, and `/ws` from one Express process eliminates CORS bugs and halves deployment complexity, at the cost of coupling static asset delivery to the Node process (fix at scale: put a CDN in front of `client/dist`).
- **Computed scoreboard + incremental cache:** `computeScoreboard(balls)` remains the pure source of truth (no mutable scoreboard DB table). To cut CPU and DB load on Render Free (0.1 vCPU), `MatchSimulator` caches the active cycle's scoreboard and crease state and updates them in O(1) via `applyBallToScoreboard()` (verified **3/3** live parity at `seq 4996, 5000, 5005` on `2026-12-22`), invalidating on `reset()`, leadership acquisition, DB errors, or an external `current_cycle` change (`checkCurrentCycle: true` inside the existing `FOR UPDATE` lock).
- **Compact WebSocket scoreboard frames:** WS `scoreboard` messages omit `innings1`, `innings2`, and `recentBalls` (`4,997 B` → `331–333 B`, **93.3% smaller**), and `perMessageDeflate` is pinned to `false`. HTTP `GET /api/matches/:id/scoreboard` continues returning the full payload.
- **Two-bucket chat rate limit:** Only **allowed** messages count toward the `5 / 10s` chat limit (so an accidental `422` never steals a clean message slot). A separate looser `20 / 10s` cap on **blocked** attempts runs before LLM moderation so abuse spam cannot flood the LLM API. (Live-verified `2026-12-22`: `422`, then `[201, 201, 201, 201, 201, 429]`.)
- **Ball retention (latest 4 cycles):** A periodic job (`server/src/matches/retention.ts`) runs every 10 minutes and deletes `balls` older than the most recent 4 cycles while never deleting the current cycle, `predictions`, or `over_results`. This bounds replay size (~1,000 rows max) for fast `since=0` catch-ups and keeps `MAX(seq)` monotonic; clients reconnecting with a `since` older than the oldest kept ball replay cleanly from the oldest kept ball without duplicates. Trade-off: ball-by-ball history older than 4 cycles is no longer retrievable.
- **Hybrid commentary & daily quota reserve:** Calling an LLM on every 3-second delivery (~20 req/min) exhausts Groq's free-tier allowance (10 req/min, 100 req/day on `openai/gpt-oss-20b`) in minutes. Gating commentary to notable deliveries, 1 call/15s, and remaining daily quota `> 60` keeps Ask, chat moderation, and innings summary responsive. Ask and the innings summary used the LLM live (summary `source: "llm"` on `2026-12-22`). On HTTP `429`, all LLM calls pause until `retry-after` (min 60s). Trade-off: every ball gets a grounded template line; LLM wording for notable balls is budget-limited (`2026-12-22`: `seq 3992` accurate, `seq 3989` hallucinated before the `df4a1f3` validator fix; `2026-12-24` pre-window history had 1 `llm` line, `seq 56599`). A 15-minute live watch on `2026-12-22` found `0` of `302` commentary lines from the LLM (all `88` notable balls were template), and a second 15-minute live watch after the 20-minute TTL fix (`7079cee`) on `2026-12-24` found **`0` llm, `300` template** (`98` notable; cause not checked in Render logs).
- **Plain SQL (`pg`) vs. ORM:** Zero abstraction magic and easy to explain in a walkthrough, with more manual row-mapping code.

## Verified Feature Status Snapshot (2026-12-24)

Numbering matches the problem spec (`M1` auth, `M2` live feed and scoreboard, `M3` realtime, `M4` predictions, `M5` chat and moderation, `M6` AI, `M7` product quality).

- **Done (verified locally + live):** M1 (auth signup/login/roles, `simulate` `401`/`403`, and live admin `POST /simulate 200` verified `2026-12-23`), M2 (live feed, match array, restart resume, scoreboard parity **3/3**), M4 (predictions + duplicate `409` + leaderboard; manually verified `2026-12-23`), M5 (two-bucket chat `422` + `5×201` + `429`; live manual check `2026-12-23`: normal message `"allowed by llm"`, abusive message rejected), G2 (innings 1 and 2 summaries show correct cycle, innings, and 3 highlights; persistent "Last completed innings" box updates and stays after reload — verified `2026-12-23`; **21 files / 131 tests**; earlier single-call check on `2026-12-22` showed `source: "llm"`, while the `2026-12-23` manual check did not record LLM vs template source).
- **Partial (honest gaps):** M3 (realtime WS hub and hard-drop reconnect replay pass with `0` missed and `0` duplicates, and `2026-12-22` runs hit `max` 678/751/21 ms; however, in 3 live 50-client × 30s load runs on `2026-12-24`, `max` was **`2538ms` (fail)**, **`6987ms` (fail)**, and **`830ms` (pass)** with `p50` `6–11ms` and `0` missed / `0` dupes, after two earlier run-3 attempts failed with `fetch failed` — delivery is gapless, the 1s target is **not met consistently**, and the cause of the spikes is **not proven**), M6 (Ask verified live `2026-12-23` and used LLM earlier; commentary is partial: every ball gets a grounded template line, LLM wording for notable balls is budget-limited, a `2026-12-22` 15-minute live watch found `0` of `302` LLM lines, and a `2026-12-24` 15-minute live watch after `7079cee` found **`0` llm, `300` template** [`98` notable; pre-window history had 1 `llm` line, `seq 56599`]), M7 (360px layout and keyboard navigation passed `2026-12-23`; loading, empty and error states, and screen reader are not verified), G1 (Redis mock-tested only — not tested with 2 live instances), Bonus (last scoreboard stays visible offline `2026-12-23`; wicket notifications and app install are not verified).
- Full table and proofs live in [`README.md`](../README.md).

## What Breaks First at 100,000 Fans

1. **Socket memory & file descriptors (~20k–50k — untested estimate for a larger server, not the Render free instance):** One Node process hits RAM and `ulimit -n` limits before CPU saturates when holding tens of thousands of open TLS/WebSocket connections.
2. **Per-socket send loop & outbound bandwidth (including chat fan-out):** Even though each ball is `JSON.stringify`-ed once, iterating over 100k sockets synchronously on one event loop causes tail latency spikes; **every chat message must also be sent to every connected fan**, multiplying outbound frames during busy moments, and slow mobile clients buffer in RAM unless evicted via `ws.bufferedAmount`.
3. **Postgres reconnect storms:** If 50k fans reconnect simultaneously after a blip, 50k `SELECT * FROM balls WHERE seq > since` queries hit Postgres at once (client backoff + jitter helps, but doesn't eliminate the DB spike).
4. **LLM rate limits on interactive features:** Commentary is generated **once per ball** (not once per fan) and persisted in Postgres, so fan count does not multiply commentary calls. However, **Ask-the-Match and chat moderation call the LLM per request**, so free-tier LLM limits are hit very early with many fans; when exhausted or paused, moderation falls back to local rules (and Ask falls back to the keyword intent matcher + template answers).

**Fixes at scale (not built in this hackathon repo):** horizontal Node pods behind a load balancer with live Redis Pub/Sub, slow-consumer eviction (`ws.bufferedAmount`), an in-memory/Redis ring buffer of the latest ~200 balls for replay, snapshot-plus-delta catch-up, CDN for static files, and batched broadcast frames.
