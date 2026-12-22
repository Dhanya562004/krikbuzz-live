import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api';
import { Ball, ConnectionStatus, Scoreboard } from '../types';

function readStoredScoreboard(matchId: string): Scoreboard | null {
  try {
    const raw = window.localStorage.getItem(`krikbuzz_last_sb_${matchId}`);
    return raw ? (JSON.parse(raw) as Scoreboard) : null;
  } catch {
    return null;
  }
}

function writeStoredScoreboard(matchId: string, sb: Scoreboard): void {
  try {
    window.localStorage.setItem(`krikbuzz_last_sb_${matchId}`, JSON.stringify(sb));
  } catch {
    // Ignore storage errors
  }
}

function readStoredSeq(matchId: string): number {
  try {
    const raw = window.localStorage.getItem(`krikbuzz_last_seq_${matchId}`);
    if (!raw || !/^\d+$/.test(raw)) return 0;
    return Number(raw);
  } catch {
    return 0;
  }
}

function writeStoredSeq(matchId: string, seq: number): void {
  try {
    window.localStorage.setItem(`krikbuzz_last_seq_${matchId}`, String(seq));
  } catch {
    // Ignore private-mode / quota errors
  }
}

function buildWsUrl(matchId: string, sinceSeq: number): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${sinceSeq}`;
}

/**
 * Only accept a scoreboard snapshot if it is at least as new as what we already display.
 * Prevents stale HTTP / localStorage snapshots from overwriting newer live WS updates.
 */
export function shouldAcceptScoreboard(
  current: Scoreboard | null,
  next: Scoreboard
): boolean {
  if (!current) return true;
  if (next.cycle !== current.cycle) return next.cycle > current.cycle;
  return next.lastSeq >= current.lastSeq;
}

/**
 * Merge incoming balls into the existing map, dedupe by seq, and return ascending by seq.
 */
export function mergeBallsSorted(existing: Ball[], incoming: Ball[]): Ball[] {
  const bySeq = new Map<number, Ball>();
  for (const b of existing) bySeq.set(b.seq, b);
  for (const b of incoming) bySeq.set(b.seq, b);
  return Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
}

export interface UseMatchSocketResult {
  balls: Ball[];
  scoreboard: Scoreboard | null;
  status: ConnectionStatus;
  loading: boolean;
  error: string | null;
  retry: () => void;
  updateBallCommentary: (seq: number, commentary: string, commentarySource?: 'llm' | 'template' | null) => void;
  lastSeq: number;
}

export function useMatchSocket(
  matchId: string,
  onCustomMessage?: (msg: Record<string, unknown>) => void
): UseMatchSocketResult {
  const [balls, setBalls] = useState<Ball[]>([]);
  const [scoreboard, setScoreboard] = useState<Scoreboard | null>(() => readStoredScoreboard(matchId));
  const [status, setStatus] = useState<ConnectionStatus>('reconnecting');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attemptSeed, setAttemptSeed] = useState(0);

  const lastSeqRef = useRef<number>(0);
  const onCustomRef = useRef(onCustomMessage);
  onCustomRef.current = onCustomMessage;

  const updateBallCommentary = useCallback(
    (seq: number, commentary: string, commentarySource?: 'llm' | 'template' | null) => {
      setBalls((prev) =>
        prev.map((b) =>
          b.seq === seq
            ? { ...b, commentary, commentarySource: commentarySource ?? b.commentarySource ?? null }
            : b
        )
      );
    },
    []
  );

  const retry = useCallback(() => {
    setError(null);
    setAttemptSeed((n) => n + 1);
  }, []);

  const applyScoreboard = useCallback(
    (nextSb: Scoreboard) => {
      setScoreboard((prev) => {
        if (!shouldAcceptScoreboard(prev, nextSb)) return prev;
        writeStoredScoreboard(matchId, nextSb);
        return nextSb;
      });
    },
    [matchId]
  );

  // Load initial snapshot (scoreboard + existing balls) cleanly for fast first paint.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    lastSeqRef.current = readStoredSeq(matchId);

    (async () => {
      try {
        const [sbData, ballsData] = await Promise.all([
          apiFetch<{ scoreboard: Scoreboard }>(`/api/matches/${encodeURIComponent(matchId)}/scoreboard`),
          apiFetch<{ balls: Ball[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=0`)
        ]);
        if (cancelled) return;
        applyScoreboard(sbData.scoreboard);
        const sorted = mergeBallsSorted([], ballsData.balls);
        setBalls(sorted);
        const maxSeq = sorted.length > 0 ? sorted[sorted.length - 1].seq : 0;
        lastSeqRef.current = maxSeq;
        writeStoredSeq(matchId, maxSeq);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load match data');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [matchId, attemptSeed, applyScoreboard]);

  // Connect WebSocket with exponential backoff + jitter and since=lastSeq replay.
  useEffect(() => {
    let closedByCleanup = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let backoffAttempt = 0;

    const scheduleReconnect = () => {
      if (closedByCleanup) return;
      setStatus(navigator.onLine ? 'reconnecting' : 'offline');
      const base = Math.min(1000 * Math.pow(2, backoffAttempt), 15_000);
      const jittered = Math.round(base * (0.5 + Math.random() * 0.5));
      backoffAttempt += 1;
      reconnectTimer = window.setTimeout(connect, jittered);
    };

    const connect = () => {
      if (closedByCleanup) return;
      if (!navigator.onLine) {
        setStatus('offline');
        scheduleReconnect();
        return;
      }

      setStatus('reconnecting');
      const since = lastSeqRef.current;
      ws = new WebSocket(buildWsUrl(matchId, since));

      ws.onopen = () => {
        if (closedByCleanup) return;
        backoffAttempt = 0;
        setStatus('live');
        // Re-sync scoreboard on reconnect because WS replay only sends missed ball messages.
        void apiFetch<{ scoreboard: Scoreboard }>(
          `/api/matches/${encodeURIComponent(matchId)}/scoreboard`
        )
          .then((sbData) => {
            if (!closedByCleanup) applyScoreboard(sbData.scoreboard);
          })
          .catch(() => {
            // Non-fatal: live WS scoreboard updates will still arrive on next ball.
          });
      };

      ws.onmessage = (event) => {
        if (closedByCleanup || typeof event.data !== 'string') return;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === 'ball' && typeof msg.seq === 'number') {
          const ball = msg as unknown as Ball;
          if (ball.seq > lastSeqRef.current) {
            lastSeqRef.current = ball.seq;
            writeStoredSeq(matchId, ball.seq);
          }
          setBalls((prev) => mergeBallsSorted(prev, [ball]));
          return;
        }

        if (msg.type === 'scoreboard' && msg.scoreboard) {
          applyScoreboard(msg.scoreboard as Scoreboard);
          return;
        }

        if (msg.type === 'commentary' && typeof msg.seq === 'number' && typeof msg.text === 'string') {
          const source =
            msg.commentarySource === 'llm' || msg.commentarySource === 'template'
              ? msg.commentarySource
              : null;
          updateBallCommentary(msg.seq, msg.text, source);
          return;
        }

        onCustomRef.current?.(msg);
      };

      ws.onerror = () => {
        // Browser fires onclose right after onerror, which triggers reconnect.
      };

      ws.onclose = () => {
        if (!closedByCleanup) {
          scheduleReconnect();
        }
      };
    };

    const handleOffline = () => setStatus('offline');
    const handleOnline = () => {
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      backoffAttempt = 0;
      if (!ws || ws.readyState === WebSocket.CLOSED) connect();
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    connect();

    return () => {
      closedByCleanup = true;
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [matchId, attemptSeed, updateBallCommentary, applyScoreboard]);

  return {
    balls,
    scoreboard,
    status,
    loading,
    error,
    retry,
    updateBallCommentary,
    lastSeq: lastSeqRef.current
  };
}
