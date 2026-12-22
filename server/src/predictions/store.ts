import crypto from 'crypto';
import { Pool } from 'pg';
import { withTransaction } from '../db';
import { HttpError } from '../errors';
import { computeScoreboard } from '../matches/scoreboard';
import { mapBallRow, mapMatchRow } from '../matches/store';
import { PredictionBucket } from '../types';
import {
  LeaderboardEntry,
  pointsForPrediction,
  rankLeaderboard,
  runsToBucket
} from './scoring';

export interface PredictionRecord {
  id: string;
  matchId: string;
  userId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  scored: boolean;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  createdAt: string;
}

export interface SubmitPredictionInput {
  matchId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
}

function mapPredictionRow(row: Record<string, unknown>): PredictionRecord {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    userId: String(row.user_id),
    cycle: Number(row.cycle),
    innings: Number(row.innings) === 2 ? 2 : 1,
    over: Number(row.over),
    bucket: String(row.bucket) as PredictionBucket,
    points: row.points === null || row.points === undefined ? null : Number(row.points),
    scored: Boolean(row.scored),
    actualRuns:
      row.actual_runs === null || row.actual_runs === undefined ? null : Number(row.actual_runs),
    actualBucket: row.actual_bucket ? (String(row.actual_bucket) as PredictionBucket) : null,
    createdAt: new Date(String(row.created_at)).toISOString()
  };
}

export async function submitPrediction(
  pool: Pool,
  input: SubmitPredictionInput
): Promise<PredictionRecord> {
  return withTransaction(pool, async (client) => {
    // Lock the match row so prediction locking never races with insertNextBall.
    const matchRes = await client.query(
      `SELECT id, name, status, team_a, team_b, overs_limit, current_cycle
       FROM matches
       WHERE id = $1
       FOR UPDATE`,
      [input.matchId]
    );
    if (matchRes.rowCount === 0) {
      throw new HttpError(404, 'MATCH_NOT_FOUND', `Match "${input.matchId}" was not found.`);
    }

    const match = mapMatchRow(matchRes.rows[0]);
    if (input.over < 0 || input.over >= match.oversLimit) {
      throw new HttpError(
        400,
        'INVALID_OVER',
        `Over must be between 0 and ${match.oversLimit - 1}.`
      );
    }

    const ballsRes = await client.query(
      `SELECT match_id, seq, cycle, innings, over, ball_in_over, legal, batter, bowler,
              runs_bat, extras, extra_type, total_runs, wicket, dismissal, commentary, commentary_source, created_at
       FROM balls
       WHERE match_id = $1 AND cycle = $2
       ORDER BY seq ASC`,
      [input.matchId, match.currentCycle]
    );
    const cycleBalls = ballsRes.rows.map(mapBallRow);
    const scoreboard = computeScoreboard(cycleBalls, {
      teamA: match.teamA,
      teamB: match.teamB,
      oversLimit: match.oversLimit,
      cycle: match.currentCycle
    });

    if (scoreboard.status === 'completed' || !scoreboard.nextOver) {
      throw new HttpError(
        409,
        'OVER_LOCKED',
        'No upcoming over is open for predictions right now.'
      );
    }

    const requestedHasBalls = cycleBalls.some(
      (b) => b.innings === input.innings && b.over === input.over
    );
    const isPastInnings = input.innings < scoreboard.nextOver.innings;
    const isPastOver =
      input.innings === scoreboard.nextOver.innings && input.over < scoreboard.nextOver.over;

    if (requestedHasBalls || isPastInnings || isPastOver) {
      throw new HttpError(
        409,
        'OVER_LOCKED',
        `Over ${input.over + 1} (innings ${input.innings}) is already locked.`
      );
    }

    if (
      input.innings !== scoreboard.nextOver.innings ||
      input.over !== scoreboard.nextOver.over
    ) {
      throw new HttpError(
        409,
        'NOT_NEXT_OVER',
        `Only the next over is open (innings ${scoreboard.nextOver.innings}, over ${scoreboard.nextOver.over}).`
      );
    }

    let inserted: Record<string, unknown>;
    try {
      const insertRes = await client.query(
        `INSERT INTO predictions (id, match_id, user_id, cycle, innings, over, bucket)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, match_id, user_id, cycle, innings, over, bucket, points, scored, created_at`,
        [
          crypto.randomUUID(),
          input.matchId,
          input.userId,
          match.currentCycle,
          input.innings,
          input.over,
          input.bucket
        ]
      );
      inserted = insertRes.rows[0];
    } catch (err) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        throw new HttpError(
          409,
          'DUPLICATE_PREDICTION',
          'You already submitted a prediction for this over.'
        );
      }
      throw err;
    }

    return mapPredictionRow(inserted);
  });
}

export interface ScoreOverResult {
  scored: boolean;
  runs: number;
  bucket: PredictionBucket;
  updatedCount: number;
}

/**
 * Idempotent over scoring: uses over_results primary key so retrying never double-scores.
 */
export async function scoreOverIfComplete(
  pool: Pool,
  matchId: string,
  cycle: number,
  innings: 1 | 2,
  over: number
): Promise<ScoreOverResult> {
  return withTransaction(pool, async (client) => {
    const sumRes = await client.query(
      `SELECT COALESCE(SUM(total_runs), 0) AS runs, COUNT(*) AS ball_count
       FROM balls
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4`,
      [matchId, cycle, innings, over]
    );
    const runs = Number(sumRes.rows[0].runs);
    const ballCount = Number(sumRes.rows[0].ball_count);
    const bucket = runsToBucket(runs);

    if (ballCount === 0) {
      return { scored: false, runs: 0, bucket, updatedCount: 0 };
    }

    const resultInsert = await client.query(
      `INSERT INTO over_results (match_id, cycle, innings, over, runs, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id, cycle, innings, over) DO NOTHING
       RETURNING runs, bucket`,
      [matchId, cycle, innings, over, runs, bucket]
    );

    if (resultInsert.rowCount === 0) {
      return { scored: false, runs, bucket, updatedCount: 0 };
    }

    const predRes = await client.query(
      `SELECT id, bucket
       FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over = $4 AND scored = FALSE`,
      [matchId, cycle, innings, over]
    );

    let updatedCount = 0;
    for (const row of predRes.rows) {
      const predictedBucket = String(row.bucket) as PredictionBucket;
      const pts = pointsForPrediction(predictedBucket, bucket);
      await client.query(
        `UPDATE predictions SET points = $2, scored = TRUE WHERE id = $1`,
        [row.id, pts]
      );
      updatedCount += 1;
    }

    return { scored: true, runs, bucket, updatedCount };
  });
}

export async function getLeaderboard(
  pool: Pool,
  matchId: string
): Promise<LeaderboardEntry[]> {
  const res = await pool.query(
    `SELECT u.id AS user_id,
            u.name AS name,
            COALESCE(SUM(p.points), 0) AS points,
            COUNT(p.id) AS predictions
     FROM predictions p
     JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.scored = TRUE
     GROUP BY u.id, u.name`,
    [matchId]
  );

  return rankLeaderboard(
    res.rows.map((row) => ({
      userId: String(row.user_id),
      name: String(row.name),
      points: Number(row.points),
      predictions: Number(row.predictions)
    }))
  );
}

export async function getMyPredictions(
  pool: Pool,
  matchId: string,
  userId: string
): Promise<PredictionRecord[]> {
  const res = await pool.query(
    `SELECT p.id, p.match_id, p.user_id, p.cycle, p.innings, p.over, p.bucket,
            p.points, p.scored, p.created_at,
            r.runs AS actual_runs, r.bucket AS actual_bucket
     FROM predictions p
     LEFT JOIN over_results r
       ON r.match_id = p.match_id
      AND r.cycle = p.cycle
      AND r.innings = p.innings
      AND r.over = p.over
     WHERE p.match_id = $1 AND p.user_id = $2
     ORDER BY p.cycle DESC, p.innings DESC, p.over DESC`,
    [matchId, userId]
  );
  return res.rows.map(mapPredictionRow);
}
