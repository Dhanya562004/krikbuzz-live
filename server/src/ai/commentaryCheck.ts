import { DEMO_TEAMS, DISMISSAL_TYPES } from '../matches/teams';
import { Ball } from '../types';
import { allNumbersGrounded, collectAllowedNumbers, isSingleLineMaxWords } from './verify';

export type CommentaryCheckResult = { ok: true } | { ok: false; reason: string };

export type CommentaryBallContext = Pick<
  Ball,
  'batter' | 'bowler' | 'runsBat' | 'extras' | 'extraType' | 'totalRuns' | 'wicket' | 'dismissal'
>;

const WICKET_RE =
  /\b(out|wicket|bowled|caught|lbw|stumped|run[\s-]?out|duck|dismissed|dismissal|departs|walks\s+back)\b/i;

const DISMISSAL_PATTERNS: Record<(typeof DISMISSAL_TYPES)[number], RegExp> = {
  bowled: /\bbowled\b/i,
  caught: /\bcaught\b/i,
  lbw: /\blbw\b/i,
  'run out': /\brun[\s-]?out\b/i,
  stumped: /\bstumped\b/i
};

const FOUR_RE = /\b(four|boundary)\b/i;
const SIX_RE = /\b(six|over\s+the\s+rope|maximum)\b/i;
const DOT_RE = /\b(dot|no\s+run|defended)\b/i;

const WIDE_RE = /\bwide\b/i;
const NOBALL_RE = /\bno[\s-]?ball\b/i;
const LEGBYE_RE = /\bleg[\s-]?bye\b/i;
const BYE_RE = /(?<!leg[\s-])\bbye\b/i;

const ALL_ROSTER_PLAYERS = [
  ...DEMO_TEAMS.teamA.batters,
  ...DEMO_TEAMS.teamB.batters
];

const SAFE_CAPITALIZED_BIGRAMS = new Set([
  DEMO_TEAMS.teamA.name.toLowerCase(),
  DEMO_TEAMS.teamB.name.toLowerCase(),
  'dot ball',
  'no ball',
  'leg bye',
  'wide ball',
  'run out',
  'no run',
  'full toss',
  'good length',
  'short ball',
  'slow ball',
  'slower ball',
  'power play',
  'free hit',
  'extra cover',
  'mid off',
  'mid on',
  'fine leg',
  'third man',
  'long on',
  'long off',
  'deep square',
  'square leg',
  'point boundary',
  'cover drive',
  'pull shot',
  'cut shot',
  'straight drive',
  'on drive',
  'off drive',
  'clean bowled',
  'hard length',
  'off cutter',
  'leg cutter',
  'back foot',
  'front foot',
  'great shot',
  'solid defense',
  'nice shot'
]);

const SAFE_SINGLE_WORDS_AFTER_PREP = new Set([
  'the',
  'deccan',
  'coastal',
  'comets',
  'mavericks',
  'covers',
  'cover',
  'mid',
  'deep',
  'fine',
  'long',
  'third',
  'short',
  'point',
  'square',
  'extra',
  'full',
  'good',
  'back',
  'front',
  'leg',
  'off',
  'on',
  'slip',
  'midwicket',
  'stands',
  'keeper',
  'slips',
  'gully',
  'wicket',
  'wickets',
  'over',
  'overs',
  'boundary',
  'rope'
]);

const RUN_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/\bsingle\b/i, '1'],
  [/\bcouple\b/i, '2'],
  [/\bdouble\b/i, '2'],
  [/\btriple\b/i, '3']
];

const NUMBER_WORDS: ReadonlyArray<[RegExp, string]> = [
  [/\bzero\b/i, '0'],
  [/\bone\b/i, '1'],
  [/\btwo\b/i, '2'],
  [/\bthree\b/i, '3'],
  [/\bfour\b/i, '4'],
  [/\bfive\b/i, '5'],
  [/\bsix\b/i, '6'],
  [/\bseven\b/i, '7'],
  [/\beight\b/i, '8'],
  [/\bnine\b/i, '9'],
  [/\bten\b/i, '10'],
  [/\beleven\b/i, '11'],
  [/\btwelve\b/i, '12'],
  [/\btwenty\b/i, '20'],
  [/\bthirty\b/i, '30'],
  [/\bforty\b/i, '40'],
  [/\bfifty\b/i, '50'],
  [/\bhundred\b/i, '100']
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getAllowedNameParts(batter: string, bowler: string): Set<string> {
  const parts = new Set<string>();
  for (const fullName of [batter, bowler]) {
    for (const part of fullName.toLowerCase().split(/\s+/)) {
      if (part) parts.add(part);
    }
  }
  return parts;
}

function checkPlayers(text: string, batter: string, bowler: string): string | null {
  const allowedFull = new Set([batter.toLowerCase(), bowler.toLowerCase()]);
  const allowedParts = getAllowedNameParts(batter, bowler);

  for (const player of ALL_ROSTER_PLAYERS) {
    const lower = player.toLowerCase();
    if (allowedFull.has(lower)) continue;
    if (new RegExp(`\\b${escapeRegExp(player)}\\b`, 'i').test(text)) {
      return 'player not on this ball';
    }
    for (const part of lower.split(/\s+/)) {
      if (part.length < 3 || allowedParts.has(part)) continue;
      if (new RegExp(`\\b${escapeRegExp(part)}\\b`, 'i').test(text)) {
        return 'player not on this ball';
      }
    }
  }

  // Reject any capitalized 2-word phrase that isn't batter, bowler, or a known cricket term.
  const bigrams = text.match(/\b[A-Z][a-z]+\s+[A-Z][a-z]+\b/g) ?? [];
  for (const bigram of bigrams) {
    const lower = bigram.replace(/\s+/g, ' ').toLowerCase();
    if (allowedFull.has(lower) || SAFE_CAPITALIZED_BIGRAMS.has(lower)) continue;
    return 'unknown player name';
  }

  // Reject unknown single-word capitalized names used after attribution prepositions or possessives.
  const afterPrepRe = /\b(?:bowled|caught|dismissed|off|by|from|to)\s+([A-Z][a-z]{2,})\b/g;
  let match: RegExpExecArray | null;
  while ((match = afterPrepRe.exec(text)) !== null) {
    const word = match[1].toLowerCase();
    if (!allowedParts.has(word) && !SAFE_SINGLE_WORDS_AFTER_PREP.has(word)) {
      return 'unknown player name';
    }
  }

  const possessiveRe = /\b([A-Z][a-z]{2,})'s\b/g;
  while ((match = possessiveRe.exec(text)) !== null) {
    const word = match[1].toLowerCase();
    if (!allowedParts.has(word) && !SAFE_SINGLE_WORDS_AFTER_PREP.has(word)) {
      return 'unknown player name';
    }
  }

  return null;
}

function checkNumberWords(
  text: string,
  inputData: unknown,
  ball?: CommentaryBallContext
): string | null {
  const allowedAll = collectAllowedNumbers(inputData);
  const ballRunValues = ball
    ? new Set([String(ball.totalRuns), String(ball.runsBat), String(ball.extras)])
    : null;

  for (const [re, value] of RUN_WORDS) {
    if (!re.test(text)) continue;
    if (ballRunValues) {
      if (!ballRunValues.has(value)) return `number word "${value}" does not match ball runs`;
    } else if (!allowedAll.has(value)) {
      return `ungrounded number word "${value}"`;
    }
  }

  for (const [re, value] of NUMBER_WORDS) {
    if (!re.test(text)) continue;
    if (ballRunValues) {
      // If phrased as runs added on this ball (e.g. "one run", "two runs"), match ball runs only.
      const word = re.source.replace(/\\b/g, '');
      const runPhrase = new RegExp(`\\b${word}\\s+runs?\\b`, 'i');
      if (runPhrase.test(text) && !ballRunValues.has(value)) {
        return `number word "${word}" does not match ball runs`;
      }
    }
    if (!allowedAll.has(value)) {
      return `ungrounded number word "${value}"`;
    }
  }

  return null;
}

export function checkCommentaryOutput(
  text: string,
  inputData: unknown,
  ball?: CommentaryBallContext
): CommentaryCheckResult {
  const cleaned = text.trim().replace(/^["']|["']$/g, '');
  if (!isSingleLineMaxWords(cleaned, 20)) {
    return { ok: false, reason: 'must be a single line of at most 20 words' };
  }

  if (!allNumbersGrounded(cleaned, inputData)) {
    return { ok: false, reason: 'ungrounded digit in commentary' };
  }

  if (ball) {
    if (!ball.wicket && WICKET_RE.test(cleaned)) {
      return { ok: false, reason: 'wicket word with wicket=false' };
    }
    if (ball.wicket && ball.dismissal) {
      const actual = ball.dismissal.toLowerCase();
      for (const [type, re] of Object.entries(DISMISSAL_PATTERNS)) {
        if (re.test(cleaned) && type !== actual) {
          return { ok: false, reason: `dismissal mismatch (${type} vs ${actual})` };
        }
      }
    }

    if (FOUR_RE.test(cleaned) && ball.runsBat !== 4) {
      return { ok: false, reason: 'boundary word with runsBat!=4' };
    }
    if (SIX_RE.test(cleaned) && ball.runsBat !== 6) {
      return { ok: false, reason: 'six word with runsBat!=6' };
    }
    if (DOT_RE.test(cleaned) && ball.totalRuns > 0) {
      return { ok: false, reason: 'dot word with totalRuns>0' };
    }

    if (WIDE_RE.test(cleaned) && ball.extraType !== 'wide') {
      return { ok: false, reason: 'wide word without wide extra' };
    }
    if (NOBALL_RE.test(cleaned) && ball.extraType !== 'noball') {
      return { ok: false, reason: 'no-ball word without noball extra' };
    }
    if (LEGBYE_RE.test(cleaned) && ball.extraType !== 'legbye') {
      return { ok: false, reason: 'leg bye word without legbye extra' };
    }
    if (BYE_RE.test(cleaned) && ball.extraType !== 'bye') {
      return { ok: false, reason: 'bye word without bye extra' };
    }

    const playerError = checkPlayers(cleaned, ball.batter, ball.bowler);
    if (playerError) return { ok: false, reason: playerError };
  }

  const numberWordError = checkNumberWords(cleaned, inputData, ball);
  if (numberWordError) return { ok: false, reason: numberWordError };

  return { ok: true };
}
