import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from './api';
import { useAuth } from './auth/AuthContext';
import { AskMatchPanel } from './components/AskMatchPanel';
import { AuthScreen } from './components/AuthScreen';
import { BallFeed } from './components/BallFeed';
import { ChatPanel } from './components/ChatPanel';
import { ConnectionBadge, ReconnectBanner } from './components/ConnectionBadge';
import { LeaderboardPanel } from './components/LeaderboardPanel';
import { PredictionsPanel } from './components/PredictionsPanel';
import { ScoreboardCard } from './components/ScoreboardCard';
import { SummaryPanel, SummaryResponse } from './components/SummaryPanel';
import { WicketNotifyToggle } from './components/WicketNotifyToggle';
import { useMatchSocket } from './hooks/useMatchSocket';
import { ChatMessage, LeaderboardEntry, MatchSummary } from './types';

function MatchCentre({
  match,
  onBack,
  onRequireAuth
}: {
  match: MatchSummary;
  onBack: () => void;
  onRequireAuth: () => void;
}) {
  const [liveLeaderboard, setLiveLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [leaderboardTick, setLeaderboardTick] = useState(0);
  const [incomingChat, setIncomingChat] = useState<ChatMessage | null>(null);
  const [liveSummary, setLiveSummary] = useState<SummaryResponse | null>(null);

  const handleCustomMessage = useCallback((msg: Record<string, unknown>) => {
    if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
      setLiveLeaderboard(msg.leaderboard as LeaderboardEntry[]);
      setLeaderboardTick((t) => t + 1);
      return;
    }
    if (msg.type === 'chat' && typeof msg.id === 'string') {
      setIncomingChat(msg as unknown as ChatMessage);
      return;
    }
    if (msg.type === 'summary' && msg.summary && typeof msg.summary === 'object') {
      setLiveSummary(msg.summary as SummaryResponse);
    }
  }, []);

  const { balls, scoreboard, status, loading, error, retry } = useMatchSocket(
    match.id,
    handleCustomMessage
  );

  const currentCycleBalls = scoreboard
    ? balls.filter((b) => b.cycle === scoreboard.cycle)
    : balls;
  const latestBall = currentCycleBalls.length > 0 ? currentCycleBalls[currentCycleBalls.length - 1] : null;
  const summaryInnings: 1 | 2 | undefined =
    scoreboard?.status === 'innings_break' ? 1 : scoreboard?.innings;
  const completedOvers = scoreboard ? Math.floor(scoreboard.legalBalls / 6) : 0;

  return (
    <div className="stack">
      <div className="toolbar">
        <button type="button" className="btn-secondary" onClick={onBack}>
          ← Matches
        </button>
        <div className="header-actions">
          <WicketNotifyToggle latestBall={latestBall} />
          <ConnectionBadge status={status} />
        </div>
      </div>

      <ReconnectBanner status={status} />

      {loading && !scoreboard && (
        <div className="card stack-tight" aria-busy="true" aria-label="Loading match feed">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
        </div>
      )}

      {error && (
        <div role="alert" className="card error-box">
          <p>{error}</p>
          <button type="button" onClick={retry}>
            Retry
          </button>
        </div>
      )}

      {scoreboard && <ScoreboardCard match={match} scoreboard={scoreboard} />}

      <PredictionsPanel
        matchId={match.id}
        scoreboard={scoreboard}
        lastLeaderboardTick={leaderboardTick}
        onRequireAuth={onRequireAuth}
      />

      <LeaderboardPanel matchId={match.id} liveLeaderboard={liveLeaderboard} />

      <AskMatchPanel matchId={match.id} scoreboard={scoreboard} />

      <SummaryPanel
        matchId={match.id}
        cycle={scoreboard?.cycle}
        innings={summaryInnings}
        completedOvers={completedOvers}
        matchStatus={scoreboard?.status}
        liveSummary={liveSummary}
      />

      <ChatPanel
        matchId={match.id}
        incomingMessage={incomingChat}
        onRequireAuth={onRequireAuth}
      />

      <BallFeed balls={currentCycleBalls} />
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
      const data = await apiFetch<MatchSummary[]>('/api/matches');
      setMatches(Array.isArray(data) ? data : []);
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
      <a href="#main-content" className="skip-link">
        Skip to match content
      </a>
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

      <main id="main-content" className="content" tabIndex={-1}>
        {showAuth ? (
          <AuthScreen onDone={() => setShowAuth(false)} />
        ) : activeMatch ? (
          <MatchCentre
            match={activeMatch}
            onBack={() => setSelectedMatchId(null)}
            onRequireAuth={() => setShowAuth(true)}
          />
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
