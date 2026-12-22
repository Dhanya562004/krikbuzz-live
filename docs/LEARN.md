# LEARN.md — Walkthrough Study Notes

Plain-English guide to every file created in Krikbuzz Live, one line per file.

## Phase 1 — Foundation
- `package.json`: Connects the `server` and `client` folders as one project so one install and one test command work everywhere.
- `.gitignore`: Keeps generated build files, `node_modules`, and secret `.env` files out of git history.
- `.env.example`: Lists every environment setting the app needs (database, JWT secret, admin login, LLM, optional Redis) with safe example values.
- `docker-compose.yml`: Starts a local Postgres database with one command for development and testing.
- `Dockerfile`: Builds the React frontend and Node backend together into one container so there is only one URL to deploy.
- `db/schema.sql`: Defines all Postgres tables and indexes safely (`IF NOT EXISTS`) so the server can run it on every startup without losing data.
- `server/package.json`: Lists the backend libraries (Express, Postgres, WebSockets, JWT, Zod, Vitest) and backend scripts.
- `server/tsconfig.json`: Tells TypeScript how to compile backend source files into runnable JavaScript.
- `server/vitest.config.ts`: Configures Vitest to run backend unit and API tests reliably in sequence.
- `server/src/config.ts`: Reads and validates environment variables at startup and refuses to start in production without a real `JWT_SECRET`.
- `server/src/types.ts`: Shared TypeScript shapes for users, matches, balls, and prediction buckets.
- `server/src/errors.ts`: Standard error class and Express handler so every failure returns clean JSON `{ error, message }` without leaking stack traces.
- `server/src/db.ts`: Creates the Postgres connection pool, applies `db/schema.sql`, runs transactions safely, and creates the `"demo"` match row.
- `server/src/security/rateLimit.ts`: Simple sliding-window counter used to block too many requests on auth (and later chat).
- `server/src/auth/jwt.ts`: Creates and checks signed login tokens (JWTs).
- `server/src/auth/middleware.ts`: Protects private routes by verifying the JWT, loading the user's real role from Postgres, and blocking non-admins on admin routes.
- `server/src/auth/seed.ts`: Creates (or updates) the admin user on startup using `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
- `server/src/auth/routes.ts`: Implements `POST /api/auth/signup` (always creates a `"fan"`) and `POST /api/auth/login` (same error message for wrong email or password).
- `server/src/matches/store.ts`: Plain SQL helpers to read matches from Postgres.
- `server/src/matches/routes.ts`: Implements `GET /api/matches` so the UI and graders can list matches including `"demo"`.
- `server/src/app.ts`: Wires up security headers, CORS, JSON limits, `/api/health`, API routes, static React hosting, and error handling.
- `server/src/index.ts`: Entry point that loads config, prepares the database, starts the HTTP server, and shuts down cleanly on exit signals.
- `client/package.json`: Lists React and Vite packages for the frontend.
- `client/tsconfig.json`: TypeScript settings for React code.
- `client/vite.config.ts`: Configures Vite dev proxy (`/api` and `/ws` to port 3000) and production build output.
- `client/index.html`: The single HTML shell page that loads the React app.
- `client/src/main.tsx`: Mounts the React app into the HTML page.
- `client/src/App.tsx`: Minimal Phase 1 screen that fetches and displays matches from `/api/matches`.
- `client/src/styles.css`: Clean, mobile-first dark theme CSS with accessible button sizes and focus outlines.
- `server/tests/unit/config.test.ts`: Tests that production refuses to boot without a strong `JWT_SECRET`.
- `server/tests/unit/rateLimit.test.ts`: Tests the sliding-window rate limiter counts, expiry, and per-user isolation.
- `server/tests/phase1.contract.test.ts`: End-to-end API tests for `/api/health`, signup, duplicate email, role escalation attempt, login, admin login, and `/api/matches`.
- `docs/DECISIONS.md`: Records every design choice made where the prompt was ambiguous.
- `docs/LEARN.md`: This study sheet, updated after every phase.

## Phase 2 — Live Feed & Simulator
- `server/src/matches/teams.ts`: Holds invented fake team rosters and dismissal types so the simulator never uses real player names.
- `server/src/matches/scoreboard.ts`: Pure functions (`computeScoreboard`, `formatOvers`, `computeRunRate`, `isInningsComplete`) that calculate live score, overs, run rate, target, fall of wickets, and next open over from the `balls` list.
- `server/src/matches/store.ts`: Expanded with transactional `insertNextBall` (row-locked `MAX(seq)+1` so sequence numbers never skip or duplicate), `getBallsSince`, `getBallsForCycle`, `getMaxSeq`, and `startNewCycle`.
- `server/src/matches/simulator.ts`: Drives the `"demo"` T20 match forever at `BALL_INTERVAL_MS` (default 3s), rebuilds state from Postgres so restarts never break `seq`, wraps ticks in `try/catch`, saves each ball before notifying listeners, and exposes `start`, `stop`, `reset`, and `step`.
- `server/src/matches/routes.ts`: Added `GET /api/matches/:id/balls?since=`, `GET /api/matches/:id/scoreboard`, and admin-only `POST /api/matches/:id/simulate`.
- `server/tests/unit/scoreboard.test.ts`: Unit tests for overs formatting (`12.3`), run rate at 0 balls, wides/no-balls, cycle isolation, innings break, target chase, tie, and run-margin wins.
- `server/tests/unit/simulator.test.ts`: Unit tests for T20 delivery rolls, non-legal ball handling, over advancement, 10th-wicket innings end, and completed-match stop.
- `server/tests/phase2.contract.test.ts`: Real Postgres tests for `/balls?since=`, `/scoreboard`, `/simulate` auth (`401`/`403`), gapless `seq`, persist-before-notify ordering, restart resume, and cycle reset keeping `seq` monotonic.

## Phase 3 — Realtime WebSockets & Client Feed
- `server/src/realtime/broadcaster.ts`: Small `Broadcaster` interface plus `InMemoryBroadcaster`, allowing Redis pub/sub to plug in later without changing the WebSocket hub.
- `server/src/realtime/wsHub.ts`: Manages `WS /ws?matchId=<id>&since=<seq>` with buffering during replay, DB catch-up, synchronous flush, live promotion, single `JSON.stringify` per ball, 25s ping heartbeat, and error/close guards.
- `server/src/index.ts`: Wires the simulator to the broadcaster and attaches `MatchWsHub` to the HTTP server with clean shutdown.
- `client/src/types.ts`: Shared frontend TypeScript interfaces for users, matches, balls, scoreboard, and connection state.
- `client/src/api.ts`: Small fetch wrapper that attaches JWT tokens and turns server errors into readable `ApiError` objects.
- `client/src/auth/AuthContext.tsx`: Holds login state in React Context and mirrors token/user to `localStorage` inside `try/catch`.
- `client/src/hooks/useMatchSocket.ts`: Connects to `/ws` with `since=lastSeq`, exponential backoff + jitter reconnect, client-side deduplication and sorting by `seq`, and online/offline tracking.
- `client/src/components/ConnectionBadge.tsx`: Shows `Live` / `Reconnecting…` / `Offline` status with both text and symbol plus a visible reconnect banner.
- `client/src/components/ScoreboardCard.tsx`: Mobile-first live scoreboard (`aria-live="polite"`) displaying runs, wickets, overs, run rate, target, batter, bowler, and extras.
- `client/src/components/BallFeed.tsx`: Newest-first delivery feed with memoized rows keyed by `seq`, colour+text chips (`4`, `6`, `W`, `WD`, `NB`), commentary slot, and 200-item cap with "Load earlier".
- `client/src/components/AuthScreen.tsx`: Accessible Login/Signup form with real labels, Enter submit, and `role="alert"` error messages.
- `client/src/App.tsx`: Full Match List and Match Centre layout connecting live WebSocket feed, scoreboard, and auth controls.
- `client/src/main.tsx`: Wraps `App` inside `AuthProvider`.
- `client/src/styles.css`: Mobile-first styling (360px+), >=44px touch targets, focus outlines, status pills, and ball chips.
- `server/tests/phase3.ws.test.ts`: Automated WebSocket tests for unknown match `4404`, disconnect/reconnect replay, buffering-during-replay race safety, invalid `since`, distinct message types, and 50 concurrent clients under 1s.
- `scripts/loadtest.ts`: Standalone CLI load test that opens 50+ WebSocket clients against a target URL and reports `p50`/`p95`/`max` latency, missed `seq`, and duplicates.
- `scripts/reconnect-test.ts`: Standalone CLI test simulating offline-then-catch-up against a target URL.

## Phase 4 — Predictions & Leaderboard
- `server/src/predictions/scoring.ts`: Pure functions for run bucketing (`0-5`, `6-10`, `11+`), exact/adjacent points (`10`, `3`, `0`), and competition tie ranking (`1, 1, 3`).
- `server/src/predictions/store.ts`: Transactional Postgres helpers for `submitPrediction` (locks match row with `FOR UPDATE`, validates next open over, maps unique violation `23505` to `DUPLICATE_PREDICTION`), idempotent `scoreOverIfComplete` (using `over_results` PK), `getLeaderboard`, and `getMyPredictions`.
- `server/src/predictions/routes.ts`: Adds `POST /api/matches/:id/predictions`, `GET /api/matches/:id/predictions/mine`, `GET /api/matches/:id/leaderboard`, and `wirePredictionScoring` to score completed overs asynchronously and push live `leaderboard` WebSocket updates.
- `client/src/components/PredictionsPanel.tsx`: Shows the next open over, three `0-5` / `6-10` / `11+` buttons, locked status, and scored result feedback for each fan's recent picks.
- `client/src/components/LeaderboardPanel.tsx`: Shows the live ranked leaderboard with instant updates over WebSocket and retry/empty states.
- `server/tests/unit/predictions.test.ts`: Unit tests for bucket boundaries (`5/6`, `10/11`), exact/adjacent/miss scoring, and competition tie ranking.
- `server/tests/phase4.contract.test.ts`: Real Postgres tests for auth (`401`), validation (`400`), `NOT_NEXT_OVER`, `OVER_LOCKED`, concurrent duplicate `DUPLICATE_PREDICTION` race, idempotent scoring with extras, cycle isolation, leaderboard ranking, and live WS `leaderboard` updates.

## Phase 5 — Fan Chat & Moderation
- `server/src/ai/llmClient.ts`: Small OpenAI-compatible HTTP client driven by `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL` with timeouts (`AbortController`) plus a reusable `CircuitBreaker`.
- `server/src/chat/moderation.ts`: Fast-first moderation — local blocklist/regex/leetspeak/obfuscation check first, then optional LLM strict JSON check (`temperature: 0`, 3s timeout) that safely falls back to the local result on error or timeout; also includes `escapeHtml`.
- `server/src/chat/store.ts`: Plain SQL helpers to persist accepted chat messages and fetch the last 50 messages in chronological order.
- `server/src/chat/routes.ts`: Implements `GET /api/matches/:id/chat?limit=50` and auth-protected `POST /api/matches/:id/chat` with `5 / 10s` per-user rate limit (`429` + `Retry-After`), moderation (`422`, never stored or broadcast), HTML escaping, and WebSocket `chat` broadcast.
- `client/src/components/ChatPanel.tsx`: Mobile-first fan chat with history loading, live WebSocket append, empty/loading/error/retry states, sign-in prompt, and clear moderation/rate-limit alerts.
- `server/tests/unit/moderation.test.ts`: Unit tests for HTML escaping, normal banter, obfuscation blocking, LLM JSON block, invalid JSON fallback, and timeout fallback.
- `server/tests/phase5.contract.test.ts`: Real Postgres + WebSocket tests for auth (`401`), validation (`400`), XSS escaping, live WS delivery, `422` non-persistence/non-broadcast, LLM timeout fallback, and `429` rate limit with `Retry-After`.

## Phase 6 — AI Features (Commentary & Grounded Ask)
- `server/src/ai/verify.ts`: Shared helpers that extract numbers from text, verify every claimed number exists in source facts (`allNumbersGrounded`), and enforce single-line / max-word limits.
- `server/src/ai/commentary.ts`: Bounded async `CommentaryQueue` (concurrency `2`, drops oldest if backed up), deterministic template fallback, 20-word/single-line/number post-check, `CircuitBreaker` (5 fails → 60s template-only), DB update, and `{ type: "commentary", seq, text }` broadcast that never delays live balls.
- `server/src/ai/ask.ts`: Grounded Q&A pipeline — prompt-injection & unsupported-topic guards, LLM intent classifier with keyword fallback, whitelisted parameterized SQL facts, number verification on optional LLM phrasing, and safe refusal sentence.
- `server/src/ai/routes.ts`: Exposes `POST /api/matches/:id/ask` (always `200 { answer }`, even for refusals; `400` on missing/blank question; `404` on unknown match).
- `client/src/components/AskMatchPanel.tsx`: Mobile-first "Ask the match" UI with clickable example question chips, loading/error/retry states, and live grounded answers.
- `server/tests/unit/ai.test.ts`: Unit tests for number grounding, 20-word/single-line checks, hallucination rejection, circuit breaker opening after 5 failures, and table-driven intent classification (including prompt injection and refusals).
- `server/tests/phase6.contract.test.ts`: Real Postgres + WS tests verifying ball broadcasts arrive **before** slow AI commentary, commentary persists to DB, `ask` refuses prompt injections with `200`, rejects hallucinated `200`, and falls back to keyword+template on LLM timeout.

## Phase 7 — Good-to-Have & Bonus Features
- `server/src/redis/simLock.ts`: Optional distributed Redis simulator lock (TTL + atomic Lua renew/release) plus `AlwaysLeaderLock` for single-instance mode.
- `server/src/redis/redisBroadcaster.ts`: Optional Redis pub/sub `Broadcaster` with automatic local fallback if Redis publish fails.
- `server/src/redis/redisRateLimiter.ts`: Optional shared Redis sliding-window chat rate limiter with in-memory fallback on Redis errors.
- `server/src/redis/redisClient.ts`: Builds Redis adapters ONLY when `REDIS_URL` is configured and gracefully falls back to in-memory mode if Redis is unreachable.
- `server/src/ai/summary.ts`: Builds exactly 3 grounded innings highlights (top scorer, best over, key wickets) with strict numeric verification and deterministic template fallback.
- `client/public/manifest.webmanifest` & `client/public/icon.svg`: Lightweight PWA manifest and app icon.
- `client/public/sw.js`: Service worker caching the app shell and the last `/scoreboard` response for offline viewing.
- `client/src/components/SummaryPanel.tsx`: Displays the 3 verified innings highlights with refresh, loading, and retry states.
- `client/src/components/WicketNotifyToggle.tsx`: Opt-in browser notification toggle firing on new live wicket deliveries only (skips historical replay).
- `server/tests/unit/redis.test.ts`: Unit tests for optional Redis mode, pub/sub routing + fallback, atomic simulator lock exclusivity, and rate-limiter fallback.
- `server/tests/unit/summary.test.ts`: Unit tests for innings summary stats, empty-state 3 highlights, hallucinated-number rejection, and grounded LLM output.
- `server/tests/phase7.contract.test.ts`: Real Postgres test for `GET /api/matches/:id/summary` validation and grounded 3-highlight output.

## Phase 8 — Polish, Accessibility & Documentation
- `client/src/App.tsx`: Added a "Skip to match content" link, `id="main-content"` landmark, and loading skeleton placeholders.
- `client/src/styles.css`: Improved 360px wrapping on `.top-bar` and `.toolbar`, increased `--muted` contrast, added `.skip-link` and `.skeleton` styles with `prefers-reduced-motion`.
- `docs/ARCHITECTURE.md`: Full Mermaid system diagram, core invariants, and backend module map.
- `docs/API.md`: Complete REST and WebSocket contract table including exact error codes and message types.
- `docs/WALKTHROUGH.md`: Plain-English walkthrough answers (reconnect replay sequence diagram, AI grounding pipeline, honest 100k-fan scaling analysis).
- `README.md`: Final README with local 3-command setup, env vars, test commands, feature status matrix, and honest limitations.
- `server/src/matches/retention.ts`: Periodic job (every 10 minutes) that deletes `balls` older than the most recent 10 cycles while never deleting the current cycle, predictions, leaderboard points, or `MAX(seq)`.
- `server/tests/phase8.retention.test.ts`: Real Postgres + WS test verifying old-cycle pruning, monotonic `seq`, replay from oldest kept ball, preserved leaderboard points, scoreboard/Ask accuracy, and current-cycle safety.
