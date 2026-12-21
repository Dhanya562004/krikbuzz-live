# Krikbuzz Live

A real-time cricket match centre built for a 5-day solo hackathon round.

- **Single deployable service:** Express + `ws` serves the built React app (`client/dist`), REST API (`/api/*`), and WebSocket endpoint (`/ws`) from one URL and port.
- **Database:** PostgreSQL with plain SQL (`pg`, no ORM). Schema in [`db/schema.sql`](db/schema.sql) is applied idempotently at server startup.

## Live Deployment

- **Live URL:** _Pending — no cloud deployment host or credentials are configured in this workspace yet._
- **Demo admin login (configured via env vars; change in production):**
  - Email: `admin@krikbuzz.live` (default `ADMIN_EMAIL` in `.env.example`)
  - Password: set via `ADMIN_PASSWORD` in `.env` (see `.env.example` for the local development value)

## Run Locally in 3 Commands

```bash
docker compose up -d
cp .env.example .env   # then set a random JWT_SECRET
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
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Idempotent seeded admin user on boot |
| `PORT` | HTTP server port (default `3000`) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `CORS_ORIGIN` | Allowed browser origin(s) in production |
| `BALL_INTERVAL_MS` | Ball simulator interval in ms (default `3000`, Phase 2) |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | OpenAI-compatible LLM API (Gemini/Groq/OpenRouter) |
| `REDIS_URL` | Optional Redis for Phase 7 multi-instance scaling |

## Run Tests

```bash
npm test
```

Run DB-free unit tests only:

```bash
npm run test:unit
```

## Phase 1 Verification Status

- **Local unit & DB contract tests (`npm test`):** `3/3` files passed (**18 passed, 0 failed**).
- **Local server & PostgreSQL (`krikbuzz-postgres` on `localhost:5433`):** `GET /api/health` → `200 {"status":"ok"}`, `GET /api/matches` includes `"demo"` (`Deccan Comets vs Coastal Mavericks`), all 6 tables created, admin account seeded (`role = admin`).
- **Single-service Docker build & run (`krikbuzz-live:phase1`, `NODE_ENV=production`):** Built cleanly on `node:20-alpine` (serving `client/dist` + `/api/*`), connected to `krikbuzz-postgres:5432` on the Compose network, verified `GET /api/health` → `{"status":"ok"}` and `GET /api/matches` → includes `"demo"`.
- **Pending (honest status):**
  - **Public cloud deployment URL (`wss://` + managed Postgres):** Not deployed yet — no cloud CLI/account is configured in this environment (`railway`, `flyctl`, `render`, `gcloud`, `aws`, `doctl` not installed; `az` not logged in; no git remote).
  - **Live URL checks (`/api/health`, `/api/matches`, fresh browser session):** Pending public deployment. (Local browser smoke test also paused because Chrome remote debugging is not enabled on this machine: `DevToolsActivePort` missing.)
  - **Demo ball simulator persisting balls in Postgres:** Not built yet — scheduled for **Phase 2 — Live Feed & Simulator** per the approved plan.

## Documentation

- [`docs/DECISIONS.md`](docs/DECISIONS.md) — Decisions made on spec ambiguities
- [`docs/LEARN.md`](docs/LEARN.md) — Plain-English guide to every file for the walkthrough
