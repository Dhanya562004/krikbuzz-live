export type UserRole = 'fan' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface MatchSummary {
  id: string;
  name: string;
  status: 'upcoming' | 'live' | 'innings_break' | 'completed';
  teams: [string, string];
  teamA: string;
  teamB: string;
  oversLimit: number;
  currentCycle: number;
}

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

export interface Ball {
  matchId: string;
  seq: number;
  cycle: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  legal: boolean;
  batter: string;
  bowler: string;
  runsBat: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  wicket: boolean;
  dismissal: string | null;
  commentary: string | null;
  commentarySource?: 'llm' | 'template' | null;
  createdAt: string;
}

export interface Scoreboard {
  cycle: number;
  status: MatchSummary['status'];
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  target: number | null;
  runsNeeded: number | null;
  currentBatter: string | null;
  currentBowler: string | null;
  nextOver: { innings: 1 | 2; over: number } | null;
  resultText: string | null;
  lastSeq: number;
}

export type ConnectionStatus = 'live' | 'reconnecting' | 'offline';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export interface Prediction {
  id: string;
  matchId: string;
  userId: string;
  cycle: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  points: number | null;
  scored: boolean;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  predictions: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}
