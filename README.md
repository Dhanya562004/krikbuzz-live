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
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_MODERATION_MODEL` | OpenAI-compatible LLM API (Gemini / Groq / OpenRouter); optional separate moderation model (`qwen/qwen3.8-27b`) keeps its own quota; leave `LLM_API_KEY` blank for deterministic fallbacks |
| `REDIS_URL` | Optional Redis URL (enables pub/sub, sim lock, and shared chat limiter) |

## Run Tests & Load Tests

```bash
npm test                                                                     # Full unit + Postgres + WS test suite (21 files, 128 tests)
npm run test:unit                                                            # DB-free unit tests only
npx tsx scripts/loadtest.ts https://krikbuzz-live-hhv8.onrender.com demo 50  # 50-client WS fan-out benchmark
npx tsx scripts/reconnect-test.ts https://krikbuzz-live-hhv8.onrender.com    # Hard-drop disconnect + replay gap/dupe check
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

## Feature Status (Truth-Checked — 2026-12-22)

Numbering matches the problem spec (`M1` auth, `M2` live feed and scoreboard, `M3` realtime, `M4` predictions, `M5` chat and moderation, `M6` AI, `M7` product quality).

| ID | Feature | Status | Proof (file / test / command / date) | Honest Limitation |
|----|---------|--------|--------------------------------------|-------------------|
| M1 | Auth (JWT signup/login, DB roles, admin seed, auth rate limit) | **partial** | `server/tests/phase1.contract.test.ts` (`11/11`); live contract burst (`2026-12-22`, `14/14` passed): `signup` `201` (ignores `role: "admin"`), `login` `200`/`401 INVALID_CREDENTIALS`, `simulate` `401`/`403`. | Live admin `POST /simulate 200` not run against Render (production admin password is kept server-side only). |
| M2 | Live feed and scoreboard (match array, 3s T20 simulator, cycles, restart resume, pure `computeScoreboard` + O(1) cache) | **done** | `server/tests/phase2.contract.test.ts` (`6/6`), `server/tests/unit/simulator.test.ts` (`6/6`), `server/tests/unit/scoreboard.test.ts` (`8/8`, incl. full 2-innings parity); live `GET /api/matches` top-level array, restart resume (`4895 -> 4896`, `gaps: []`), and exact-`lastSeq` parity **3/3** (`seq 4996, 5000, 5005`, `2026-12-22`). | Render Free (0.1 vCPU) sleeps after ~15 min idle, pausing the simulator until woken. In-memory cache does not detect manual row edits inside the current cycle. |
| M3 | Realtime (WS hub, buffer-then-flush replay, compact frames, reconnect) | **done** | `server/tests/phase3.ws.test.ts` (`4/4`); live `scripts/reconnect-test.ts` (`2026-12-22`, hard drop + 10s offline): **PASS** (`8892..8896`, 5 missed balls); 3 live 50-client × 30s load runs after CPU fixes (`2026-12-22`): `p50 8ms / p95 327ms / max 678ms`, `p50 8ms / p95 343ms / max 751ms`, `p50 3ms / p95 17ms / max 21ms` (`0` missed, `0` dupes). | On Render Free (0.1 vCPU), shared CPU and network jitter still cause tail latency spikes up to about **900 ms** across runs. |
| M4 | Predictions (lock on ball 1, unique constraint, 10/3/0, leaderboard) | **done** | `server/tests/unit/predictions.test.ts` (`3/3`), `server/tests/phase4.contract.test.ts` (`6/6`, incl. 5-parallel race test); live contract burst (`2026-12-22`): `201` + `409 DUPLICATE_PREDICTION` + `/predictions/mine 200` + `/leaderboard 200`. | Scoring runs fire-and-forget after commit; a transient DB error inside the async callback is logged without automatic retry. |
| M5 | Chat and moderation (two-bucket 5 allowed / 20 blocked per 10s, XSS escape, local + isolated LLM moderation) | **partial** | `server/tests/unit/rateLimit.test.ts` (`4/4`), `server/tests/unit/moderation.test.ts` (`8/8`, incl. personal harassment + banter false-positive checks & decision logs), `server/tests/phase5.contract.test.ts` (`7/7`). Live `422` + `[201, 201, 201, 201, 201, 429]` passed (`2026-12-22`). Separate `LLM_MODERATION_MODEL` (`qwen/qwen3.8-27b`) probed `200` valid JSON (`remReq: 99`). | Previous live non-blocklisted abuse test returned `201` because the shared client was `429`-paused; needs live re-test after setting `LLM_MODERATION_MODEL` on Render. `blockedLimiter` (20 / 10s) is in-memory only. |
| M6 | AI (commentary + grounded Ask-the-Match + prompt-injection guard) | **partial** | `server/tests/unit/ai.test.ts` (`23/23`), `server/tests/unit/llmClient.test.ts` (`8/8`), `server/tests/phase6.contract.test.ts` (`5/5`). **Ask and the innings summary used the LLM live (summary `source: "llm"` on `2026-12-22`; Ask `"Aarav Nair scored 39 runs off 33 balls."`, refusals `200`).** | **partial: every ball gets a grounded template line; LLM wording for notable balls is budget-limited and was only observed live on `2026-12-22` (`seq 3992` accurate; `seq 3989` hallucinated before the `df4a1f3` validator fix).** A 15-minute live watch on `2026-12-22` found `0` of `302` commentary lines from the LLM (all `88` notable balls were template) because of a stale budget cache. **20-minute TTL fix deployed (`7079cee`), not re-watched.** |
| M7 | Product quality (mobile 360px, loading/empty/error states, keyboard, screen reader) | **not verified** | Components built in `client/src/components/*` and `client/src/styles.css` (`aria-live`, `role="alert"`, skeletons, retry buttons, semantic landmarks). | **Not verified** in a real browser yet (Chrome remote debugging unavailable in this environment); needs manual 360px, keyboard, and screen-reader pass. |
| G1 | Redis pub/sub, distributed simulator lock, shared rate limit | **partial** | `server/src/redis/*`, `server/tests/unit/redis.test.ts` (`4/4`, `2026-12-22`). | Unit-tested with mocks only; **not tested against a live Redis server or 2 live instances**. |
| G2 | 3-highlight grounded innings summary (ordinal over wording, auto-generated & cached at innings end) | **done** | `server/tests/unit/summary.test.ts` (`6/6`), `server/tests/phase7.contract.test.ts` (`3/3`, incl. mid-over all-out with 0 viewers = 0 LLM calls & mid-over chase with 1 viewer = 1 LLM call + WS push + cached HTTP `GET /summary`); live single-call check on `92d8eb9` (`2026-12-22`): `200`, `source: "llm"`, `bestOver: { overDisplay: 7, runs: 23 }`, `"The best over was the 7th over, yielding 23 runs"`. | Still subject to Groq free-tier limits (10 req/min, 100 req/day); falls back to grounded template highlights on `429`, timeout, or ungrounded numbers. |
| Bonus | PWA manifest, service worker, offline scorecard cache, wicket alerts | **partial** | `client/public/manifest.webmanifest`, `client/public/sw.js`, `client/src/components/WicketNotifyToggle.tsx`; HTTP `200` confirmed earlier on `/sw.js` and `/manifest.webmanifest`. | **Offline PWA behaviour (DevTools Offline), installability, and wicket Notification popups are NOT verified in a real browser.** |

## AI Usage Log

| Tool | What It Was Used For | What Was Changed / Verified by Hand |
|------|----------------------|--------------------------------------|
| Antigravity AI coding assistant (Gemini) | Planning phases, writing server/client TypeScript, SQL schema, unit/contract tests, loadtest/reconnect scripts, and docs (`ARCHITECTURE.md`, `API.md`, `DECISIONS.md`, `LEARN.md`, `WALKTHROUGH.md`) | Fixed Docker Postgres host port clash (`5432 -> 5433`), fixed contract test import paths & Express v5 `req.params.id` typing, fixed `phase4` test assertion and `redis.test.ts` mock arg index, cleared Ask input only on success (`636288b`), fixed innings-break `0/0` commentary / summary refresh / stale scoreboard (`2792b42`, `09949eb`), split allowed/blocked chat rate limits (`6e88d16`), added 4-cycle retention (`1356848`), hardened commentary event/player/number-word checks (`df4a1f3`), added Groq `reasoning_effort: "low"` + budget-aware gating & `commentarySource` (`47398e0`, `676dd70`), added metrics / compact WS frames / incremental scoreboard (`182de6c`, `2bc5cc3`, `979846c`), changed `GET /api/matches` to array (`e012283`), added ordinal over wording (`92d8eb9`), deployed 20m TTL fix (`7079cee`), ran live Render checks (`2026-12-22`) |
| Groq API (`openai/gpt-oss-20b`) | Live runtime LLM provider for commentary (notable balls), Ask-the-Match, chat moderation, and innings summary | Probed token/reasoning behavior (raised `maxTokens` 400–600 and set `reasoning_effort: "low"`), verified live `summary` `source: "llm"` and `ask` phrasing on Render, tested non-blocklisted abuse moderation (`201`, see M5), observed free-tier rate limits (10 req/min, 100 req/day) |

## AI Budget & Hybrid Commentary

Because the Groq free plan for `openai/gpt-oss-20b` allows only **10 requests/minute** and **100 requests/day**, commentary is intentionally **hybrid** (`commentarySource`: `"llm"` or `"template"`, labelled `AI` or `Template` in the UI):

- **Daily quota tracking:** `OpenAiCompatClient` reads `x-ratelimit-remaining-requests` (remaining daily calls), `x-ratelimit-remaining-tokens`, and `429 retry-after` headers on every response and stores them in memory with a **20-minute TTL** (`7079cee`).
- **Priority order:** Ask-the-Match, chat moderation, and innings summary always have first call on the budget.
- **Commentary gating:** Commentary calls the LLM only when remaining daily requests are **> 60** (leaving a 60-request reserve), the ball is **notable** (wicket, six, four, or 6th legal ball of an over), **and** at most **1 commentary call per 15 seconds**. Otherwise it immediately uses the deterministic template without calling the provider.
- **429 circuit pause:** On HTTP `429`, all LLM calls pause until `retry-after` (minimum 60 seconds) and use deterministic fallbacks (template commentary, keyword intent matcher, local moderation) with no wasted failing requests. State changes log once: `llm budget: paused until ...`, `llm budget: commentary paused, remaining N <= 60`, `llm budget: commentary resumed`, and `llm budget: resumed`.

## Known Limitations

- **Hybrid commentary & Groq free-tier limits:** Partial: every ball gets a grounded template line; LLM wording for notable balls is budget-limited and was only observed live on `2026-12-22` (`seq 3992` accurate; `seq 3989` hallucinated before the `df4a1f3` validator fix). A 15-minute live watch on `2026-12-22` found `0` of `302` commentary lines from the LLM (all `88` notable balls were template) because of a stale budget cache. The 20-minute TTL fix is **deployed (`7079cee`), not re-watched**. Ask and the innings summary used the LLM live (summary `source: "llm"` on `2026-12-22`).
- **Live non-blocklisted moderation gap (fix deployed, re-test pending):** `"you are worthless and everyone here wishes you would leave"` returned `201` live on `2026-12-22` while the shared LLM client was `429`-paused. Fix isolates moderation onto `LLM_MODERATION_MODEL` with explicit decision logs and adds general personal-harassment fallback patterns; set `LLM_MODERATION_MODEL=qwen/qwen3.8-27b` on Render and re-test.
- **Render Free host (0.1 vCPU):** Sleeps after ~15 minutes of inactivity (~30–60s cold start; simulator pauses while asleep and resumes cleanly from `MAX(seq)` on wake). Tail latency on 50-client live WebSocket fan-out can spike up to about **900 ms** on shared CPU and network jitter (earlier unoptimized run hit `1155 ms`; 3 post-optimization runs hit `678 ms`, `751 ms`, `21 ms`).
- **Redis G1 not tested live:** Tested with unit mocks only; not verified against a real Redis server or 2 live instances.
- **M7 & Bonus not verified in a real browser:** Mobile 360px layout, keyboard focus, screen reader, DevTools Offline PWA, installability, and wicket notifications have not been tested in a real browser.
- **Live admin `POST /simulate 200` not verified:** Production admin password is set only on Render and was not used in automated live scripts.
- **Three backend files exceed 320 lines:** `server/src/ai/ask.ts` (427 lines), `server/src/realtime/wsHub.ts` (370 lines), and `server/src/matches/simulator.ts` (450 lines).

## Documentation

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — System architecture, data model, and scaling trade-offs
- [`docs/API.md`](docs/API.md) — Exact REST & WebSocket contract
- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Decisions made on spec ambiguities
- [`docs/LEARN.md`](docs/LEARN.md) — Plain-English guide to every file
- [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) — Answers to the 3 walkthrough questions
