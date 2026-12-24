# Walkthrough Guide — Krikbuzz Live

Short, honest, plain-English answers for the 20-minute code walkthrough.

## 1. How does a reconnecting fan get missed balls?

Every delivery in Postgres has a gapless, strictly increasing `seq` number (1, 2, 3…) that never resets. (A retention job keeps only the **latest 4 cycles** of balls; if a client sends a `since` older than the oldest kept ball, replay starts from the oldest kept ball without duplicates.) The React client keeps `lastSeq` in memory (and mirrors it to `localStorage` inside `try/catch`). When the WebSocket drops, the client reconnects with exponential backoff and jitter and sends `since=lastSeq` in the URL: `/ws?matchId=demo&since=42`.

If the server simply queried the database first and added the socket to the live room afterward, a ball emitted during that DB query would be **missed**. If it added the socket live first, the same ball could arrive out of order. So our `MatchWsHub` uses **buffer-then-flush**:

```mermaid
sequenceDiagram
  participant C as Browser Client
  participant H as MatchWsHub
  participant DB as PostgreSQL
  participant S as Live Simulator

  C->>H: Connect /ws?matchId=demo&since=42
  H->>H: 1. Register socket in "buffering" mode
  H->>DB: 2. SELECT balls WHERE seq > 42 ORDER BY seq ASC
  S-->>H: Ball 45 arrives mid-replay
  H->>H: Queue ball 45 in socket buffer
  DB-->>H: Returns balls 43, 44
  H-->>C: Send ball 43, ball 44 (lastSentSeq = 44)
  H->>H: 3. Synchronously flush buffer where seq > 44
  H-->>C: Send ball 45 (lastSentSeq = 45)
  H->>H: 4. Switch socket to "live" mode
```

Because steps 3 and 4 run synchronously on Node's single thread (no `await` between them), no ball can sneak in between. On the browser side, `mergeBallsSorted()` deduplicates by `seq` and sorts ascending as a final safety net.

> **Honest live status (M3 is partial, 2026-12-24):** Hard-drop reconnect replay passed (`2026-12-22`, 5 missed balls replayed in order). In 3 live 50-client × 30s load runs on `2026-12-24`, delivery was gapless (`0` missed, `0` duplicates, `p50` `6–11ms`), but max fan-out spread was **`2538ms` (fail)**, **`6987ms` (fail)**, and **`830ms` (pass)** — two earlier attempts at run 3 failed with `fetch failed`. The 1s target is **not met consistently**, and the cause of the spikes is **not proven**.

---

## 2. How do you stop the AI from inventing stats?

The AI **never** answers straight from raw database rows or the user's raw prompt:

1. **Prompt-injection & scope guard first:** Questions mentioning unknown real-world players (like Kohli), weather, future predictions, or `"ignore previous instructions"` are immediately classified as `unsupported`.
2. **Whitelisted intents only:** The LLM's only classification job is to return strict JSON picking one of 12 allowed intents (plus optional `over` and `innings`). If the LLM is down or returns bad JSON, a keyword matcher handles common questions.
3. **Parameterized SQL produces the facts:** Our own tested SQL queries compute exact values from the `balls` table for the current match cycle.
4. **Numeric grounding check:** We build a guaranteed-accurate template answer from the SQL facts. If we let the LLM rephrase those facts, `allNumbersGrounded()` extracts every number in the output and verifies it exists in the SQL facts JSON. Any invented number (or error/timeout) falls back to the template.
5. **Safe refusal:** Unsupported or empty-data questions always return HTTP `200` with: `"I can only answer from this match's recorded data. I don't have that."`

Commentary and the 3-highlight innings summary use the same `allNumbersGrounded()` verifier plus a circuit breaker (`5` failures → `60s` template-only) so AI issues can never break or slow down the live match feed. Commentary also runs `validateCommentaryOutput()` (checking wicket/boundary/extra words, allowed player names, and number words) and is **hybrid and budget-gated** (notable balls only, at most 1 call/15s, remaining daily requests `> 60`, 20-minute TTL cache, `429` pause). In a 15-minute live watch on `2026-12-24` (after `7079cee`), commentary returned **`0` llm, `300` template** (`98` notable; pre-window history contained 1 `llm` line, `seq 56599`).

---

## 3. What breaks first at 100,000 fans?

Being honest about a single Node process with `ws` + Postgres:

1. **Socket memory & file descriptors (~20k–50k):** Each open TLS/WebSocket connection costs kernel buffers and JS objects. A single container hits RAM and `ulimit -n` before CPU maxes out.
2. **Per-socket send loop & outbound bandwidth:** Even though we `JSON.stringify` each ball **once**, looping over 100,000 sockets synchronously on one event loop spikes latency (backpressure from slow mobile clients buffers in Node RAM unless we drop/disconnect slow consumers via `bufferedAmount`).
3. **Postgres replay storm on reconnect:** If a brief network blip drops 50,000 fans simultaneously, all 50,000 reconnect at once and run `SELECT * FROM balls WHERE seq > since`. That hammers Postgres immediately (exponential jitter on the client helps spread it out, but won't save Postgres alone).
4. **What does NOT break first:** LLM rate limits, because commentary is generated **once per ball** (not once per fan) and cached in Postgres!

**What I did NOT build (and what I would add for 100k fans):**
- Horizontal Node pods behind an L4/L7 load balancer (with Redis Pub/Sub — the Phase 7 adapter is unit-tested with mocks only, **not tested with 2 live instances**).
- Sticky routing / connection drain and `ws.bufferedAmount` slow-consumer eviction.
- In-memory ring buffer / Redis cache for the latest ~200 balls so reconnect replays never hit Postgres.
- Snapshot-plus-delta catch-up (ball retention already caps `since=0` replay to the latest 4 cycles, though snapshot-plus-delta is still not built).
- CDN in front of `client/dist` static files and batched broadcast frames when multiple events happen in the same tick.
