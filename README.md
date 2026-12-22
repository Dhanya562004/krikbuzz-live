# Krikbuzz Live

A real-time cricket match centre built for a solo 5-day hackathon round.

- **Single deployable service:** Express + `ws` serves the built React app (`client/dist`), REST API (`/api/*`), and WebSocket hub (`/ws`) from one URL and port.
- **Database:** PostgreSQL with plain SQL (`pg`, no ORM). Schema in [`db/schema.sql`](db/schema.sql) is applied idempotently on every boot.
- **Optional scaling layer:** When `REDIS_URL` is set, Redis powers pub/sub fan-out, a distributed simulator leader lock, and a shared chat rate limiter. Without `REDIS_URL`, the server runs seamlessly in single-instance mode.

## Live Deployment

- **Live URL:** https://krikbuzz-live-hhv8.onrender.com
- **Test logins:**
  - **Fan account:** Sign up directly on the site (or `POST /api/auth/signup` with `{ email, password, name }`). Signups always receive role `"fan"`.
  - **Admin account:** Configured via `ADMIN_EMAIL` and `ADMIN_PASSWORD` environment variables. Default local dev email in `.env.example` is `admin@krikbuzz.live`. **The production admin password is set on the server** (Render Environment Variables) and is never committed to git.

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

## Feature Status (Truth-Checked)

| ID | Feature | Status | Proof (file / test / command) & Honest Notes |
|----|---------|--------|----------------------------------------------|
| M1 | Auth (JWT signup/login, roles, admin seed, auth rate limit) | **partial** | `server/src/auth/*`, `server/tests/phase1.contract.test.ts` (`11/11`). Live `signup` `201`, dup `409`, `login` `200`/`401` same msg, `simulate` `401`/`403` verified. **Live admin `POST /simulate 200` not verified** (prod admin password not used in automated check). |
| M2 | Match list, ball simulator (3s T20, cycles, restart resume) | **done** | `server/src/matches/simulator.ts`, `server/src/matches/store.ts`, `server/tests/phase2.contract.test.ts` (`6/6`), `server/tests/unit/simulator.test.ts` (`6/6`). Live Render verified at `CYCLE=9 LAST_SEQ=2010` (`GET /api/matches/demo/scoreboard`). |
| M3 | Pure `computeScoreboard` (wides, no-balls, wickets, `12.3`, RR w/ 0-ball guard) | **done** | `server/src/matches/scoreboard.ts`, `server/tests/unit/scoreboard.test.ts` (`7/7`). All 1,312 live DB rows audited against running totals (`0` scoreboard math bugs; 3 innings-1 final-ball commentary bugs fixed in `2792b42`). |
| M4 | Realtime WS hub (buffer-then-flush replay, single stringify, reconnect) | **done** | `server/src/realtime/wsHub.ts`, `client/src/hooks/useMatchSocket.ts`, `server/tests/phase3.ws.test.ts` (`4/4`). Live `scripts/loadtest.ts` (50 clients, 60s concurrent): `p50 5ms, p95 204ms, max 870ms`, `0` missed, `0` dupes. Live `scripts/reconnect-test.ts` (concurrent): `1,760` contiguous balls (`1..1760`). |
| M5 | Next-over predictions (lock on ball 1, unique constraint, 10/3/0, leaderboard) | **done** | `server/src/predictions/*`, `server/tests/unit/predictions.test.ts` (`3/3`), `server/tests/phase4.contract.test.ts` (`6/6`, incl. 5-parallel race test). Live `201` + `409 DUPLICATE_PREDICTION` + `GET /leaderboard` `200` verified. |
| M6 | Fan chat (5 allowed / 10s, 20 blocked / 10s, XSS escape, local + LLM moderation) | **partial** | `server/src/chat/*`, `server/tests/unit/rateLimit.test.ts` (`4/4`), `server/tests/unit/moderation.test.ts` (`7/7`), `server/tests/phase5.contract.test.ts` (`7/7`). Live `422` + `429` (`Retry-After`) verified. **Two-bucket limit (`6e88d16`) is committed locally and not yet deployed to Render; live LLM moderation is not verified.** |
| M7 | AI commentary + grounded Ask-the-Match + prompt-injection guard | **partial** | `server/src/ai/commentary.ts`, `server/src/ai/commentaryCheck.ts`, `server/src/ai/llmClient.ts`, `server/src/ai/ask.ts`, `server/src/ai/verify.ts`, `server/tests/unit/ai.test.ts`, `server/tests/unit/llmClient.test.ts`, `server/tests/phase6.contract.test.ts`. Commentary is **hybrid** (`"llm"` / `"template"`, shown as a badge in the feed) to stay within free-tier limits (10 req/min, 100 req/day on Groq `openai/gpt-oss-20b`). |
| G1 | Redis pub/sub, distributed simulator lock, shared rate limit | **partial** | `server/src/redis/*`, `server/tests/unit/redis.test.ts` (`4/4`). **Unit-tested with mocks only; NOT tested against a real Redis server or 2 live instances.** |
| G2 | 3-highlight grounded innings summary | **partial** | `server/src/ai/summary.ts`, `server/tests/unit/summary.test.ts` (`4/4`), `server/tests/phase7.contract.test.ts` (`2/2`). Live `GET /api/matches/demo/summary` returns 3 grounded highlights, **but `source: "template"` (live LLM phrasing not verified).** |
| Bonus | PWA manifest, service worker, offline scorecard cache, wicket alerts | **partial** | `client/public/manifest.webmanifest`, `client/public/sw.js`, `client/src/components/WicketNotifyToggle.tsx`. HTTP `200` confirmed on `/sw.js` and `/manifest.webmanifest`. **Offline mode, installability, and wicket Notification popups NOT tested in a real browser.** |

## AI Usage Log

| Tool | What It Was Used For | What Was Changed / Verified by Hand |
|------|----------------------|--------------------------------------|
| Antigravity AI coding assistant (Gemini) | Planning phases, writing server/client TypeScript, SQL schema, unit/contract tests, loadtest/reconnect scripts, and docs (`ARCHITECTURE.md`, `API.md`, `WALKTHROUGH.md`, `LEARN.md`) | Fixed Docker Postgres host port clash (`5432 -> 5433`), fixed contract test import paths, fixed Express v5 `req.params.id` typing, fixed `phase4` test assertion (Alice's 13 pts), fixed `redis.test.ts` mock `eval` arg index, added Ask input clear (`636288b`), fixed innings-break `0/0` commentary / empty summary / stale scoreboard (`2792b42`), optimized `wsHub.ts` (`07569e2`, `074d0c7`), implemented two-bucket chat limit (`6e88d16`), ran live Render checks & git history secret scan |

## AI Budget & Hybrid Commentary

Because the Groq free plan for `openai/gpt-oss-20b` allows only **10 requests/minute** and **100 requests/day**, commentary is intentionally **hybrid** (`commentarySource`: `"llm"` or `"template"`, labelled `AI` or `Template` in the UI):

- **Daily quota tracking:** `OpenAiCompatClient` reads `x-ratelimit-remaining-requests` (remaining daily calls), `x-ratelimit-remaining-tokens`, and `429 retry-after` headers on every response and stores them in memory.
- **Priority order:** Ask-the-Match, chat moderation, and innings summary always have first call on the budget.
- **Commentary gating:** Commentary calls the LLM only when remaining daily requests are **> 60** (leaving a 60-request reserve), the ball is **notable** (wicket, six, four, or 6th legal ball of an over), **and** at most **1 commentary call per 15 seconds**. Otherwise it immediately uses the deterministic template without calling the provider.
- **429 circuit pause:** On HTTP `429`, all LLM calls pause until `retry-after` (minimum 60 seconds) and use deterministic fallbacks (template commentary, keyword intent matcher, local moderation) with no wasted failing requests. State changes log once: `llm budget: paused until ...` and `llm budget: resumed`.

## Known Limitations

- **Hybrid commentary on free-tier limits:** Because Groq's free plan caps `openai/gpt-oss-20b` at 10 req/min and 100 req/day, non-notable deliveries (and all deliveries once remaining daily requests drop to `<= 60` or during a `429` pause) use deterministic templates rather than the LLM. Each ball displays its `AI` or `Template` label honestly.
- **Render Free cold starts:** The free instance sleeps after ~15 minutes of inactivity (~30–60s cold start; simulator pauses while asleep and resumes cleanly from `MAX(seq)` on wake).
- **No real-browser / incognito pass yet:** Chrome remote debugging (`DevToolsActivePort`) is unavailable in this environment, so incognito UI login, 360px layout, keyboard focus, PWA offline mode, and wicket notifications require a manual browser check.
- **Redis tested with mocks only:** Needs a live Redis instance (`REDIS_URL`) and 2 running server processes to verify multi-instance pub/sub and leader lock end-to-end.
- **Unpushed local commit:** `6e88d16` (two-bucket chat rate limit) is committed locally and not yet pushed to `origin/main` / deployed on Render.
- **Three backend files slightly exceed 320 lines:** `server/src/ai/ask.ts` (416 lines), `server/src/realtime/wsHub.ts` (344 lines), and `server/src/matches/simulator.ts` (341 lines).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture, data model, and scaling trade-offs
- [`docs/API.md`](docs/API.md) — Exact REST & WebSocket contract
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Decisions made on spec ambiguities
- [`docs/LEARN.md`](docs/LEARN.md) — Plain-English guide to every file
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) — Answers to the 3 walkthrough questions
