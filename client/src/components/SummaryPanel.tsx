import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api';

export interface SummaryResponse {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  highlights: [string, string, string];
  stats?: {
    overs?: string;
  };
  source: 'llm' | 'template';
}

function parseOversToLegalBalls(overs?: string): number {
  if (!overs) return 0;
  const parts = overs.split('.');
  const completed = Number(parts[0]) || 0;
  const rem = Number(parts[1]) || 0;
  return completed * 6 + rem;
}

/**
 * Changes when cycle, innings, completed overs, or match status advance
 * (so mid-over innings-end all-out or chase triggers a fresh summary too).
 */
export function getSummaryRefreshKey(
  cycle?: number,
  innings?: 1 | 2,
  completedOvers?: number,
  matchStatus?: string
): string {
  return `${cycle ?? 1}:${innings ?? 0}:${completedOvers ?? 0}:${matchStatus ?? ''}`;
}

/**
 * Prevents older in-flight summary responses from overwriting newer cycle/innings/overs data.
 */
export function shouldAcceptSummary(
  current: SummaryResponse | null,
  next: SummaryResponse
): boolean {
  if (!current) return true;
  if (next.cycle !== current.cycle) return next.cycle > current.cycle;
  if (next.innings !== current.innings) return next.innings > current.innings;
  return (
    parseOversToLegalBalls(next.stats?.overs) >=
    parseOversToLegalBalls(current.stats?.overs)
  );
}

export function formatSummaryContext(summary: SummaryResponse): string {
  return `Cycle ${summary.cycle} · Innings ${summary.innings} · Overs ${summary.stats?.overs ?? '0.0'}`;
}

interface Props {
  matchId: string;
  cycle?: number;
  innings?: 1 | 2;
  completedOvers?: number;
  matchStatus?: string;
  liveSummary?: SummaryResponse | null;
}

export function SummaryPanel({
  matchId,
  cycle,
  innings,
  completedOvers,
  matchStatus,
  liveSummary
}: Props) {
  const [summary, setSummary] = useState<SummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestReqRef = useRef(0);

  const refreshKey = getSummaryRefreshKey(cycle, innings, completedOvers, matchStatus);

  const load = useCallback(async () => {
    const reqId = latestReqRef.current + 1;
    latestReqRef.current = reqId;
    setLoading(true);
    setError(null);
    try {
      const qs = innings ? `?innings=${innings}` : '';
      const data = await apiFetch<SummaryResponse>(
        `/api/matches/${encodeURIComponent(matchId)}/summary${qs}`
      );
      if (reqId !== latestReqRef.current) return;
      setSummary((prev) => (shouldAcceptSummary(prev, data) ? data : prev));
    } catch (err) {
      if (reqId === latestReqRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to load summary.');
      }
    } finally {
      if (reqId === latestReqRef.current) {
        setLoading(false);
      }
    }
  }, [matchId, innings]);

  // Clear previous cycle summary immediately when a new cycle begins.
  useEffect(() => {
    if (cycle === undefined) return;
    setSummary((prev) => (prev && prev.cycle < cycle ? null : prev));
  }, [cycle]);

  // Accept pushed innings-end summary over WebSocket immediately.
  useEffect(() => {
    if (!liveSummary || liveSummary.matchId !== matchId) return;
    setSummary((prev) => (shouldAcceptSummary(prev, liveSummary) ? liveSummary : prev));
  }, [liveSummary, matchId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  return (
    <section className="card" aria-labelledby="summary-heading">
      <div className="section-header">
        <div>
          <h3 id="summary-heading">Innings summary</h3>
          {summary && (
            <div className="muted small">{formatSummaryContext(summary)}</div>
          )}
        </div>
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
