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
