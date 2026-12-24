<div align="center">

# Krikbuzz Live

**Real-time cricket match centre — built for a solo 5-day hackathon round.**

[![Live Demo](https://img.shields.io/badge/live-krikbuzz--live--hhv8.onrender.com-22c55e?style=flat-square)](https://krikbuzz-live-hhv8.onrender.com)
[![Node 20](https://img.shields.io/badge/node-20-339933?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178c6?style=flat-square&logo=typescript&logoColor=white)](server/tsconfig.json)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-plain%20SQL-4169e1?style=flat-square&logo=postgresql&logoColor=white)](db/schema.sql)
[![Tests](https://img.shields.io/badge/tests-131%20passing%20(21%20files)-16a34a?style=flat-square)](#run-tests--load-tests)

[Live App](https://krikbuzz-live-hhv8.onrender.com) · [Architecture](docs/ARCHITECTURE.md) · [API Contract](docs/API.md) · [Decisions](docs/DECISIONS.md) · [Walkthrough](docs/WALKTHROUGH.md)

</div>

---

## What It Is

**Krikbuzz Live** streams a continuous simulated T20 cricket match (`demo`) in real time from a **single deployable Node 20 service** — Express + `ws` serves the built React PWA (`client/dist`), REST API (`/api/*`), and native WebSocket hub (`/ws`) from one URL and port.

- **Gapless live feed:** Every ball gets a strictly increasing `seq` in PostgreSQL (`SELECT ... FOR UPDATE`), commits **before** broadcasting, and replays cleanly on reconnect with a buffer-then-flush WebSocket hub.
- **Computed scoreboard + O(1) cache:** Pure `computeScoreboard(balls)` is the source of truth; an in-memory incremental cache (`applyBallToScoreboard`) and compact `331–333 B` WebSocket frames keep fan-out fast on Render Free (0.1 vCPU).
- **Predictions & leaderboard:** Next-over run-bucket predictions (`0-5`, `6-10`, `11+`), transactional locking, Postgres `UNIQUE` constraints, idempotent scoring (`10 / 3 / 0`), and live leaderboard pushes.
- **Fan chat & moderation:** Two-bucket sliding-window rate limit (`5` allowed / `20` blocked per `10s`), HTML escaping, fast local abuse checks, and an isolated moderation LLM model (`LLM_MODERATION_MODEL`).
- **Grounded AI & summaries:** Whitelisted-intent Ask-the-Match, event/player/number-checked hybrid commentary (`AI` / `Template`), and auto-built cached 3-highlight innings summaries with a persistent **"Last completed innings"** box.
- **Optional scaling layer:** Set `REDIS_URL` to enable Redis Pub/Sub, distributed simulator leader lock, and a shared chat rate limiter (unit-tested with mocks; not tested with 2 live instances). Runs seamlessly without Redis in single-instance mode.

---

## Live Deployment & Test Logins

- **Live URL:** **https://krikbuzz-live-hhv8.onrender.com**
- **Demo-only logins:**

| Role | Email | Password |
|------|-------|----------|
| Admin (demo-only) | `admin@example.com` | `Orbit#72Mango!River9` |
| Fan (demo-only) | `demofan@example.com` | `demofan@2026#Play92` |

  *(If an admin stops the simulator via `POST /api/matches/demo/simulate`, it automatically restarts after **5 minutes** so the demo match never stays stuck.)*

---

## Run Locally in 3 Commands

```bash
docker compose up -d
cp .env.example .env   # then set a strong random JWT_SECRET
npm install && npm run build && npm start
```

> **Windows note:** `docker-compose.yml` maps PostgreSQL to host port `5433` (`5433:5432`) so it does not collide with an existing local PostgreSQL service on port `5432`.

Open **http://localhost:3000**.

---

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

---

## Run Tests & Load Tests

```bash
npm test                                                                     # Full unit + Postgres + WS suite (21 files, 131 tests)
npm run test:unit                                                            # DB-free unit tests only
npx tsx scripts/loadtest.ts https://krikbuzz-live-hhv8.onrender.com demo 50  # 50-client WS fan-out benchmark
npx tsx scripts/reconnect-test.ts https://krikbuzz-live-hhv8.onrender.com    # Hard-drop disconnect + replay gap/dupe check
```

---

## Architecture

```mermaid
flowchart LR
  Client["React PWA Client (client/dist)"] -- "REST + WS /ws" --> App["Express + ws (Node 20)"]
  App --> PG["PostgreSQL (plain SQL)"]
  App -. "optional REDIS_URL" .-> Redis["Redis Pub/Sub + Lock"]
  App -. "optional LLM_API_KEY" .-> LLM["OpenAI-compatible LLM"]
```

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the full diagram, data model, trade-offs, and what breaks first at 100,000 fans.

---

## Feature Status (Truth-Checked — 2026-12-24)

Numbering matches the problem spec (`M1` auth, `M2` live feed and scoreboard, `M3` realtime, `M4` predictions, `M5` chat and moderation, `M6` AI, `M7` product quality).

| ID | Feature | Status | Proof (file / test / command / date) | Honest Limitation |
|----|---------|--------|--------------------------------------|-------------------|
| M1 | Auth (JWT signup/login, DB roles, admin seed, auth rate limit) | **done** | `server/tests/phase1.contract.test.ts` (`11/11`); live contract burst (`2026-12-22`, `14/14` passed): `signup` returned `201` (ignores `role: "admin"`), `login` `200`/`401 INVALID_CREDENTIALS`, `simulate` `401`/`403`; live manual verification (`2026-12-23`): signup worked and admin `POST /simulate` returned `200`. | Auth brute-force rate limiter (`20 / 15 min` per IP) is in memory only (not shared across multiple instances). |
| M2 | Live feed and scoreboard (match array, 3s T20 simulator, auto-resume, cycles, pure `computeScoreboard` + O(1) cache) | **done** | `server/tests/phase2.contract.test.ts` (`6/6`), `server/tests/unit/simulator.test.ts` (`7/7`, incl. 5-min auto-resume), `server/tests/unit/scoreboard.test.ts` (`8/8`, incl. full 2-innings parity); live `GET /api/matches` top-level array, restart resume (`4895 -> 4896`, `gaps: []`), and exact-`lastSeq` parity **3/3** (`seq 4996, 5000, 5005`, `2026-12-22`). | Render Free (0.1 vCPU) sleeps after ~15 min idle, pausing the simulator until woken. In-memory cache does not detect manual row edits inside the current cycle. |
| M3 | Realtime (WS hub, buffer-then-flush replay, compact frames, reconnect) | **partial** | `server/tests/phase3.ws.test.ts` (`4/4`); live `scripts/reconnect-test.ts` (`2026-12-22`, hard drop + 10s offline): **PASS** (`8892..8896`, 5 missed balls); 3 live 50-client × 30s load runs (`2026-12-22`): `max` `678ms`, `751ms`, `21ms` (`0` missed, `0` dupes); 3 live 50-client × 30s load runs (`2026-12-24`): `max` **`2538ms` (fail)**, **`6987ms` (fail)**, **`830ms` (pass)**, `p50` `6–11ms`, `0` missed, `0` dupes (two earlier attempts at run 3 failed with `fetch failed`). | Delivery is gapless (`0` missed, `0` dupes), but the 1s target is **not met consistently** on live runs. Cause of the latency spikes is not proven. |
| M4 | Predictions (lock on ball 1, unique constraint, 10/3/0, leaderboard) | **done** | `server/tests/unit/predictions.test.ts` (`3/3`), `server/tests/phase4.contract.test.ts` (`6/6`, incl. 5-parallel race test); live contract burst (`2026-12-22`): `201` + `409 DUPLICATE_PREDICTION` + `/predictions/mine 200` + `/leaderboard 200`; predictions manually verified live (`2026-12-23`). | Scoring runs fire-and-forget after commit; a transient DB error inside the async callback is logged without automatic retry. |
| M5 | Chat and moderation (two-bucket 5 allowed / 20 blocked per 10s, XSS escape, local + isolated LLM moderation) | **done** | `server/tests/unit/rateLimit.test.ts` (`4/4`), `server/tests/unit/moderation.test.ts` (`8/8`, incl. personal harassment + banter checks & decision logs), `server/tests/phase5.contract.test.ts` (`7/7`); live contract burst (`2026-12-22`): `422` + `[201, 201, 201, 201, 201, 429]`; live manual check (`2026-12-23`): chat worked, Render log showed normal message `"allowed by llm"`, and an abusive message was rejected. | `blockedLimiter` (20 / 10s) is in-memory only; only `allowedLimiter` switches to Redis when `REDIS_URL` is set. Still falls back open to local rules if the moderation LLM is unavailable or paused. |
| M6 | AI (commentary + grounded Ask-the-Match + prompt-injection guard) | **partial** | `server/tests/unit/ai.test.ts` (`23/23`), `server/tests/unit/llmClient.test.ts` (`8/8`), `server/tests/phase6.contract.test.ts` (`5/5`); Ask manually verified live (`2026-12-23`) and returned live LLM phrasing earlier (`2026-12-22`: `"Aarav Nair scored 39 runs off 33 balls."`, refusals `200`). | **partial: every ball gets a grounded template line; LLM wording for notable balls is budget-limited and rarely appears live (`2026-12-22`: `seq 3992` accurate, `seq 3989` hallucinated before `df4a1f3`; pre-window history on `2026-12-24` had 1 `llm` line, `seq 56599`).** A 15-minute live watch after the `7079cee` TTL fix (`2026-12-24`) found **0 llm, 300 template** (`98` notable). |
| M7 | Product quality (mobile 360px, loading/empty/error states, keyboard, screen reader) | **partial** | Components built in `client/src/components/*` and `client/src/styles.css`; **360px layout and keyboard navigation manually verified on live site (`2026-12-23`).** | **Loading, empty and error states, and screen reader are NOT verified.** |
| G1 | Redis pub/sub, distributed simulator lock, shared rate limit | **partial** | `server/src/redis/*`, `server/tests/unit/redis.test.ts` (`4/4`, `2026-12-22`). | Unit-tested with mocks only; **Redis with 2 instances is NOT verified**. |
| G2 | 3-highlight grounded innings summary (ordinal over wording, auto-generated, cached, persistent "Last completed innings" box) | **done** | `server/tests/unit/summary.test.ts` (`6/6`), `server/tests/unit/panelFreshness.test.ts` (`7/7`), `server/tests/phase7.contract.test.ts` (`3/3`); live single-call check on `92d8eb9` (`2026-12-22`): `200`, `source: "llm"`, `"The best over was the 7th over, yielding 23 runs"`; live manual check (`2026-12-23`): innings 1 and 2 summaries appear with correct cycle, innings, and 3 highlights, and **"Last completed innings"** updates and stays after reload. | Still subject to Groq free-tier limits (10 req/min, 100 req/day); falls back to grounded template highlights on `429`, timeout, or ungrounded numbers. The `2026-12-23` manual summary check did not confirm whether the LLM or template wrote those specific highlights. |
| Bonus | PWA manifest, service worker, offline scorecard cache, wicket alerts | **partial** | `client/public/manifest.webmanifest`, `client/public/sw.js`, `client/src/components/WicketNotifyToggle.tsx`; **live manual check (`2026-12-23`): the last scoreboard stays visible offline.** | **Wicket notifications and app install are NOT verified.** |

---

## AI Budget & Hybrid Commentary

Because the Groq free plan for `openai/gpt-oss-20b` allows only **10 requests/minute** and **100 requests/day**, commentary is intentionally **hybrid** (`commentarySource`: `"llm"` or `"template"`, labelled `AI` or `Template` in the UI):

- **Daily quota tracking:** `OpenAiCompatClient` reads `x-ratelimit-remaining-requests` (remaining daily calls), `x-ratelimit-remaining-tokens`, and `429 retry-after` headers on every response and stores them in memory with a **20-minute TTL** (`7079cee`).
- **Priority order:** Ask-the-Match, chat moderation (on its own `LLM_MODERATION_MODEL` client), and innings summary always have first call on the budget.
- **Commentary gating:** Commentary calls the LLM only when remaining daily requests are **> 60** (leaving a 60-request reserve), the ball is **notable** (wicket, six, four, or 6th legal ball of an over), **and** at most **1 commentary call per 15 seconds**. Otherwise it immediately uses the deterministic template without calling the provider.
- **429 circuit pause:** On HTTP `429`, all LLM calls pause until `retry-after` (minimum 60 seconds) and use deterministic fallbacks (template commentary, keyword intent matcher, local moderation) with no wasted failing requests. State changes log once: `llm budget: paused until ...`, `llm budget: commentary paused, remaining N <= 60`, `llm budget: commentary resumed`, and `llm budget: resumed`.

---

## AI Usage Log

| Tool | What It Was Used For | Changes and verification |
|------|----------------------|--------------------------|
| Antigravity AI coding assistant (Gemini) | Planning phases, writing server/client TypeScript, SQL schema, unit/contract tests, loadtest/reconnect scripts, and docs (`ARCHITECTURE.md`, `API.md`, `DECISIONS.md`, `LEARN.md`, `WALKTHROUGH.md`) | **AI-written & repo fixes:** Postgres port `5432 -> 5433`, contract test imports & Express v5 typing, `phase4`/`redis.test.ts` test fixes, Ask input clear (`636288b`), innings-break/freshness fixes (`2792b42`, `09949eb`), two-bucket chat limit (`6e88d16`), 4-cycle retention (`1356848`), commentary event/player/number checks (`df4a1f3`), Groq `reasoning_effort: "low"` & budget gating (`47398e0`, `676dd70`), metrics/compact WS frames/incremental scoreboard (`182de6c`, `2bc5cc3`, `979846c`), `GET /api/matches` array (`e012283`), ordinal over wording (`92d8eb9`), 20m TTL fix (`7079cee`), isolated moderation model + auto-summary cache (`29d50f3`, `84bb207`), persistent "Last completed innings" box (`9caefaa`), 5-minute simulator auto-resume (`283dc51`). |
| Claude | Build and audit prompts, planning, and review | **Planning & audit guidance only:** no direct code commits or live deployments. |
| Groq API (`openai/gpt-oss-20b` & `qwen/qwen3.8-27b`) | Live runtime LLM provider for commentary (notable balls), Ask-the-Match, innings summary, and isolated chat moderation | **Automated checks:** probed `maxTokens`/reasoning behavior and `qwen/qwen3.8-27b` JSON moderation (`remReq: 99`), confirmed free-tier rate limits (`10 req/min`, `100 req/day`). |
| Checked by me (manual live checks, `2026-12-23`) | End-to-end verification on https://krikbuzz-live-hhv8.onrender.com | **Live manual checks only:** signup worked, admin `POST /simulate` (`200`), predictions, chat (`"allowed by llm"` in live log; abusive message rejected), Ask, innings 1 & 2 summaries + "Last completed innings" updating & persisting after reload, 360px layout, keyboard navigation, and last scoreboard staying visible offline. |

---

## Known Limitations

- **Hybrid commentary & Groq free-tier limits:** Partial: every ball gets a grounded template line; LLM wording for notable balls is budget-limited (`2026-12-22`: `seq 3992` accurate, `seq 3989` hallucinated before the `df4a1f3` validator fix; `2026-12-24` pre-window history contained 1 `llm` line, `seq 56599`). A 15-minute live watch on `2026-12-22` found **0 of 302** commentary lines from the LLM (all `88` notable balls were template). After deploying the 20-minute TTL fix (`7079cee`), a second 15-minute live watch on `2026-12-24` found **0 llm, 300 template** (`98` notable; cause not checked in Render logs). Ask and the innings summary used the LLM live (summary `source: "llm"` on `2026-12-22`).
- **Ball history retention:** Only the **latest 4 cycles** of balls are kept (pruned every 10 minutes by `server/src/matches/retention.ts`); older ball-by-ball history is deleted while keeping `seq` monotonic, predictions, and leaderboard points.
- **Live moderation verified manually (`2026-12-23`):** Live logs showed a normal message `"allowed by llm"` and an abusive message was rejected. `blockedLimiter` (20 / 10s) remains in-memory only, and moderation still falls back open to local rules if the moderation LLM is unavailable or paused.
- **Live latency & Render Free host (0.1 vCPU):** Sleeps after ~15 minutes of inactivity (~30–60s cold start; simulator pauses while asleep and resumes cleanly from `MAX(seq)` on wake). In 3 live 50-client × 30s load runs on `2026-12-24`, delivery was gapless (`0` missed, `0` duplicates, `p50` `6–11ms`), but max fan-out spread was **`2538ms` (fail)**, **`6987ms` (fail)**, and **`830ms` (pass)** — two earlier attempts at run 3 failed with `fetch failed` errors. Earlier `2026-12-22` post-optimization runs hit `678ms`, `751ms`, and `21ms` (an unoptimized run hit `1155ms`). The 1s target is **not met consistently**, and the cause of the spikes is **not proven**.
- **Not verified:** loading, empty and error states, screen reader, wicket notifications, app install, and Redis with 2 instances.
- **Four backend files exceed 320 lines:** `server/src/matches/simulator.ts` (476 lines), `server/src/ai/ask.ts` (427 lines), `server/src/matches/scoreboard.ts` (371 lines), and `server/src/realtime/wsHub.ts` (370 lines).

---

## Documentation

| Doc | Contents |
|-----|----------|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System diagram, invariants, data model, trade-offs, and 100k-fan bottlenecks |
| [`docs/API.md`](docs/API.md) | Exact REST & WebSocket contract with sample JSON shapes |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | 20 documented decisions on spec ambiguities & trade-offs |
| [`docs/LEARN.md`](docs/LEARN.md) | Plain-English guide to every file |
| [`docs/WALKTHROUGH.md`](docs/WALKTHROUGH.md) | Honest answers to the 3 core walkthrough questions |
