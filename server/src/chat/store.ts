import crypto from 'crypto';
import { Pool } from 'pg';

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

function mapChatRow(row: Record<string, unknown>): ChatMessage {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    userId: String(row.user_id),
    userName: String(row.user_name),
    text: String(row.text),
    createdAt: new Date(String(row.created_at)).toISOString()
  };
}

export async function insertChatMessage(
  pool: Pool,
  input: { matchId: string; userId: string; userName: string; text: string }
): Promise<ChatMessage> {
  const res = await pool.query(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, match_id, user_id, user_name, text, created_at`,
    [crypto.randomUUID(), input.matchId, input.userId, input.userName, input.text]
  );
  return mapChatRow(res.rows[0]);
}

export async function getRecentChatMessages(
  pool: Pool,
  matchId: string,
  limit: number = 50
): Promise<ChatMessage[]> {
  const clamped = Math.max(1, Math.min(100, Math.floor(limit)));
  const res = await pool.query(
    `SELECT id, match_id, user_id, user_name, text, created_at
     FROM (
       SELECT id, match_id, user_id, user_name, text, created_at
       FROM chat_messages
       WHERE match_id = $1
       ORDER BY created_at DESC
       LIMIT $2
     ) recent
     ORDER BY created_at ASC`,
    [matchId, clamped]
  );
  return res.rows.map(mapChatRow);
}
