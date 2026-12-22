import React, { useMemo, useState } from 'react';
import { Ball } from '../types';

const INITIAL_CAP = 200;

function ballBadge(ball: Ball): { text: string; ariaLabel: string; className: string } {
  if (ball.wicket) {
    return { text: 'W', ariaLabel: 'Wicket', className: 'chip-wicket' };
  }
  if (ball.extraType === 'wide') {
    return { text: 'WD', ariaLabel: `Wide, ${ball.totalRuns} extra`, className: 'chip-extra' };
  }
  if (ball.extraType === 'noball') {
    return { text: 'NB', ariaLabel: `No ball, ${ball.totalRuns} runs`, className: 'chip-extra' };
  }
  if (ball.extraType === 'bye') {
    return { text: `B${ball.extras}`, ariaLabel: `Bye, ${ball.extras} run`, className: 'chip-extra' };
  }
  if (ball.extraType === 'legbye') {
    return { text: `LB${ball.extras}`, ariaLabel: `Leg bye, ${ball.extras} run`, className: 'chip-extra' };
  }
  if (ball.runsBat === 6) {
    return { text: '6', ariaLabel: 'Six runs', className: 'chip-six' };
  }
  if (ball.runsBat === 4) {
    return { text: '4', ariaLabel: 'Four runs', className: 'chip-four' };
  }
  if (ball.runsBat === 0) {
    return { text: '•', ariaLabel: 'Dot ball', className: 'chip-dot' };
  }
  return {
    text: String(ball.runsBat),
    ariaLabel: `${ball.runsBat} run${ball.runsBat === 1 ? '' : 's'}`,
    className: 'chip-run'
  };
}

function ballSummaryText(ball: Ball): string {
  if (ball.wicket) {
    return `OUT (${ball.dismissal || 'wicket'})! ${ball.batter} dismissed by ${ball.bowler}.`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler} (+${ball.extras}).`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball from ${ball.bowler} (${ball.totalRuns} total).`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    return `${ball.extraType === 'bye' ? 'Bye' : 'Leg bye'} (+${ball.extras}).`;
  }
  return `${ball.batter} scores ${ball.runsBat} off ${ball.bowler}.`;
}

const BallRow = React.memo(function BallRow({ ball }: { ball: Ball }) {
  const badge = ballBadge(ball);
  const displayOver = `${ball.over}.${ball.ballInOver}`;

  return (
    <li className="ball-row">
      <div className="ball-meta">
        <span className="over-tag">{displayOver}</span>
        <span className={`ball-chip ${badge.className}`} aria-label={badge.ariaLabel}>
          {badge.text}
        </span>
      </div>
      <div className="ball-body">
        <div className="ball-text">
          {ballSummaryText(ball)}
          <span className="muted small"> · #{ball.seq}</span>
        </div>
        {ball.commentary && (
          <div className="ball-commentary">
            {ball.commentary}{' '}
            {ball.commentarySource && (
              <span
                className={`commentary-badge ${ball.commentarySource === 'llm' ? 'commentary-badge-llm' : 'commentary-badge-template'}`}
                aria-label={ball.commentarySource === 'llm' ? 'AI-generated commentary' : 'Template commentary'}
              >
                {ball.commentarySource === 'llm' ? 'AI' : 'Template'}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
});

export function BallFeed({ balls }: { balls: Ball[] }) {
  const [showAll, setShowAll] = useState(false);

  const visibleBalls = useMemo(() => {
    const newestFirst = [...balls].reverse();
    return showAll ? newestFirst : newestFirst.slice(0, INITIAL_CAP);
  }, [balls, showAll]);

  const hiddenCount = Math.max(0, balls.length - visibleBalls.length);

  return (
    <section className="card" aria-labelledby="feed-heading">
      <div className="section-header">
        <h3 id="feed-heading">Ball-by-ball</h3>
        <span className="muted small">{balls.length} deliveries</span>
      </div>

      {balls.length === 0 ? (
        <p className="muted">Waiting for the first delivery…</p>
      ) : (
        <ul className="ball-list">
          {visibleBalls.map((ball) => (
            <BallRow key={ball.seq} ball={ball} />
          ))}
        </ul>
      )}

      {hiddenCount > 0 && (
        <button
          type="button"
          className="btn-secondary full-width"
          onClick={() => setShowAll(true)}
        >
          Load earlier ({hiddenCount} more)
        </button>
      )}
    </section>
  );
}
