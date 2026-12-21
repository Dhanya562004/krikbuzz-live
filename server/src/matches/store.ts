import { Pool } from 'pg';
import { MatchStatus, MatchSummary } from '../types';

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
