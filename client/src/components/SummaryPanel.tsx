import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api';

interface SummaryResponse {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  highlights: [string, string, string];
  source: 'llm' | 'template';
}

export function SummaryPanel({ matchId, innings }: { matchId: string; innings?: 1 | 2 }) {
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = innings ? `?innings=${innings}` : '';
      const data = await apiFetch<SummaryResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/summary${qs}`
      );
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load summary.');
    } finally {
      setLoading(false);
    }
  }, [matchId, innings]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="card" aria-labelledby="summary-heading">
      <div className="section-header">
        <h3 id="summary-heading">Innings summary</h3>
        <button type="button" className="btn-chip" onClick={() => void load()} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {error && (
        <div role="alert" className="error-box" style={{ marginTop: '0.5rem' }}>
          <span className="small">{error}</span>
          <button type="button" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {!summary && loading && <p className="muted small">Building highlights…</p>}

      {summary && (
        <ol className="summary-list">
          {summary.highlights.map((item, idx) => (
            <li key={idx} className="summary-item">
              {item}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
