export type UserRole = 'fan' | 'admin';

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export type MatchStatus = 'upcoming' | 'live' | 'innings_break' | 'completed';

export interface MatchSummary {
  id: string;
  name: string;
  status: MatchStatus;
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

export type PredictionBucket = '0-5' | '6-10' | '11+';
