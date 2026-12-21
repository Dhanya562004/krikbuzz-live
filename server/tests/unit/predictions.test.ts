import { describe, expect, it } from 'vitest';
import {
  pointsForPrediction,
  rankLeaderboard,
  runsToBucket
} from '../../src/predictions/scoring';

describe('runsToBucket boundaries', () => {
  it('maps 0..5 to 0-5, 6..10 to 6-10, and 11+ to 11+', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(24)).toBe('11+');
  });
});

describe('pointsForPrediction', () => {
  it('awards 10 for exact, 3 for adjacent, and 0 for opposite buckets', () => {
    expect(pointsForPrediction('0-5', '0-5')).toBe(10);
    expect(pointsForPrediction('6-10', '6-10')).toBe(10);
    expect(pointsForPrediction('11+', '11+')).toBe(10);

    expect(pointsForPrediction('0-5', '6-10')).toBe(3);
    expect(pointsForPrediction('6-10', '0-5')).toBe(3);
    expect(pointsForPrediction('6-10', '11+')).toBe(3);
    expect(pointsForPrediction('11+', '6-10')).toBe(3);

    expect(pointsForPrediction('0-5', '11+')).toBe(0);
    expect(pointsForPrediction('11+', '0-5')).toBe(0);
  });
});

describe('rankLeaderboard', () => {
  it('applies standard competition ranking (1, 1, 3) with deterministic tie order', () => {
    const ranked = rankLeaderboard([
      { userId: 'u3', name: 'Zara', points: 3, predictions: 1 },
      { userId: 'u1', name: 'Bala', points: 10, predictions: 1 },
      { userId: 'u2', name: 'Asha', points: 10, predictions: 1 },
      { userId: 'u4', name: 'Devon', points: 0, predictions: 1 }
    ]);

    expect(ranked.map((r) => ({ rank: r.rank, name: r.name, points: r.points }))).toEqual([
      { rank: 1, name: 'Asha', points: 10 },
      { rank: 1, name: 'Bala', points: 10 },
      { rank: 3, name: 'Zara', points: 3 },
      { rank: 4, name: 'Devon', points: 0 }
    ]);
  });
});
