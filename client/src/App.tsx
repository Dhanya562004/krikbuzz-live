import { useEffect, useState } from 'react';

interface MatchSummary {
  id: string;
  name: string;
  status: string;
  teams: [string, string];
}

export default function App() {
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/matches');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setMatches(data.matches ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load matches');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadMatches();
  }, []);

  return (
    <div className="app-shell">
      <header className="top-bar">
        <h1>Krikbuzz Live</h1>
        <span className="pill pill-live">Live Ready</span>
      </header>

      <main className="content">
        <section aria-labelledby="matches-heading">
          <h2 id="matches-heading">Matches</h2>

          {loading && <p className="muted">Loading matches…</p>}

          {error && (
            <div role="alert" className="card error-box">
              <p>Could not load matches: {error}</p>
              <button type="button" onClick={loadMatches}>
                Retry
              </button>
            </div>
          )}

          {!loading && !error && matches.length === 0 && (
            <p className="muted">No matches available right now.</p>
          )}

          <ul className="match-list">
            {matches.map((match) => (
              <li key={match.id} className="card">
                <div className="match-title">{match.name}</div>
                <div className="muted">
                  {match.teams[0]} vs {match.teams[1]} · {match.status}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
