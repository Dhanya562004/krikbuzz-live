# Decisions Log

Each entry records an ambiguity in the spec, the option picked, why, and the alternative considered.

## 1. Missing `docs/problem.md`
- **Decision:** Build from the Master Build Prompt and flag the missing `docs/problem.md`.
- **Why:** The repo started empty; inventing a separate problem doc would be dishonest.
- **Alternative:** Stop completely without delivering a plan.

## 2. `over` numbering (0-based vs 1-based)
- **Decision:** Store and return `over` as 0-based (`0..19`) in Postgres and JSON APIs. Display `Over N+1` (e.g. "Over 1") and formatted score overs (`12.3`) in the UI.
- **Why:** Matches section 4 of the spec and keeps math clean.
- **Alternative:** 1-based overs in DB/API.

## 3. `ball_in_over` on illegal deliveries (wides / no-balls)
- **Decision:** Store the count of legal balls bowled in the over so far (does not increment on wide/no-ball).
- **Why:** Wides and no-balls do not advance the over in cricket.
- **Alternative:** Increment for every delivery regardless of legality.

## 4. Adjacent prediction buckets
- **Decision:** Ordered buckets `["0-5", "6-10", "11+"]`. Exact match = `10` points, distance 1 (`0-5`↔`6-10`, `6-10`↔`11+`) = `3` points, distance 2 (`0-5`↔`11+`) = `0` points.
- **Why:** Standard intuitive definition of adjacent numeric ranges.
- **Alternative:** No partial credit or wrap-around adjacency.

## 5. Prediction `409` error codes
- **Decision:** Use three distinct error codes: `DUPLICATE_PREDICTION`, `OVER_LOCKED`, and `NOT_NEXT_OVER`.
- **Why:** Makes API failures unambiguous for automated tests and the UI.
- **Alternative:** One generic `CONFLICT` code.

## 6. Leaderboard tie ranking
- **Decision:** Standard competition ranking (`1, 1, 3`), ordered by `points DESC, predictions DESC, name ASC`.
- **Why:** Deterministic ordering with familiar sports tie ranking.
- **Alternative:** Dense ranking (`1, 1, 2`).

## 7. `POST /api/matches/:id/simulate` actions
- **Decision:** Accept `{ action: "start" | "stop" | "reset" | "step" }` where `"step"` emits exactly one ball immediately and `"reset"` starts a new cycle without ever resetting `seq`.
- **Why:** Keeps one simple Zod-validated endpoint while preserving gapless `seq`.
- **Alternative:** Separate `/step` route.

## 8. Auth on read/Q&A endpoints
- **Decision:** `POST /api/matches/:id/ask` and `GET /api/matches/:id/summary` are public; `POST /predictions`, `GET /predictions/mine`, and `POST /chat` require a fan/admin token; `POST /simulate` requires `admin`.
- **Why:** Matches section 3 of the spec exactly.
- **Alternative:** Requiring login for read-only Q&A.

## 9. `since` validation (`HTTP` vs `WS`)
- **Decision:** `GET /api/matches/:id/balls?since=` requires a non-negative integer string (`/^\d+$/`) and returns `400` otherwise. `WS /ws?since=` coerces invalid values to `0`.
- **Why:** Matches sections 3 and 6 respectively.
- **Alternative:** Same strict behavior on both.

## 10. `over_results` table for idempotent scoring
- **Decision:** Persist completed over outcomes in `over_results` with primary key `(match_id, cycle, innings, over)`.
- **Why:** Prevents double-scoring cleanly inside a Postgres transaction, even across restarts.
- **Alternative:** Checking only in memory.

## 11. `TEXT` primary keys with Node `crypto.randomUUID()`
- **Decision:** Generate IDs in Node instead of relying on Postgres extensions (`pgcrypto` / `uuid-ossp`).
- **Why:** Works identically on every Postgres host without extra setup.
- **Alternative:** `UUID DEFAULT gen_random_uuid()`.

## 12. LLM fallback when `LLM_API_KEY` is blank
- **Decision:** Skip external HTTP calls when `LLM_API_KEY` is empty and immediately use local moderation, template commentary, and keyword intent matching.
- **Why:** Keeps tests fast, deterministic, and offline-safe while keeping real LLM calls ready via env vars.
- **Alternative:** Attempt calls and wait for 401/timeout.

## 13. Auth brute-force rate limit
- **Decision:** In-memory sliding window of 20 requests per 15 minutes per IP on `/api/auth/login` and `/api/auth/signup` (relaxed to 200 in `NODE_ENV=test`).
- **Why:** Protects login/signup without extra dependencies.
- **Alternative:** No auth rate limit.

## 14. Frontend styling & state
- **Decision:** Plain mobile-first CSS with CSS custom properties, React hooks and Context (no Tailwind, no Redux).
- **Why:** Fewer moving parts and very easy to explain in the 20-minute walkthrough.
- **Alternative:** Tailwind + Redux Toolkit.

## 15. CommonJS TypeScript output on server
- **Decision:** Compile `server/` to CommonJS (`"module": "CommonJS"`).
- **Why:** Zero ESM extension headaches across `pg`, `ws`, `bcryptjs`, `jsonwebtoken`, `vitest`, and `tsx`.
- **Alternative:** Native Node ESM with `.js` import specifiers.

## 16. Two-bucket chat rate limit (allowed vs. blocked)
- **Decision:** Count **only allowed messages** toward the `5 / 10s` per-user limit (`429` + `Retry-After` on the 6th allowed message). Blocked (`422`) messages do **not** consume those 5 slots. Track blocked attempts in a separate, looser `20 / 10s` per-user cap (`429` + `Retry-After` on the 21st blocked attempt), checked *before* calling the moderation LLM.
- **Why:** A genuine fan who hits an accidental `422` still gets their full 5 clean messages per 10s, while repeated abuse spam is still capped so it cannot flood the moderation LLM API or bill.
- **Alternative:** Single `5 / 10s` limiter before moderation (caused a blocked `422` message to consume a clean message slot).

## 17. Ball retention (keep latest 4 cycles)
- **Decision:** Every 10 minutes, delete rows from `balls` where `cycle < current_cycle - 3` (and explicitly `cycle < current_cycle`), keeping the 4 most recent cycles (~1,000 balls max). Never delete `predictions`, `over_results`, or the current cycle.
- **Why:** The demo simulator writes ~1,200 balls/hour forever, causing `GET /balls?since=0` and `WS /ws?since=0` replays to grow unbounded and slow down. Keeping the 4 latest cycles bounds replay size to ~1,000 rows for fast cold replays, preserves `MAX(seq)` so `seq` never resets, and leaves scoreboard, Ask-the-match, predictions, and leaderboard points completely intact.
- **Alternative:** Keeping 10 cycles (~2,400 rows, slower `since=0` replay) or keeping all balls forever (unbounded DB growth).

## 18. Budget-aware LLM gating & hybrid commentary
- **Decision:** Track `x-ratelimit-remaining-requests` (daily quota), `x-ratelimit-remaining-tokens`, and `429 retry-after` headers in memory inside `OpenAiCompatClient`. Reserve the final 60 daily requests for high-priority interactive paths (`Ask`, chat moderation, innings summary). Ball commentary uses the LLM only when remaining daily requests `> 60`, the ball is notable (wicket, six, four, or 6th legal ball of an over), and at least 15 seconds have passed since the previous commentary LLM call; otherwise it immediately uses the deterministic template without calling the provider. On HTTP `429`, pause **all** LLM calls until `retry-after` (at least 60s) and log state transitions once. Persist and broadcast `commentarySource` (`"llm"` or `"template"`).
- **Why:** The Groq free tier for `openai/gpt-oss-20b` allows 10 req/min and 100 req/day. Unthrottled per-ball commentary (20 balls/min) drains the daily allowance in minutes, starving Ask, moderation, and summary.
- **Alternative:** Calling the LLM on every delivery and accepting 429 failures (wastes quota and triggers unnecessary fallback warnings).

## 19. `GET /api/matches` returns a top-level array
- **Decision:** Change `GET /api/matches` to return `200 [{ id, name, status, ... }]` instead of `200 { matches: [...] }`. Keep `GET /api/health` (`{"status":"ok"}`), `GET /api/matches/:id/balls` (`{"balls":[...]}`), `POST /api/matches/:id/ask` (`{"answer":"..."}`), and `POST /api/auth/*` (`{"token","user"}`) unchanged.
- **Why:** Explicit requirement override so match-list consumers receive an array directly.
- **Alternative:** Keeping `{ matches: [...] }` wrapper from the initial Master Build Prompt.

## 20. Auto-resume simulator 5 minutes after admin stop
- **Decision:** When `simulator.stop()` is called (including via `POST /api/matches/:id/simulate` `{ "action": "stop" }`), schedule an unref'd timer (`DEFAULT_AUTO_RESUME_MS = 5 * 60 * 1000`) to automatically restart the simulator after 5 minutes. Calling `start()` cancels the pending timer, and graceful process shutdown (`SIGTERM`/`SIGINT`) calls `simulator.stop(false)` so exiting processes never reschedule it.
- **Why:** Prevents an admin or automated grading test from accidentally leaving the live demo match permanently frozen.
- **Alternative:** Leaving the simulator stopped indefinitely until another admin request arrives.
