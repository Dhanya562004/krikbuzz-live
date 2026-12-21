import { useEffect, useState } from 'react';
import { apiFetch } from './api';
import { useAuth } from './auth/AuthContext';
import { AuthScreen } from './components/AuthScreen';
import { BallFeed } from './components/BallFeed';
import { ConnectionBadge, ReconnectBanner } from './components/ConnectionBadge';
import { ScoreboardCard } from './components/ScoreboardCard';
import { useMatchSocket } from './hooks/useMatchSocket';
import { MatchSummary } from './types';

function MatchCentre({ match, onBack }: { match: MatchSummary; onBack: () => void }) {
  const { balls, scoreboard, status, loading, error, retry } = useMatchSocket(match.id);

  return (
    <div className="stack">
      <div className="toolbar">
        <button type="button" className="btn-secondary" onClick={onBack}>
          ← Matches
        </button>
        <ConnectionBadge status={status} />
      </div>

      <ReconnectBanner status={status} />

      {loading && !scoreboard && <div className="card muted">Loading match feed…</div>}

      {error && (
        <div role="alert" className="card error-box">
          <p>{error}</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}

      {scoreboard && <ScoreboardCard match={match} scoreboard={scoreboard} />}

      <BallFeed balls={balls} />
    </div>
  );
}

export default function App() {
  const { user, logout } = useAuth();
  const [matches, setMatches] = useState<MatchSummary[]>([]);
  const [selectedMatchId, setSelectedMatchId] = useState<string | null>('demo');
  const [showAuth, setShowAuth] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMatches = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<{ matches: MatchSummary[] }>('/api/matches');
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

  const activeMatch =
    matches.find((m) => m.id === selectedMatchId) ?? null;

  return (
    <div className="app-shell">
      <header className="top-bar">
        <h1>Krikbuzz Live</h1>
        <div className="header-actions">
          {user ? (
            <>
              <span className="muted small user-name">{user.name}</span>
              <button type="button" className="btn-secondary" onClick={logout}>
                Sign out
              </button>
            </>
          ) : (
            <button type="button" className="btn-secondary" onClick={() => setShowAuth(true)}>
              Sign in
            </button>
          )}
        </div>
      </header>

      <main className="content">
        {showAuth ? (
          <AuthScreen onDone={() => setShowAuth(false)} />
        ) : activeMatch ? (
          <MatchCentre match={activeMatch} onBack={() => setSelectedMatchId(null)} />
        ) : (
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
                <li key={match.id} className="card match-item">
                  <div>
                    <div className="match-title">{match.name}</div>
                    <div className="muted small">
                      {match.teams[0]} vs {match.teams[1]} · {match.status}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => setSelectedMatchId(match.id)}
                  >
                    Open
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
