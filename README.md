# Krikbuzz Live

A real-time cricket match centre built for a solo 5-day hackathon round.

- **Single deployable service:** Express + `ws` serves the built React app (`client/dist`), REST API (`/api/*`), and WebSocket hub (`/ws`) from one URL and port.
- **Database:** PostgreSQL with plain SQL (`pg`, no ORM). Schema in [`db/schema.sql`](db/schema.sql) is applied idempotently on every boot.
- **Optional scaling layer:** When `REDIS_URL` is set, Redis powers pub/sub fan-out, a distributed simulator leader lock, and a shared chat rate limiter. Without `REDIS_URL`, the server runs seamlessly in single-instance mode.

## Live Deployment Status

- **Live public URL:** _Pending — not deployed to a public cloud host yet._ No cloud CLI/account is configured in this workspace (`railway`, `flyctl`, `render`, `gcloud`, `aws`, and `doctl` are not installed; `az` is not logged in; no git remote is set).
- **Demo admin login (configured via env vars; change for production):**
  - Email: `admin@krikbuzz.live` (default `ADMIN_EMAIL` in `.env.example`)
  - Password: set via `ADMIN_PASSWORD` in `.env` (default local dev value is in `.env.example`; never commit real production credentials)

## Run Locally in 3 Commands

```bash
docker compose up -d
cp .env.example .env   # then set a strong random JWT_SECRET
npm install && npm run build && npm start
```

> **Note:** `docker-compose.yml` maps PostgreSQL to host port `5433` (`5433:5432`) so it does not collide with an existing local Windows PostgreSQL service on port `5432`.

Open `http://localhost:3000`.

## Environment Variables

See [`.env.example`](.env.example):

| Variable | Purpose |
|----------|---------|
| `DATABASE_URL` | PostgreSQL connection string |
| `TEST_DATABASE_URL` | Optional separate PostgreSQL DB for `npm test` |
| `JWT_SECRET` | Secret for signing JWTs (required, min 16 chars in production) |
| `JWT_EXPIRES_IN` | Token expiry (default `24h`) |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Idempotent seeded admin account on boot |
| `PORT` | HTTP server port (default `3000`) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `CORS_ORIGIN` | Allowed browser origin(s) in production |
| `BALL_INTERVAL_MS` | Ball simulator interval in ms (default `3000`) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible LLM API (Gemini / Groq / OpenRouter) |
| `REDIS_URL` | Optional Redis URL (enables pub/sub, sim lock, and shared chat limiter) |

## Run Tests & Load Tests

```bash
npm test                                                    # Full unit + Postgres + WS test suite
npm run test:unit                                           # DB-free unit tests only
npx tsx scripts/loadtest.ts http://localhost:3000 demo 50   # 50-client WS fan-out benchmark
npx tsx scripts/reconnect-test.ts http://localhost:3000     # Disconnect + replay gap/dupe check
```

## Architecture

```mermaid
flowchart LR
  Client["React PWA Client"] -- "REST + WS /ws" --> App["Express + ws (Node 20)"]
  App --> PG["PostgreSQL"]
  App -. "optional REDIS_URL" .-> Redis["Redis Pub/Sub + Lock"]
  App -. "optional LLM_API_KEY" .-> LLM["OpenAI-compatible LLM"]
```

Full module breakdown in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Feature Status Matrix (Honest)

| Feature | Status | Notes |
|---------|--------|-------|
| Health, Auth (JWT, roles, admin seed, rate limit), Matches API | **Implemented & tested** | Tested against local Docker Postgres |
| Continuous T20 ball simulator (3s loop, gapless `seq`, restart resume) | **Implemented & tested** | Verified across real process restart |
| Pure `computeScoreboard` (overs, run rate, extras, wickets, cycles) | **Implemented & tested** | Unit + contract tests |
| WS hub (buffering-during-replay, single stringify, heartbeat) | **Implemented & tested** | 50-client loadtest passed (`p50 3ms, p95 5ms, max 6ms`) |
| React Match Centre (reconnect backoff+jitter, dedupe, 360px, a11y) | **Implemented & built** | Build green; interactive browser check pending Chrome remote debugging |
| Next-over predictions (tx lock, unique constraint, idempotent scoring, live leaderboard) | **Implemented & tested** | Includes concurrent duplicate race test |
| Fan chat (5/10s rate limit, XSS escape, local + LLM moderation w/ 3s timeout) | **Implemented & tested** | Blocked messages never stored or broadcast |
| Non-blocking AI commentary (queue, circuit breaker, template fallback) | **Implemented & tested** | Verified live ball arrives before slow commentary |
| Grounded Ask-the-Match (whitelisted SQL intents, injection guard, verifier) | **Implemented & tested** | Always returns HTTP `200` including refusals |
| 3-highlight grounded innings summary | **Implemented & tested** | Verified against Postgres deliveries |
| Optional Redis pub/sub, simulator leader lock, shared rate limit | **Implemented & tested** | Mock unit tests + real Redis 7 smoke test (see Phase 8 report) |
| PWA manifest, service worker, offline scorecard cache, wicket alerts | **Implemented & built** | Not interactively verified in browser (Chrome remote debugging off) |
| Public cloud deployment (`wss://` + managed Postgres) | **Pending** | Requires user cloud host authorization & env configuration |

## Known Limitations

- **No public deployment yet:** Live URL checks (`wss://` behind proxy, incognito browser check, live 50-client loadtest) remain pending until hosted.
- **No browser automation run on this machine:** Chrome remote debugging (`DevToolsActivePort`) was unavailable, so 360px layout, keyboard focus, service worker offline mode, and wicket Notification popups need one manual pass in a real browser.
- **Single-process replay queries Postgres directly:** At very large reconnect storms (10,000+ simultaneous reconnects), recent balls should be cached in memory or Redis.
- **Two backend files slightly exceed 300 lines:** `server/src/ai/ask.ts` (416 lines) and `server/src/matches/simulator.ts` (341 lines).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture & invariants
- [`docs/API.md`](docs/API.md) — Exact REST & WebSocket contract
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Decisions made on spec ambiguities
- [`docs/LEARN.md`](docs/LEARN.md) — Plain-English guide to every file
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) — Answers to the 3 walkthrough questions
