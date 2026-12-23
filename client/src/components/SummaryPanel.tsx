import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api';

export interface SummaryResponse {
  matchId: string;
  cycle: number;
  innings: 1 | 2;
  highlights: [string, string, string];
  stats?: {
    team?: string;
    runs?: number;
    wickets?: number;
    overs?: string;
  };
  source: 'llm' | 'template';
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function getLastCompletedKey(matchId: string): string {
  return `krikbuzz_last_completed_summary_${matchId}`;
}

export function readLastCompletedSummary(
  matchId: string,
  storage?: StorageLike | null
): SummaryResponse | null {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return null;
    const raw = target.getItem(getLastCompletedKey(matchId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SummaryResponse>;
    if (
      parsed &&
      parsed.matchId === matchId &&
      typeof parsed.cycle === 'number' &&
      (parsed.innings === 1 || parsed.innings === 2) &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.length === 3
    ) {
      return parsed as SummaryResponse;
    }
    return null;
  } catch {
    return null;
  }
}

export function writeLastCompletedSummary(
  matchId: string,
  summary: SummaryResponse,
  storage?: StorageLike | null
): void {
  try {
    const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null);
    if (!target) return;
    target.setItem(getLastCompletedKey(matchId), JSON.stringify(summary));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

/**
 * Only replace "Last completed innings" when a newer completed innings arrives.
 */
export function shouldAcceptLastCompleted(
  current: SummaryResponse | null,
  next: SummaryResponse
): boolean {
  if (!current) return true;
  if (next.cycle !== current.cycle) return next.cycle > current.cycle;
  return next.innings > current.innings;
}

/**
 * Tells the panel which completed innings to fetch after a page reload
 * (so "Last completed innings" still loads even without localStorage).
 */
export function getCompletedInningsToFetch(
  cycle: number | undefined,
  innings: 1 | 2 | undefined,
  matchStatus: string | undefined,
  current: SummaryResponse | null
): 1 | 2 | null {
  if (cycle === undefined) return null;
  let target: 1 | 2 | null = null;
  if (matchStatus === 'completed') {
    target = 2;
  } else if (matchStatus === 'innings_break' || innings === 2) {
    target = 1;
  }
  if (!target) return null;
  const isStale =
    !current ||
    current.cycle < cycle ||
    (current.cycle === cycle && current.innings < target);
  return isStale ? target : null;
}

export function formatLastCompletedHeader(summary: SummaryResponse): string {
  const s = summary.stats;
  if (s && s.team && typeof s.runs === 'number' && typeof s.wickets === 'number') {
    return `Cycle ${summary.cycle} · Innings ${summary.innings} · ${s.team} ${s.runs}/${s.wickets} (${s.overs ?? '0.0'} ov)`;
  }
  return formatSummaryContext(summary);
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
  const [lastCompleted, setLastCompleted] = useState<SummaryResponse | null>(() =>
    readLastCompletedSummary(matchId)
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latestReqRef = useRef(0);

  const saveCompleted = useCallback(
    (completed: SummaryResponse) => {
      setLastCompleted((prev) => {
        if (!shouldAcceptLastCompleted(prev, completed)) return prev;
        writeLastCompletedSummary(matchId, completed);
        return completed;
      });
    },
    [matchId]
  );

  // Reload stored "Last completed innings" if matchId changes.
  useEffect(() => {
    setLastCompleted(readLastCompletedSummary(matchId));
  }, [matchId]);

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
      if (
        (matchStatus === 'innings_break' && data.innings === 1) ||
        (matchStatus === 'completed' && data.innings === 2)
      ) {
        saveCompleted(data);
      }
    } catch (err) {
      if (reqId === latestReqRef.current) {
        setError(err instanceof Error ? err.message : 'Failed to load summary.');
      }
    } finally {
      if (reqId === latestReqRef.current) {
        setLoading(false);
      }
    }
  }, [matchId, innings, matchStatus, saveCompleted]);

  // After a page reload in innings 2 (or break/completed), fetch the latest finished innings
  // if localStorage is missing OR holds an older cycle/innings summary.
  useEffect(() => {
    const targetInnings = getCompletedInningsToFetch(cycle, innings, matchStatus, lastCompleted);
    if (!targetInnings) return;
    let cancelled = false;
    void apiFetch<SummaryResponse>(
      `/api/matches/${encodeURIComponent(matchId)}/summary?innings=${targetInnings}`
    )
      .then((data) => {
        if (!cancelled) saveCompleted(data);
      })
      .catch(() => {
        // Non-fatal: existing localStorage value (if any) stays visible.
      });
    return () => {
      cancelled = true;
    };
  }, [matchId, cycle, innings, matchStatus, lastCompleted, saveCompleted]);

  // Clear previous cycle summary immediately when a new cycle begins.
  // (Keep "Last completed innings" on screen until the next innings ends.)
  useEffect(() => {
    if (cycle === undefined) return;
    setSummary((prev) => (prev && prev.cycle < cycle ? null : prev));
  }, [cycle]);

  // Accept pushed innings-end summary over WebSocket immediately.
  useEffect(() => {
    if (!liveSummary || liveSummary.matchId !== matchId) return;
    setSummary((prev) => (shouldAcceptSummary(prev, liveSummary) ? liveSummary : prev));
    saveCompleted(liveSummary);
  }, [liveSummary, matchId, saveCompleted]);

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

      {lastCompleted && (
        <div className="last-completed-box" aria-labelledby="last-completed-heading">
          <h4 id="last-completed-heading">Last completed innings</h4>
          <div className="muted small">{formatLastCompletedHeader(lastCompleted)}</div>
          <ol className="summary-list">
            {lastCompleted.highlights.map((item, idx) => (
              <li key={idx} className="summary-item">
                {item}
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
