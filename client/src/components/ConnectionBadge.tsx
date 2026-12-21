import { ConnectionStatus } from '../types';

export function ConnectionBadge({ status }: { status: ConnectionStatus }) {
  const label =
    status === 'live' ? 'Live' : status === 'reconnecting' ? 'Reconnecting…' : 'Offline';
  const symbol = status === 'live' ? '●' : status === 'reconnecting' ? '↻' : '✕';

  return (
    <span className={`pill pill-${status}`} role="status" aria-live="polite">
      <span aria-hidden="true">{symbol}</span> {label}
    </span>
  );
}

export function ReconnectBanner({ status }: { status: ConnectionStatus }) {
  if (status === 'live') return null;
  const text =
    status === 'offline'
      ? 'You are offline. Waiting for connection to resume missed balls…'
      : 'Reconnecting… Catching up on any missed deliveries.';
  return (
    <div className={`banner banner-${status}`} role="status" aria-live="polite">
      {text}
    </div>
  );
}
