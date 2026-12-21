import { useEffect, useRef, useState } from 'react';
import { Ball } from '../types';

const PREF_KEY = 'krikbuzz_wicket_alerts';

function readPref(): boolean {
  try {
    return window.localStorage.getItem(PREF_KEY) === '1';
  } catch {
    return false;
  }
}

export function WicketNotifyToggle({ latestBall }: { latestBall: Ball | null }) {
  const supported = typeof window !== 'undefined' && 'Notification' in window;
  const [enabled, setEnabled] = useState<boolean>(() =>
    supported && Notification.permission === 'granted' && readPref()
  );
  const [notice, setNotice] = useState<string | null>(null);
  const lastSeenSeqRef = useRef<number>(latestBall?.seq ?? 0);

  // Skip initial historical replay; notify only on NEW live wicket deliveries.
  useEffect(() => {
    if (!latestBall) return;
    if (lastSeenSeqRef.current === 0) {
      lastSeenSeqRef.current = latestBall.seq;
      return;
    }
    if (latestBall.seq <= lastSeenSeqRef.current) return;
    lastSeenSeqRef.current = latestBall.seq;

    if (enabled && supported && latestBall.wicket && Notification.permission === 'granted') {
      try {
        new Notification('WICKET! — Krikbuzz Live', {
          body: `${latestBall.batter} (${latestBall.dismissal || 'out'}) off ${latestBall.bowler}`,
          icon: '/icon.svg'
        });
      } catch {
        // Ignore browsers blocking notifications in background tabs
      }
    }
  }, [latestBall, enabled, supported]);

  if (!supported) return null;

  const toggle = async () => {
    setNotice(null);
    if (enabled) {
      setEnabled(false);
      try {
        window.localStorage.setItem(PREF_KEY, '0');
      } catch {
        // Ignore
      }
      return;
    }

    try {
      const perm =
        Notification.permission === 'granted'
          ? 'granted'
          : await Notification.requestPermission();
      if (perm !== 'granted') {
        setNotice('Notifications blocked in browser settings.');
        return;
      }
      setEnabled(true);
      window.localStorage.setItem(PREF_KEY, '1');
    } catch {
      setNotice('Could not enable notifications.');
    }
  };

  return (
    <div className="notify-wrap">
      <button
        type="button"
        className={enabled ? 'btn-primary btn-chip' : 'btn-chip'}
        aria-pressed={enabled}
        onClick={() => void toggle()}
      >
        {enabled ? '🔔 Wicket alerts on' : '🔕 Wicket alerts off'}
      </button>
      {notice && (
        <span className="muted small" role="status">
          {notice}
        </span>
      )}
    </div>
  );
}
