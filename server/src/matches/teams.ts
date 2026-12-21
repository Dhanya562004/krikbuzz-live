export interface TeamRoster {
  name: string;
  batters: string[];
  bowlers: string[];
}

// Invented fictional teams and players only (no real players).
export const DEMO_TEAMS: Record<'teamA' | 'teamB', TeamRoster> = {
  teamA: {
    name: 'Deccan Comets',
    batters: [
      'Aarav Nair',
      'Rohan Kulkarni',
      'Vikram Shetty',
      'Kabir Menon',
      'Nikhil Deshmukh',
      'Devansh Rao',
      'Siddharth Iyer',
      'Pranav Joshi',
      'Karan Malhotra',
      'Tushar Pillai',
      'Harshavardhan Reddy'
    ],
    bowlers: [
      'Pranav Joshi',
      'Karan Malhotra',
      'Tushar Pillai',
      'Harshavardhan Reddy',
      'Siddharth Iyer'
    ]
  },
  teamB: {
    name: 'Coastal Mavericks',
    batters: [
      'Ishaan Varma',
      'Arjun Hegde',
      'Tanmay Chatterjee',
      'Samarth Bhatt',
      'Reyansh Kapoor',
      'Manav Sethi',
      'Yashwant Gowda',
      'Chirag Bansal',
      'Varun Krishnan',
      'Omkar Sawant',
      'Nitin Sundaram'
    ],
    bowlers: [
      'Chirag Bansal',
      'Varun Krishnan',
      'Omkar Sawant',
      'Nitin Sundaram',
      'Yashwant Gowda'
    ]
  }
};

export const DISMISSAL_TYPES = ['bowled', 'caught', 'lbw', 'run out', 'stumped'] as const;

export function getRosterForTeam(teamName: string): TeamRoster {
  if (teamName === DEMO_TEAMS.teamB.name) return DEMO_TEAMS.teamB;
  return DEMO_TEAMS.teamA;
}
