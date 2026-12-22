import { Pool } from 'pg';
import { Scoreboard } from '../matches/scoreboard';
import { MatchSimulator } from '../matches/simulator';
import { Broadcaster } from '../realtime/broadcaster';
import { Ball } from '../types';
import { CircuitBreaker, LlmBudgetError, LlmClient } from './llmClient';
import { checkCommentaryOutput, CommentaryBallContext } from './commentaryCheck';

export { checkCommentaryOutput };
export type { CommentaryBallContext, CommentaryCheckResult } from './commentaryCheck';

/**
 * Only notable deliveries qualify for an LLM commentary call to conserve free-tier quota.
 */
export function isNotableBall(
  ball: Pick<Ball, 'wicket' | 'runsBat' | 'legal' | 'ballInOver'>
): boolean {
  return (
    ball.wicket ||
    ball.runsBat === 6 ||
    ball.runsBat === 4 ||
    (ball.legal && ball.ballInOver === 6)
  );
}

export interface CommentaryJob {
  ball: Ball;
  runs: number;
  wickets: number;
  overs: string;
}

/**
 * Deterministic fallback commentary using only facts from the ball & current score.
 * Always single-line and <= 20 words.
 */
export function buildTemplateCommentary(job: CommentaryJob): string {
  const { ball, runs, wickets } = job;

  if (ball.wicket) {
    return `WICKET! ${ball.batter} (${ball.dismissal || 'out'}) dismissed by ${ball.bowler}. Score ${runs}/${wickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `Wide ball from ${ball.bowler}, ${ball.extras} extra added. Score ${runs}/${wickets}.`;
  }
  if (ball.extraType === 'noball') {
    return `No-ball from ${ball.bowler}! ${ball.totalRuns} runs added. Score ${runs}/${wickets}.`;
  }
  if (ball.extraType === 'bye' || ball.extraType === 'legbye') {
    const label = ball.extraType === 'bye' ? 'Bye' : 'Leg bye';
    return `${label} off ${ball.bowler}, ${ball.extras} run added. Score ${runs}/${wickets}.`;
  }
  if (ball.runsBat === 6) {
    return `SIX! ${ball.batter} launches ${ball.bowler} over the rope for 6.`;
  }
  if (ball.runsBat === 4) {
    return `FOUR! ${ball.batter} drives ${ball.bowler} to the boundary for 4.`;
  }
  if (ball.runsBat === 0) {
    return `Dot ball — ${ball.bowler} keeps ${ball.batter} quiet. Score ${runs}/${wickets}.`;
  }
  return `${ball.batter} takes ${ball.runsBat} off ${ball.bowler}. Score ${runs}/${wickets}.`;
}

export function validateCommentaryOutput(
  text: string,
  inputData: unknown,
  ball?: CommentaryBallContext
): boolean {
  return checkCommentaryOutput(text, inputData, ball).ok;
}

export async function generateBallCommentary(
  job: CommentaryJob,
  llm: LlmClient | null,
  breaker: CircuitBreaker,
  timeoutMs: number = 4000
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const template = buildTemplateCommentary(job);

  if (!llm || !llm.isConfigured() || breaker.isOpen()) {
    return { text: template, source: 'template' };
  }

  if (!isNotableBall(job.ball)) {
    return { text: template, source: 'template' };
  }

  if (llm.canCall && !llm.canCall('commentary')) {
    return { text: template, source: 'template' };
  }

  const facts = {
    batter: job.ball.batter,
    bowler: job.ball.bowler,
    runsBat: job.ball.runsBat,
    extras: job.ball.extras,
    extraType: job.ball.extraType,
    totalRuns: job.ball.totalRuns,
    wicket: job.ball.wicket,
    dismissal: job.ball.dismissal,
    innings: job.ball.innings,
    overDisplay: `${job.ball.over}.${job.ball.ballInOver}`,
    score: `${job.runs}/${job.wickets}`,
    overs: job.overs
  };

  try {
    const raw = await llm.complete({
      temperature: 0.2,
      timeoutMs,
      maxTokens: 400,
      priority: 'commentary',
      messages: [
        {
          role: 'system',
          content:
            'Write ONE line (max 20 words) of cricket commentary using ONLY the facts provided. Do not mention any player, number or event that is not in the data. Never mention a wicket unless wicket is true; only name the provided batter and bowler.'
        },
        {
          role: 'user',
          content: JSON.stringify(facts)
        }
      ]
    });

    const cleaned = raw.trim().replace(/^["']|["']$/g, '');
    const check = checkCommentaryOutput(cleaned, facts, job.ball);
    if (!check.ok) {
      console.warn(`[commentary] rejected: ${check.reason}`);
      return { text: template, source: 'template' };
    }

    breaker.recordSuccess();
    return { text: cleaned, source: 'llm' };
  } catch (err) {
    if (err instanceof LlmBudgetError) {
      return { text: template, source: 'template' };
    }
    breaker.recordFailure();
    console.warn(
      '[commentary] LLM failed, using template:',
      err instanceof Error ? err.message : err
    );
    return { text: template, source: 'template' };
  }
}

export interface CommentaryQueueOptions {
  concurrency?: number;
  maxQueueSize?: number;
  timeoutMs?: number;
  breaker?: CircuitBreaker;
}

/**
 * Bounded async queue for commentary generation.
 * Never blocks the live ball feed; drops the oldest job if backed up.
 */
export class CommentaryQueue {
  private readonly pool: Pool;
  private readonly broadcaster: Broadcaster;
  private readonly llm: LlmClient | null;
  private readonly concurrency: number;
  private readonly maxQueueSize: number;
  private readonly timeoutMs: number;
  private readonly breaker: CircuitBreaker;
  private readonly queue: CommentaryJob[] = [];
  private active = 0;

  constructor(
    pool: Pool,
    broadcaster: Broadcaster,
    llm: LlmClient | null,
    opts: CommentaryQueueOptions = {}
  ) {
    this.pool = pool;
    this.broadcaster = broadcaster;
    this.llm = llm;
    this.concurrency = Math.max(1, Math.min(2, opts.concurrency ?? 2));
    this.maxQueueSize = Math.max(1, opts.maxQueueSize ?? 10);
    this.timeoutMs = opts.timeoutMs ?? 4000;
    this.breaker = opts.breaker ?? new CircuitBreaker(5, 60_000);
  }

  enqueue(ball: Ball, scoreboard: Scoreboard): void {
    if (this.queue.length >= this.maxQueueSize) {
      this.queue.shift(); // Skip the oldest job when backed up.
    }
    // Always read the score for the ball's own innings (prevents 0/0 on last ball of innings 1).
    const innScore =
      ball.innings === 2 && scoreboard.innings2 ? scoreboard.innings2 : scoreboard.innings1;
    this.queue.push({
      ball,
      runs: innScore.runs,
      wickets: innScore.wickets,
      overs: innScore.overs
    });
    this.pump();
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  private pump(): void {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.active += 1;
      void this.process(job).finally(() => {
        this.active -= 1;
        this.pump();
      });
    }
  }

  private async process(job: CommentaryJob): Promise<void> {
    try {
      const { text, source } = await generateBallCommentary(
        job,
        this.llm,
        this.breaker,
        this.timeoutMs
      );
      await this.pool.query(
        'UPDATE balls SET commentary = $3, commentary_source = $4 WHERE match_id = $1 AND seq = $2',
        [job.ball.matchId, job.ball.seq, text, source]
      );
      this.broadcaster.publish(
        job.ball.matchId,
        JSON.stringify({
          type: 'commentary',
          matchId: job.ball.matchId,
          seq: job.ball.seq,
          text,
          commentarySource: source
        })
      );
    } catch (err) {
      console.error(
        '[commentary] persist/broadcast error:',
        err instanceof Error ? err.message : err
      );
    }
  }
}

export function wireCommentaryQueue(
  simulator: MatchSimulator,
  queue: CommentaryQueue
): () => void {
  return simulator.onBall((ball, scoreboard) => {
    queue.enqueue(ball, scoreboard);
  });
}
