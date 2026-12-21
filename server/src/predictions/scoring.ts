import { PredictionBucket } from '../types';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export function runsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function pointsForPrediction(
  predicted: PredictionBucket,
  actual: PredictionBucket
): 10 | 3 | 0 {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actual);
  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) return 10;
  if (distance === 1) return 3;
  return 0;
}

export interface RawLeaderboardRow {
  userId: string;
  name: string;
  points: number;
  predictions: number;
}

export interface LeaderboardEntry extends RawLeaderboardRow {
  rank: number;
}

/**
 * Standard competition ranking (1, 1, 3). Assumes deterministic sorting:
 * points DESC, predictions DESC, name ASC.
 */
export function rankLeaderboard(rows: RawLeaderboardRow[]): LeaderboardEntry[] {
  const sorted = [...rows].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.predictions !== a.predictions) return b.predictions - a.predictions;
    return a.name.localeCompare(b.name);
  });

  let lastPoints: number | null = null;
  let lastRank = 0;

  return sorted.map((row, idx) => {
    const rank = lastPoints === row.points ? lastRank : idx + 1;
    lastPoints = row.points;
    lastRank = rank;
    return { rank, ...row };
  });
}
