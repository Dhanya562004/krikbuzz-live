import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { useAuth } from '../auth/AuthContext';
import { Prediction, PredictionBucket, Scoreboard } from '../types';

const BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

interface Props {
  matchId: string;
  scoreboard: Scoreboard | null;
  lastLeaderboardTick: number;
  onRequireAuth: () => void;
}

export function PredictionsPanel({
  matchId,
  scoreboard,
  lastLeaderboardTick,
  onRequireAuth
}: Props) {
  const { token, user } = useAuth();
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadMine = useCallback(async () => {
    if (!token) {
      setPredictions([]);
      return;
    }
    setLoading(true);
    try {
      const data = await apiFetch<{ predictions: Prediction[] }>(
        `/api/matches/${encodeURIComponent(matchId)}/predictions/mine`,
        {},
        token
      );
      setPredictions(data.predictions ?? []);
    } catch {
      // Non-fatal: panel shows empty state cleanly
    } finally {
      setLoading(false);
    }
  }, [matchId, token]);

  useEffect(() => {
    void loadMine();
  }, [loadMine, lastLeaderboardTick]);

  const nextOver = scoreboard?.nextOver ?? null;
  const currentCycle = scoreboard?.cycle ?? 1;
  const alreadyPredicted = nextOver
    ? predictions.find(
        (p) =>
          p.cycle === currentCycle &&
          p.innings === nextOver.innings &&
          p.over === nextOver.over
      )
    : undefined;

  const ballsLeftInCurrentOver =
    scoreboard && scoreboard.status === 'live'
      ? Math.max(0, 6 - (scoreboard.legalBalls % 6))
      : 0;

  const submit = async (bucket: PredictionBucket) => {
    if (!token) {
      onRequireAuth();
      return;
    }
    if (!nextOver) return;
    setError(null);
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<{ prediction: Prediction }>(
        `/api/matches/${encodeURIComponent(matchId)}/predictions`,
        {
          method: 'POST',
          body: JSON.stringify({
            innings: nextOver.innings,
            over: nextOver.over,
            bucket
          })
        },
        token
      );
      setPredictions((prev) => [res.prediction, ...prev]);
      setFeedback(`Locked in ${bucket} runs for Over ${nextOver.over + 1}!`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save prediction.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section className="card" aria-labelledby="predictions-heading">
      <div className="section-header">
        <h3 id="predictions-heading">Next-over prediction</h3>
        {nextOver && (
          <span className="muted small">
            Inn {nextOver.innings} · Over {nextOver.over + 1}
          </span>
        )}
      </div>

      {!user ? (
        <div className="stack-tight">
          <p className="muted small">
            Sign in to predict total runs in the next over (10 pts exact, 3 pts adjacent).
          </p>
          <button type="button" className="btn-primary" onClick={onRequireAuth}>
            Sign in to predict
          </button>
        </div>
      ) : !nextOver ? (
        <p className="muted small">Over predictions are locked until the next over opens.</p>
      ) : (
        <div className="stack-tight">
          <p className="muted small">
            Predict runs for <strong>Over {nextOver.over + 1}</strong> (locks when its first ball is bowled
            {ballsLeftInCurrentOver > 0 ? ` — ${ballsLeftInCurrentOver} legal ball${ballsLeftInCurrentOver === 1 ? '' : 's'} left in current over` : ''}).
          </p>

          <div className="bucket-grid" role="group" aria-label="Run bucket options">
            {BUCKETS.map((bucket) => {
              const selected = alreadyPredicted?.bucket === bucket;
              return (
                <button
                  key={bucket}
                  type="button"
                  className={selected ? 'btn-primary bucket-btn' : 'btn-secondary bucket-btn'}
                  disabled={submitting || Boolean(alreadyPredicted)}
                  aria-pressed={selected}
                  onClick={() => void submit(bucket)}
                >
                  {bucket} runs
                </button>
              );
            })}
          </div>

          {alreadyPredicted && (
            <p className="muted small">
              Locked: your pick for Over {nextOver.over + 1} is <strong>{alreadyPredicted.bucket}</strong>.
            </p>
          )}
        </div>
      )}

      {feedback && (
        <p className="success-text small" role="status">
          {feedback}
        </p>
      )}
      {error && (
        <p className="error-text small" role="alert">
          {error}
        </p>
      )}

      {user && (
        <div className="pred-history">
          <div className="muted small">Your recent picks</div>
          {loading && predictions.length === 0 ? (
            <p className="muted small">Loading picks…</p>
          ) : predictions.length === 0 ? (
            <p className="muted small">No predictions yet.</p>
          ) : (
            <ul className="mini-list">
              {predictions.slice(0, 6).map((p) => (
                <li key={p.id} className="mini-item">
                  <span>
                    C{p.cycle} I{p.innings} Ov {p.over + 1}: <strong>{p.bucket}</strong>
                  </span>
                  <span className={p.scored ? (p.points === 10 ? 'pts-exact' : p.points === 3 ? 'pts-adj' : 'muted small') : 'muted small'}>
                    {p.scored
                      ? `${p.actualRuns} runs (${p.actualBucket}) · +${p.points} pts`
                      : 'Pending'}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
