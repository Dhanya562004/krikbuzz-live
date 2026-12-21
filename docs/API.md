# API Contract — Krikbuzz Live

Every error response returns JSON:

```json
{ "error": "ERROR_CODE", "message": "Human readable text." }
```

## REST Endpoints

| Method & Path | Auth | Request | Success | Error Codes |
|---------------|------|---------|---------|-------------|
| `GET /api/health` | None | — | `200 {"status":"ok"}` (no DB call) | — |
| `POST /api/auth/signup` | None | `{email, password, name}` (`role` ignored; always `fan`) | `201 {token, user}` | `400 VALIDATION_ERROR`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED` |
| `POST /api/auth/login` | None | `{email, password}` | `200 {token, user}` | `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` (same message for unknown email & wrong password), `429 RATE_LIMITED` |
| `GET /api/matches` | None | — | `200 {matches:[{id,name,status,teams,teamA,teamB,oversLimit,currentCycle}]}` | — |
| `GET /api/matches/:id/balls?since=<seq>` | None | `since` defaults to `0` (must match `/^\d+$/`) | `200 {balls:[...]}` (`seq > since`, asc) | `400 INVALID_SINCE`, `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/scoreboard` | None | — | `200 {match, scoreboard}` | `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/predictions` | Bearer (`fan`/`admin`) | `{innings:1\|2, over:0..19, bucket:"0-5"\|"6-10"\|"11+"}` | `201 {prediction}` | `400`, `401`, `404`, `409 OVER_LOCKED`, `409 NOT_NEXT_OVER`, `409 DUPLICATE_PREDICTION` |
| `GET /api/matches/:id/predictions/mine` | Bearer | — | `200 {predictions:[...]}` | `401`, `404` |
| `GET /api/matches/:id/leaderboard` | None | — | `200 {leaderboard:[{rank,userId,name,points,predictions}]}` | `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/chat?limit=50` | None | `limit` clamped `1..100` | `200 {messages:[...]}` (chronological) | `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/chat` | Bearer | `{text}` (trimmed `1..300` chars) | `201 {message}` | `400`, `401`, `404`, `422 MODERATION_BLOCKED`, `429 RATE_LIMITED` (with `Retry-After`) |
| `POST /api/matches/:id/ask` | None | `{question}` (trimmed `1..300` chars) | `200 {answer}` (always `200`, even for refusals) | `400 VALIDATION_ERROR`, `404 MATCH_NOT_FOUND` |
| `GET /api/matches/:id/summary?innings=<1\|2>` | None | optional `innings` | `200 {matchId,cycle,innings,highlights:[s1,s2,s3],stats,source}` | `400 INVALID_INNINGS`, `404 MATCH_NOT_FOUND` |
| `POST /api/matches/:id/simulate` | Bearer (`admin` only) | `{action:"start"\|"stop"\|"reset"\|"step"}` | `200` (status / updated match / stepped ball) | `400`, `401`, `403 FORBIDDEN`, `404`, `409 SIMULATOR_BUSY` |

## WebSocket Endpoint

`WS /ws?matchId=<id>&since=<seq>`

- Invalid `since` coerces to `0`.
- Unknown `matchId` closes with code `4404`.
- Missing `matchId` closes with code `4400`.
- Server sends ping every `25s` and terminates dead sockets; `maxPayload` is `16KB`.

### Message Types (never reuse `type: "ball"` for non-ball data)

| `type` | Payload |
|--------|---------|
| `"ball"` | Full ball fields (`seq`, `cycle`, `innings`, `over`, `ballInOver`, `legal`, `batter`, `bowler`, `runsBat`, `extras`, `extraType`, `totalRuns`, `wicket`, `dismissal`, `commentary`, `createdAt`) |
| `"over_start"` | `{ matchId, cycle, innings, over, bowler }` |
| `"scoreboard"` | `{ matchId, scoreboard }` |
| `"commentary"` | `{ matchId, seq, text }` |
| `"leaderboard"` | `{ matchId, cycle, innings, over, runs, bucket, leaderboard }` |
| `"chat"` | `{ id, matchId, userId, userName, text, createdAt }` |
