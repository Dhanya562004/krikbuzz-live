# Krikbuzz Live

A real-time cricket match centre built for a solo 5-day hackathon round.

- **Single deployable service:** Express + `ws` serves the built React app (`client/dist`), REST API (`/api/*`), and WebSocket hub (`/ws`) from one URL and port.
- **Database:** PostgreSQL with plain SQL (`pg`, no ORM). Schema in [`db/schema.sql`](db/schema.sql) is applied idempotently on every boot.
- **Optional scaling layer:** When `REDIS_URL` is set, Redis powers pub/sub fan-out, a distributed simulator leader lock, and a shared chat rate limiter. Without `REDIS_URL`, the server runs seamlessly in single-instance mode.

## Live Deployment

- **Live URL:** https://krikbuzz-live-hhv8.onrender.com
- **Test logins:**
  - **Fan account:** Sign up directly on the site (or `POST /api/auth/signup` with `{ email, password, name }`). Signups always receive role `"fan"`.
  - **Admin account:** Configured via `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables (default local dev email in `.env.example` is `admin@krikbuzz.live`; production uses a custom `ADMIN_PASSWORD` — do not commit real production credentials).

## Run Locally in 3 Commands

```bash
docker compose up -d
cp .env.example .env   # then set a strong random JWT_SECRET
npm install && npm run build && npm start
```

> **Note:** `docker-compose.yml` maps PostgreSQL to host port `5433` (`5433:5432`) so it does not collide with an existing local Windows PostgreSQL service on port `5432`.

Open `http://localhost:3000`.

## Environment Variables (`.env.example`)

Copy [`.env.example`](.env.example) to `.env` for local runs. All values in `.env.example` are placeholders only:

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
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible LLM API (Gemini / Groq / OpenRouter); leave `LLM_API_KEY` blank for deterministic fallbacks |
| `REDIS_URL` | Optional Redis URL (enables pub/sub, sim lock, and shared chat limiter) |

## Run Tests & Load Tests

```bash
npm test                                                                     # Full unit + Postgres + WS test suite
npm run test:unit                                                            # DB-free unit tests only
npx tsx scripts/loadtest.ts https://krikbuzz-live-hhv8.onrender.com demo 50  # 50-client WS fan-out benchmark
npx tsx scripts/reconnect-test.ts https://krikbuzz-live-hhv8.onrender.com    # Disconnect + replay gap/dupe check
```

## Architecture

```mermaid
flowchart LR
  Client["React PWA Client"] -- "REST + WS /ws" --> App["Express + ws (Node 20)"]
  App --> PG["PostgreSQL"]
  App -. "optional REDIS_URL" .-> Redis["Redis Pub/Sub + Lock"]
  App -. "optional LLM_API_KEY" .-> LLM["OpenAI-compatible LLM"]
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full diagram, data model, and scaling trade-offs (including what breaks first at 100,000 fans).

## Feature Status (Honest)

| ID | Feature | Status | Notes |
|----|---------|--------|-------|
| M1 | Auth (JWT signup/login, roles, admin seed, auth rate limit) | **done** | Tested locally + live (`201`, `409`, `401` same msg, `200`, role escalation blocked). Live admin `POST /simulate` `200` not run without custom prod password |
| M2 | Match list, ball simulator (3s T20, cycles, restart resume) | **done** | Verified locally (restart resume) and live on Render (`cycle 1 -> 2`, `seq` monotonic through `265+`) |
| M3 | Pure `computeScoreboard` (wides, no-balls, wickets, `12.3`, RR w/ 0-ball guard) | **done** | Unit tests pass; live scoreboard returns accurate runs, wickets, overs, RR |
| M4 | Realtime WS hub (buffer-then-flush replay, single stringify, reconnect) | **done** | Live 50-client `loadtest.ts` passed (`p50 2ms, p95 72ms, max 156ms`, 0 missed, 0 dupes); live `reconnect-test.ts` passed (`248` contiguous balls) |
| M5 | Next-over predictions (lock on ball 1, unique constraint, 10/3/0, leaderboard) | **done** | Local concurrent 5-parallel race test passes; live `201` + `409 DUPLICATE_PREDICTION` verified |
| M6 | Fan chat (5 allowed / 10s rate limit, 20 blocked / 10s cap, XSS escape, local + LLM moderation) | **done** | Local tests pass (incl. 1 abusive + 5 clean = all `201`, and 21st abusive = `429`); live `422` + `429` (`Retry-After`) verified. Live LLM moderation not verified (fallback active on Render) |
| M7 | AI commentary + grounded Ask-the-Match + prompt-injection guard | **partial** | Guardrails, refusals, template fallbacks, and non-blocking broadcast verified locally & live; real LLM key is **not** active on Render yet (live responses came from deterministic templates) |
| G1 | Redis pub/sub, distributed simulator lock, shared rate limit | **partial** | Implemented and unit-tested with mocks only; **not** tested against a live Redis server |
| G2 | 3-highlight grounded innings summary | **done** | Returns 3 grounded highlights locally & live (`source: "template"` on Render until real LLM key is set) |
| Bonus | PWA manifest, service worker, offline scorecard cache, wicket alerts | **partial** | Built and served (`200` on `/sw.js` and `/manifest.webmanifest`), **not** interactively verified in a real browser |

## AI Usage Log

| Tool | What It Was Used For | What Was Changed / Verified by Hand |
|------|----------------------|--------------------------------------|
| Antigravity AI coding assistant (Gemini) | Planning phases, writing server/client TypeScript, SQL schema, unit/contract tests, loadtest/reconnect scripts, and docs (`ARCHITECTURE.md`, `API.md`, `WALKTHROUGH.md`, `LEARN.md`) | Fixed Docker Postgres host port clash (`5432 -> 5433`), fixed contract test import paths, fixed Express v5 `req.params.id` typing, fixed `phase4` test assertion (Alice's cumulative 13 pts), fixed `redis.test.ts` mock `eval` arg index, ran real Postgres + live Render contract/WS/reconnect checks, audited git history for secrets |

## Known Limitations

- **Render Free cold starts:** The free instance sleeps after ~15 minutes of inactivity (~30–60s cold start; simulator pauses while asleep and resumes cleanly from `MAX(seq)` on wake).
- **Real LLM key not yet verified on Render:** Set `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` on Render to verify live LLM commentary, moderation, Ask phrasing, and summaries.
- **No automated incognito/browser pass yet:** Chrome remote debugging (`DevToolsActivePort`) is unavailable in this environment, so incognito UI login, 360px layout, keyboard focus, PWA offline mode, and wicket notifications require a manual browser check.
- **Redis tested with mocks only:** Needs a live Redis instance (`REDIS_URL`) to verify multi-instance pub/sub end-to-end.
- **Two backend files slightly exceed 300 lines:** `server/src/ai/ask.ts` (416 lines) and `server/src/matches/simulator.ts` (341 lines).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture, data model, and scaling trade-offs
- [`docs/API.md`](docs/API.md) — Exact REST & WebSocket contract
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Decisions made on spec ambiguities
- [`docs/LEARN.md`](docs/LEARN.md) — Plain-English guide to every file
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) — Answers to the 3 walkthrough questions
