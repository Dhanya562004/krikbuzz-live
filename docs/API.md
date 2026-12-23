# API Contract — Krikbuzz Live

Every error response returns JSON:

```json
{ "error": "ERROR_CODE", "message": "Human readable text." }
```

## Summary Table

| Method & Path | Auth | Request | Success | Error Codes |
|---------------|------|---------|---------|-------------|
| `GET /api/health` | None | — | `200 {"status":"ok"}` (no DB call) | — |
| `POST /api/auth/signup` | None | `{email, password, name}` (`role` ignored; always `fan`) | `201 {token, user}` | `400 VALIDATION_ERROR`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED` |
| `POST /api/auth/login` | None | `{email, password}` | `200 {token, user}` | `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (same message for unknown email & wrong password), `429 RATE_LIMITED` |
| `GET /api/matches` | None | — | `200 [{id,name,status,...}]` (top-level array) | — |
| `GET /api/matches/:id/balls?since=<seq>` | None | `since` defaults to `0` (must match `/^\d+$/`) | `200 {balls:[...]}` (`seq > since`, asc) | `400 INVALID_SINCE`, `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/scoreboard` | None | — | `200 {match, scoreboard}` | `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{innings:1\|2, over:0..19, bucket:"0-5"\|"6-10"\|"11+"}` | `201 {prediction}` | `400`, `401`, `404`, `409 OVER_LOCKED`, `409 NOT_NEXT_OVER`, `409 DUPLICATE_PREDICTION` |
| `GET /api/matches/:id/predictions/mine` | Bearer | — | `200 {predictions:[...]}` | `401`, `404` |
| `GET /api/matches/:id/leaderboard` | None | — | `200 {leaderboard:[...]}` | `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/chat?limit=50` | None | `limit` clamped `1..100` | `200 {messages:[...]}` (chronological) | `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` (trimmed `1..300` chars) | `201 {message}` | `400`, `401`, `404`, `422 MODERATION_BLOCKED`, `429 RATE_LIMITED` (with `Retry-After`) |
| `POST /api/matches/:id/ask` | None | `{question}` (trimmed `1..300` chars) | `200 {answer}` (always `200`, even for refusals) | `400 VALIDATION_ERROR`, `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/summary?innings=<1\|2>` | None | optional `innings` | `200 {matchId,cycle,innings,highlights,stats,source}` | `400 INVALID_INNINGS`, `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/simulate` | Bearer (`admin` only) | `{action:"start"\|"stop"\|"reset"\|"step"}` | `200` (varies by `action`) | `400`, `401`, `403 FORBIDDEN`, `404`, `409 SIMULATOR_BUSY` |

> **Note on `GET /api/matches`:** Returns a top-level JSON array `[{ id, name, status, ... }]` by explicit user decision (see `docs/DECISIONS.md` #19). `health`, `balls`, `ask`, `signup`, and `login` keep their exact required wrapper shapes.

---

## Exact JSON Shapes (No Secrets)

### `GET /api/health` — `200`
```json
{ "status": "ok" }
```

### `POST /api/auth/signup` — `201`
Request: `{ "email": "fan@example.com", "password": "<min 8 chars>", "name": "Demo Fan" }` (any supplied `role` is ignored).
```json
{
  "token": "<jwt>",
  "user": {
    "id": "b1f2c3d4-0000-4000-8000-000000000001",
    "email": "fan@example.com",
    "name": "Demo Fan",
    "role": "fan",
    "createdAt": "2026-12-22T10:00:00.000Z"
  }
}
```
Errors: `400 VALIDATION_ERROR`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED`.

### `POST /api/auth/login` — `200`
Request: `{ "email": "fan@example.com", "password": "<password>" }`.
```json
{
  "token": "<jwt>",
  "user": {
    "id": "b1f2c3d4-0000-4000-8000-000000000001",
    "email": "fan@example.com",
    "name": "Demo Fan",
    "role": "fan",
    "createdAt": "2026-12-22T10:00:00.000Z"
  }
}
```
Errors: `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `429 RATE_LIMITED`.

### `GET /api/matches` — `200`
```json
[
  {
    "id": "demo",
    "name": "Deccan Comets vs Coastal Mavericks",
    "status": "live",
    "teams": ["Deccan Comets", "Coastal Mavericks"],
    "teamA": "Deccan Comets",
    "teamB": "Coastal Mavericks",
    "oversLimit": 20,
    "currentCycle": 21
  }
]
```

### `GET /api/matches/:id/balls?since=<seq>` — `200`
```json
{
  "balls": [
    {
      "matchId": "demo",
      "seq": 4965,
      "cycle": 21,
      "innings": 1,
      "over": 6,
      "ballInOver": 2,
      "legal": true,
      "batter": "Aarav Nair",
      "bowler": "Varun Krishnan",
      "runsBat": 4,
      "extras": 0,
      "extraType": null,
      "totalRuns": 4,
      "wicket": false,
      "dismissal": null,
      "commentary": "FOUR! Aarav Nair drives Varun Krishnan to the boundary for 4.",
      "commentarySource": "template",
      "createdAt": "2026-12-22T07:49:26.000Z"
    }
  ]
}
```
Errors: `400 INVALID_SINCE`, `404 MATCH_NOT_FOUND`.

### `GET /api/matches/:id/scoreboard` — `200`
Returns full `match` + full `scoreboard` (including `innings1`, `innings2`, and `recentBalls`).
```json
{
  "match": {
    "id": "demo",
    "name": "Deccan Comets vs Coastal Mavericks",
    "status": "live",
    "teams": ["Deccan Comets", "Coastal Mavericks"],
    "teamA": "Deccan Comets",
    "teamB": "Coastal Mavericks",
    "oversLimit": 20,
    "currentCycle": 21
  },
  "scoreboard": {
    "cycle": 21,
    "status": "live",
    "innings": 1,
    "runs": 56,
    "wickets": 1,
    "legalBalls": 37,
    "overs": "6.1",
    "runRate": 9.08,
    "extras": 2,
    "target": null,
    "runsNeeded": null,
    "currentBatter": "Aarav Nair",
    "currentBowler": "Varun Krishnan",
    "nextOver": { "innings": 1, "over": 7 },
    "resultText": null,
    "lastSeq": 4964,
    "innings1": {
      "innings": 1,
      "battingTeam": "Deccan Comets",
      "bowlingTeam": "Coastal Mavericks",
      "runs": 56,
      "wickets": 1,
      "legalBalls": 37,
      "overs": "6.1",
      "runRate": 9.08,
      "extras": 2,
      "fours": 6,
      "sixes": 2,
      "completed": false,
      "fallOfWickets": [
        {
          "wicketNumber": 1,
          "score": 34,
          "overs": "4.1",
          "batter": "Rohan Kulkarni",
          "bowler": "Chirag Bansal",
          "dismissal": "caught",
          "seq": 4952
        }
      ],
      "overRuns": { "0": 8 }
    },
    "innings2": null,
    "recentBalls": [
      {
        "matchId": "demo",
        "seq": 4964,
        "cycle": 21,
        "innings": 1,
        "over": 6,
        "ballInOver": 1,
        "legal": true,
        "batter": "Aarav Nair",
        "bowler": "Varun Krishnan",
        "runsBat": 1,
        "extras": 0,
        "extraType": null,
        "totalRuns": 1,
        "wicket": false,
        "dismissal": null,
        "commentary": "Aarav Nair takes 1 off Varun Krishnan. Score 56/1.",
        "commentarySource": "template",
        "createdAt": "2026-12-22T07:49:23.000Z"
      }
    ]
  }
}
```
Errors: `404 MATCH_NOT_FOUND`.

### `POST /api/matches/:id/predictions` — `201` (Bearer required)
Request: `{ "innings": 1, "over": 7, "bucket": "6-10" }`.
```json
{
  "prediction": {
    "id": "p1f2c3d4-0000-4000-8000-000000000001",
    "matchId": "demo",
    "userId": "b1f2c3d4-0000-4000-8000-000000000001",
    "cycle": 21,
    "innings": 1,
    "over": 7,
    "bucket": "6-10",
    "points": null,
    "scored": false,
    "actualRuns": null,
    "actualBucket": null,
    "createdAt": "2026-12-22T07:49:20.000Z"
  }
}
```
Errors: `400 VALIDATION_ERROR`/`INVALID_OVER`, `401 UNAUTHORIZED`, `404 MATCH_NOT_FOUND`, `409 OVER_LOCKED`, `409 NOT_NEXT_OVER`, `409 DUPLICATE_PREDICTION`.

### `GET /api/matches/:id/predictions/mine` — `200` (Bearer required)
```json
{
  "predictions": [
    {
      "id": "p1f2c3d4-0000-4000-8000-000000000001",
      "matchId": "demo",
      "userId": "b1f2c3d4-0000-4000-8000-000000000001",
      "cycle": 21,
      "innings": 1,
      "over": 7,
      "bucket": "6-10",
      "points": 10,
      "scored": true,
      "actualRuns": 8,
      "actualBucket": "6-10",
      "createdAt": "2026-12-22T07:49:20.000Z"
    }
  ]
}
```
Errors: `401 UNAUTHORIZED`, `404 MATCH_NOT_FOUND`.

### `GET /api/matches/:id/leaderboard` — `200`
```json
{
  "leaderboard": [
    {
      "rank": 1,
      "userId": "b1f2c3d4-0000-4000-8000-000000000001",
      "name": "Demo Fan",
      "points": 13,
      "predictions": 2
    }
  ]
}
```
Errors: `404 MATCH_NOT_FOUND`.

### `GET /api/matches/:id/chat?limit=50` — `200`
```json
{
  "messages": [
    {
      "id": "c1f2c3d4-0000-4000-8000-000000000001",
      "matchId": "demo",
      "userId": "b1f2c3d4-0000-4000-8000-000000000001",
      "userName": "Demo Fan",
      "text": "Fantastic timing through extra cover!",
      "createdAt": "2026-12-22T07:49:20.000Z"
    }
  ]
}
```
Errors: `404 MATCH_NOT_FOUND`.

### `POST /api/matches/:id/chat` — `201` (Bearer required)
Request: `{ "text": "Fantastic timing through extra cover!" }`.
```json
{
  "message": {
    "id": "c1f2c3d4-0000-4000-8000-000000000001",
    "matchId": "demo",
    "userId": "b1f2c3d4-0000-4000-8000-000000000001",
    "userName": "Demo Fan",
    "text": "Fantastic timing through extra cover!",
    "createdAt": "2026-12-22T07:49:20.000Z"
  }
}
```
Errors: `400 VALIDATION_ERROR`, `401 UNAUTHORIZED`, `404 MATCH_NOT_FOUND`, `422 MODERATION_BLOCKED`, `429 RATE_LIMITED` (includes `Retry-After` header; 5 allowed / 10s, separate 20 blocked / 10s cap).

### `POST /api/matches/:id/ask` — `200` (always `200`, including refusals)
Request: `{ "question": "who is the top scorer?" }`.
```json
{
  "answer": "Aarav Nair is the top scorer with 27 runs off 23 balls."
}
```
Errors: `400 VALIDATION_ERROR`, `404 MATCH_NOT_FOUND`.

### `GET /api/matches/:id/summary?innings=<1|2>` — `200`
```json
{
  "matchId": "demo",
  "cycle": 21,
  "innings": 1,
  "highlights": [
    "Top scorer: Aarav Nair with 27 runs off 23 balls.",
    "Best over: Over 6 yielded 12 runs (6 fours, 2 sixes total).",
    "Key wickets: 1 fell, led by Chirag Bansal (1 for 18)."
  ],
  "stats": {
    "innings": 1,
    "team": "Deccan Comets",
    "runs": 56,
    "wickets": 1,
    "overs": "6.1",
    "topScorer": { "batter": "Aarav Nair", "runs": 27, "balls": 23 },
    "bestOver": { "overDisplay": 6, "runs": 12 },
    "topBowler": { "bowler": "Chirag Bansal", "wickets": 1, "runs": 18 },
    "totalWickets": 1,
    "fours": 6,
    "sixes": 2
  },
  "source": "template"
}
```
Errors: `400 INVALID_INNINGS`, `404 MATCH_NOT_FOUND`.

### `POST /api/matches/:id/simulate` — `200` (Bearer `admin` only)
Request: `{ "action": "start" | "stop" | "reset" | "step" }`.

- `action: "start"` / `"stop"` (note: `"stop"` automatically restarts the simulator after **5 minutes** — see `docs/DECISIONS.md` #20):
```json
{
  "action": "start",
  "status": {
    "matchId": "demo",
    "running": true,
    "intervalMs": 3000,
    "cycle": 21,
    "status": "live"
  }
}
```
- `action: "reset"`:
```json
{
  "action": "reset",
  "match": {
    "id": "demo",
    "name": "Deccan Comets vs Coastal Mavericks",
    "status": "live",
    "teams": ["Deccan Comets", "Coastal Mavericks"],
    "teamA": "Deccan Comets",
    "teamB": "Coastal Mavericks",
    "oversLimit": 20,
    "currentCycle": 22
  },
  "status": {
    "matchId": "demo",
    "running": true,
    "intervalMs": 3000,
    "cycle": 22,
    "status": "live"
  }
}
```
- `action: "step"`:
```json
{
  "action": "step",
  "ball": { "...": "same shape as an item in GET /balls" },
  "scoreboard": { "...": "same full shape as GET /scoreboard scoreboard" }
}
```
Errors: `400 VALIDATION_ERROR`/`SIMULATOR_UNSUPPORTED`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 MATCH_NOT_FOUND`, `409 SIMULATOR_BUSY`.

---

## WebSocket Endpoint

`WS /ws?matchId=<id>&since=<seq>`

- Invalid `since` coerces to `0`.
- Unknown `matchId` closes with code `4404`.
- Missing `matchId` closes with code `4400`.
- Server sends ping every `25s` and terminates dead sockets; `maxPayload` is `16KB`; `perMessageDeflate` is `false`.

### Message Types (never reuse `type: "ball"` for non-ball data)

| `type` | Payload |
|--------|---------|
| `"ball"` | Full ball fields (`matchId`, `seq`, `cycle`, `innings`, `over`, `ballInOver`, `legal`, `batter`, `bowler`, `runsBat`, `extras`, `extraType`, `totalRuns`, `wicket`, `dismissal`, `commentary`, `commentarySource`, `createdAt`) |
| `"over_start"` | `{ matchId, cycle, innings, over, bowler }` |
| `"scoreboard"` | Compact scoreboard fields (`cycle`, `status`, `innings`, `runs`, `wickets`, `legalBalls`, `overs`, `runRate`, `extras`, `target`, `runsNeeded`, `currentBatter`, `currentBowler`, `nextOver`, `resultText`, `lastSeq`) — omits `innings1`, `innings2`, `recentBalls` |
| `"commentary"` | `{ matchId, seq, text, commentarySource }` (`"llm"` or `"template"`) |
| `"leaderboard"` | `{ matchId, cycle, innings, over, runs, bucket, leaderboard }` |
| `"chat"` | `{ id, matchId, userId, userName, text, createdAt }` |
