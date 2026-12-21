import { MatchSummary, Scoreboard } from '../types';

interface Props {
  match: MatchSummary;
  scoreboard: Scoreboard;
}

export function ScoreboardCard({ match, scoreboard }: Props) {
  const battingTeam = scoreboard.innings === 1 ? match.teamA : match.teamB;
  const bowlingTeam = scoreboard.innings === 1 ? match.teamB : match.teamA;

  return (
    <section className="card scoreboard" aria-label="Live scoreboard" aria-live="polite">
      <div className="scoreboard-top">
        <div>
          <div className="muted small">
            Innings {scoreboard.innings} · Cycle {scoreboard.cycle} · {scoreboard.status.replace('_', ' ')}
          </div>
          <h2 className="team-batting">{battingTeam}</h2>
          <div className="muted small">vs {bowlingTeam}</div>
        </div>
        <div className="score-main">
          <div className="score-digits">
            {scoreboard.runs}/{scoreboard.wickets}
          </div>
          <div className="muted small">
            {scoreboard.overs} ov · RR {scoreboard.runRate.toFixed(2)}
          </div>
        </div>
      </div>

      {scoreboard.target !== null && scoreboard.innings === 2 && !scoreboard.resultText && (
        <div className="target-line">
          Target <strong>{scoreboard.target}</strong> · Need{' '}
          <strong>{scoreboard.runsNeeded ?? 0}</strong> more
        </div>
      )}

      {scoreboard.resultText && (
        <div className="result-line">{scoreboard.resultText}</div>
      )}

      <div className="crease-grid">
        <div>
          <span className="muted small">Batter</span>
          <div>{scoreboard.currentBatter ?? '—'}</div>
        </div>
        <div>
          <span className="muted small">Bowler</span>
          <div>{scoreboard.currentBowler ?? '—'}</div>
        </div>
        <div>
          <span className="muted small">Extras</span>
          <div>{scoreboard.extras}</div>
        </div>
      </div>
    </section>
  );
}
