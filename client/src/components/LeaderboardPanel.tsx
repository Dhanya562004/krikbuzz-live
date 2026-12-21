import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { LeaderboardEntry } from '../types';

interface Props {
  matchId: string;
  liveLeaderboard: LeaderboardEntry[] | null;
}

export function LeaderboardPanel({ matchId, liveLeaderboard }: Props) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ leaderboard: LeaderboardEntry[] }>(
        `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
      );
      setEntries(data.leaderboard ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (liveLeaderboard) {
      setEntries(liveLeaderboard);
      setLoading(false);
      setError(null);
    }
  }, [liveLeaderboard]);

  return (
    <section className="card" aria-labelledby="leaderboard-heading">
      <div className="section-header">
        <h3 id="leaderboard-heading">Leaderboard</h3>
        <span className="muted small">Live updates</span>
      </div>

      {loading && <p className="muted small">Loading leaderboard…</p>}

      {error && (
        <div role="alert" className="error-box">
          <span className="small">{error}</span>
          <button type="button" onClick={load}>
            Retry
          </button>
        </div>
      )}

      {!loading && !error && entries.length === 0 && (
        <p className="muted small">No scored predictions yet. Make a pick before the next over starts!</p>
      )}

      {entries.length > 0 && (
        <ol className="mini-list">
          {entries.map((entry) => (
            <li key={entry.userId} className="mini-item">
              <span>
                <strong>#{entry.rank}</strong> {entry.name}
              </span>
              <span className="small">
                <strong>{entry.points} pts</strong>{' '}
                <span className="muted">({entry.predictions})</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
