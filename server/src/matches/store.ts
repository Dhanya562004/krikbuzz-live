import { Pool } from 'pg';
import { withTransaction } from '../db';
import { Ball, ExtraType, MatchStatus, MatchSummary } from '../types';

export class CycleChangedError extends Error {
  constructor(expected: number, actual: number) {
    super(`Match cycle changed from ${expected} to ${actual}`);
    this.name = 'CycleChangedError';
  }
}

export interface BallDraft {
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  legal: boolean;
  batter: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  wicket: boolean;
  dismissal: string | null;
  commentary?: string | null;
  commentarySource?: 'llm' | 'template' | null;
  matchStatusAfter?: MatchStatus;
}

export function mapMatchRow(row: Record<string, unknown>): MatchSummary {
  const teamA = String(row.team_a);
  const teamB = String(row.team_b);
  return {
    id: String(row.id),
    name: String(row.name),
    status: String(row.status) as MatchStatus,
    teams: [teamA, teamB],
    teamA,
    teamB,
    oversLimit: Number(row.overs_limit),
    currentCycle: Number(row.current_cycle)
  };
}

export function mapBallRow(row: Record<string, unknown>): Ball {
  return {
    matchId: String(row.match_id),
    seq: Number(row.seq),
    cycle: Number(row.cycle),
    innings: Number(row.innings) === 2 ? 2 : 1,
    over: Number(row.over),
    ballInOver: Number(row.ball_in_over),
    legal: Boolean(row.legal),
    batter: String(row.batter),
    bowler: String(row.bowler),
    runsBat: Number(row.runs_bat),
    extras: Number(row.extras),
    extraType: row.extra_type ? (String(row.extra_type) as ExtraType) : null,
    totalRuns: Number(row.total_runs),
    wicket: Boolean(row.wicket),
    dismissal: row.dismissal ? String(row.dismissal) : null,
    commentary: row.commentary ? String(row.commentary) : null,
    commentarySource:
      row.commentary_source === 'llm' || row.commentary_source === 'template'
        ? row.commentary_source
        : null,
    createdAt: new Date(String(row.created_at)).toISOString()
  };
}

const BALL_COLUMNS = `match_id, seq, cycle, innings, over, ball_in_over, legal, batter, bowler,
  runs_bat, extras, extra_type, total_runs, wicket, dismissal, commentary, commentary_source, created_at`;

export async function listMatches(pool: Pool): Promise<MatchSummary[]> {
  const result = await pool.query(
    `SELECT id, name, status, team_a, team_b, overs_limit, current_cycle
     FROM matches
     ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at ASC`
  );
  return result.rows.map(mapMatchRow);
}

export async function getMatchById(pool: Pool, matchId: string): Promise<MatchSummary | null> {
  const result = await pool.query(
    `SELECT id, name, status, team_a, team_b, overs_limit, current_cycle
     FROM matches
     WHERE id = $1`,
    [matchId]
  );
  if (result.rowCount === 0) return null;
  return mapMatchRow(result.rows[0]);
}

export async function getBallsSince(
  pool: Pool,
  matchId: string,
  sinceSeq: number
): Promise<Ball[]> {
  const result = await pool.query(
    `SELECT ${BALL_COLUMNS}
     FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, sinceSeq]
  );
  return result.rows.map(mapBallRow);
}

export async function getBallsForCycle(
  pool: Pool,
  matchId: string,
  cycle: number
): Promise<Ball[]> {
  const result = await pool.query(
    `SELECT ${BALL_COLUMNS}
     FROM balls
     WHERE match_id = $1 AND cycle = $2
     ORDER BY seq ASC`,
    [matchId, cycle]
  );
  return result.rows.map(mapBallRow);
}

export async function getMaxSeq(pool: Pool, matchId: string): Promise<number> {
  const result = await pool.query(
    'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM balls WHERE match_id = $1',
    [matchId]
  );
  return Number(result.rows[0].max_seq);
}

export async function insertNextBall(
  pool: Pool,
  matchId: string,
  draft: BallDraft,
  opts: { checkCurrentCycle?: boolean } = {}
): Promise<Ball> {
  return withTransaction(pool, async (client) => {
    // Lock the match row so concurrent writers assign strictly increasing, gapless seq values.
    const lockRes = await client.query(
      'SELECT id, current_cycle FROM matches WHERE id = $1 FOR UPDATE',
      [matchId]
    );
    if (lockRes.rowCount === 0) {
      throw new Error(`Match not found: ${matchId}`);
    }
    const dbCycle = Number(lockRes.rows[0].current_cycle);
    if (opts.checkCurrentCycle && dbCycle !== draft.cycle) {
      throw new CycleChangedError(draft.cycle, dbCycle);
    }

    const seqRes = await client.query(
      'SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM balls WHERE match_id = $1',
      [matchId]
    );
    const nextSeq = Number(seqRes.rows[0].next_seq);

    const insertRes = await client.query(
      `INSERT INTO balls (
         match_id, seq, cycle, innings, over, ball_in_over, legal,
         batter, bowler, runs_bat, extras, extra_type, total_runs,
         wicket, dismissal, commentary, commentary_source
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
       RETURNING ${BALL_COLUMNS}`,
      [
        matchId,
        nextSeq,
        draft.cycle,
        draft.innings,
        draft.over,
        draft.ballInOver,
        draft.legal,
        draft.batter,
        draft.bowler,
        draft.runsBat,
        draft.extras,
        draft.extraType,
        draft.totalRuns,
        draft.wicket,
        draft.dismissal,
        draft.commentary ?? null,
        draft.commentarySource ?? null
      ]
    );

    if (draft.matchStatusAfter) {
      await client.query(
        'UPDATE matches SET status = $2, updated_at = NOW() WHERE id = $1',
        [matchId, draft.matchStatusAfter]
      );
    }

    return mapBallRow(insertRes.rows[0]);
  });
}

export async function startNewCycle(pool: Pool, matchId: string): Promise<MatchSummary> {
  return withTransaction(pool, async (client) => {
    const res = await client.query(
      `UPDATE matches
       SET current_cycle = current_cycle + 1, status = 'live', updated_at = NOW()
       WHERE id = $1
       RETURNING id, name, status, team_a, team_b, overs_limit, current_cycle`,
      [matchId]
    );
    if (res.rowCount === 0) {
      throw new Error(`Match not found: ${matchId}`);
    }
    return mapMatchRow(res.rows[0]);
  });
}
