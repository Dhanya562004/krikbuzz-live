import { AppConfig } from '../config';

export const COMMENTARY_DAILY_RESERVE = 60;
export const COMMENTARY_MIN_INTERVAL_MS = 15_000;
export const MIN_RATE_LIMIT_PAUSE_MS = 60_000;
export const REMAINING_REQUESTS_TTL_MS = 20 * 60 * 1000;

export type LlmPriority = 'high' | 'commentary';

export interface LlmBudgetState {
  remainingRequests: number | null;
  remainingRequestsAtMs: number;
  remainingTokens: number | null;
  pausedUntilMs: number;
  lastCommentaryCallMs: number;
}

export class LlmBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmBudgetError';
  }
}

export interface LlmMessage {
  role: 'system' | 'user';
  content: string;
}

export interface LlmCallOptions {
  messages: LlmMessage[];
  temperature?: number;
  timeoutMs?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  priority?: LlmPriority;
}

export interface LlmClient {
  isConfigured(): boolean;
  canCall?(priority?: LlmPriority): boolean;
  getBudgetState?(): LlmBudgetState;
  complete(opts: LlmCallOptions): Promise<string>;
}

function parseHeaderInt(headers: Headers | undefined, name: string): number | null {
  const raw = headers?.get(name);
  if (raw === null || raw === undefined || raw.trim() === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.floor(n) : null;
}

export function parseRetryAfterMs(raw: string | null | undefined, now: number = Date.now()): number {
  if (!raw || !raw.trim()) return MIN_RATE_LIMIT_PAUSE_MS;
  const trimmed = raw.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.max(MIN_RATE_LIMIT_PAUSE_MS, Math.ceil(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(MIN_RATE_LIMIT_PAUSE_MS, dateMs - now);
  }
  return MIN_RATE_LIMIT_PAUSE_MS;
}

/**
 * Tiny OpenAI-compatible chat client driven strictly by env vars:
 * LLM_BASE_URL, LLM_API_KEY, LLM_MODEL.
 * Tracks provider rate-limit headers in memory so free-tier quota is reserved
 * for high-priority user requests (Ask, moderation, summary).
 */
export class OpenAiCompatClient implements LlmClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly nowFn: () => number;

  private remainingRequests: number | null = null;
  private remainingRequestsAtMs = 0;
  private remainingTokens: number | null = null;
  private pausedUntilMs = 0;
  private isPaused = false;
  private commentaryReservePaused = false;
  private lastCommentaryCallMs = 0;

  constructor(
    config: Pick<AppConfig, 'llmBaseUrl' | 'llmApiKey' | 'llmModel'>,
    nowFn: () => number = Date.now
  ) {
    this.baseUrl = config.llmBaseUrl
      .replace(/\/+$/, '')
      .replace(/\/chat\/completions$/i, '');
    this.apiKey = config.llmApiKey;
    this.model = config.llmModel;
    this.nowFn = nowFn;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.model);
  }

  private syncPauseState(now: number): void {
    if (this.isPaused && now >= this.pausedUntilMs) {
      this.isPaused = false;
      console.log('llm budget: resumed');
    }
    // Treat cached remainingRequests as unknown once older than 20 minutes so one call can refresh it.
    if (
      this.remainingRequests !== null &&
      this.remainingRequestsAtMs > 0 &&
      now - this.remainingRequestsAtMs >= REMAINING_REQUESTS_TTL_MS
    ) {
      this.remainingRequests = null;
      this.remainingRequestsAtMs = 0;
      if (this.commentaryReservePaused) {
        this.commentaryReservePaused = false;
        console.log('llm budget: commentary resumed');
      }
    }
  }

  private syncCommentaryReserve(remaining: number): void {
    if (remaining <= COMMENTARY_DAILY_RESERVE) {
      if (!this.commentaryReservePaused) {
        this.commentaryReservePaused = true;
        console.warn(
          `llm budget: commentary paused, remaining ${remaining} <= ${COMMENTARY_DAILY_RESERVE}`
        );
      }
    } else if (this.commentaryReservePaused) {
      this.commentaryReservePaused = false;
      console.log('llm budget: commentary resumed');
    }
  }

  private pauseUntil(untilMs: number): void {
    if (!this.isPaused) {
      this.isPaused = true;
      this.pausedUntilMs = untilMs;
      console.warn(`llm budget: paused until ${new Date(untilMs).toISOString()}`);
      return;
    }
    this.pausedUntilMs = Math.max(this.pausedUntilMs, untilMs);
  }

  private recordHeaders(headers: Headers | undefined, now: number): void {
    const reqs = parseHeaderInt(headers, 'x-ratelimit-remaining-requests');
    if (reqs !== null) {
      this.remainingRequests = reqs;
      this.remainingRequestsAtMs = now;
      this.syncCommentaryReserve(reqs);
    }
    const toks = parseHeaderInt(headers, 'x-ratelimit-remaining-tokens');
    if (toks !== null) this.remainingTokens = toks;
  }

  getBudgetState(): LlmBudgetState {
    this.syncPauseState(this.nowFn());
    return {
      remainingRequests: this.remainingRequests,
      remainingRequestsAtMs: this.remainingRequestsAtMs,
      remainingTokens: this.remainingTokens,
      pausedUntilMs: this.pausedUntilMs,
      lastCommentaryCallMs: this.lastCommentaryCallMs
    };
  }

  canCall(priority: LlmPriority = 'high'): boolean {
    if (!this.isConfigured()) return false;
    const now = this.nowFn();
    this.syncPauseState(now);
    if (this.isPaused) return false;

    if (priority === 'commentary') {
      if (this.remainingRequests !== null && this.remainingRequests <= COMMENTARY_DAILY_RESERVE) {
        return false;
      }
      if (
        this.lastCommentaryCallMs > 0 &&
        now - this.lastCommentaryCallMs < COMMENTARY_MIN_INTERVAL_MS
      ) {
        return false;
      }
    }
    return true;
  }

  async complete(opts: LlmCallOptions): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('LLM client is not configured');
    }

    const priority: LlmPriority = opts.priority ?? 'high';
    if (!this.canCall(priority)) {
      throw new LlmBudgetError(`LLM budget skipped (${priority})`);
    }
    if (priority === 'commentary') {
      this.lastCommentaryCallMs = this.nowFn();
    }

    const controller = new AbortController();
    const timeoutMs = opts.timeoutMs ?? 4000;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const body: Record<string, unknown> = {
        model: this.model,
        messages: opts.messages,
        temperature: opts.temperature ?? 0
      };
      if (opts.maxTokens) body.max_tokens = opts.maxTokens;
      if (opts.jsonMode) body.response_format = { type: 'json_object' };
      if (this.model.toLowerCase().startsWith('openai/gpt-oss')) {
        body.reasoning_effort = 'low';
      }

      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });

      this.recordHeaders(res.headers, this.nowFn());

      if (res.status === 429) {
        const now = this.nowFn();
        const pauseMs = parseRetryAfterMs(res.headers.get('retry-after'), now);
        this.pauseUntil(now + pauseMs);
        throw new LlmBudgetError('LLM rate limited (HTTP 429)');
      }

      if (!res.ok) {
        let detail = '';
        try {
          const errText = await res.text();
          detail = errText.replace(/\s+/g, ' ').slice(0, 160);
        } catch {
          // Ignore body read error
        }
        throw new Error(`LLM HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
      }

      const data = (await res.json()) as {
        choices?: Array<{ finish_reason?: string | null; message?: { content?: string | null } }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
          completion_tokens_details?: { reasoning_tokens?: number };
        };
      };
      const choice = data.choices?.[0];
      const finishReason = choice?.finish_reason ?? 'unknown';
      const content = choice?.message?.content;
      const isEmpty = typeof content !== 'string' || !content.trim();

      if (finishReason === 'length' || isEmpty) {
        const promptTok = data.usage?.prompt_tokens ?? 'n/a';
        const compTok = data.usage?.completion_tokens ?? 'n/a';
        const reasonTok = data.usage?.completion_tokens_details?.reasoning_tokens ?? 'n/a';
        const totalTok = data.usage?.total_tokens ?? 'n/a';
        console.warn(
          `[ai] incomplete LLM response: finish_reason=${finishReason}, prompt_tokens=${promptTok}, completion_tokens=${compTok}, reasoning_tokens=${reasonTok}, total_tokens=${totalTok}`
        );
        throw new Error(
          finishReason === 'length'
            ? 'LLM response truncated (finish_reason=length)'
            : 'LLM returned empty content'
        );
      }
      return content.trim();
    } finally {
      clearTimeout(timer);
    }
  }
}

export class CircuitBreaker {
  private failures = 0;
  private openUntilMs = 0;
  private readonly threshold: number;
  private readonly cooldownMs: number;

  constructor(threshold: number = 5, cooldownMs: number = 60_000) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
  }

  isOpen(now: number = Date.now()): boolean {
    return now < this.openUntilMs;
  }

  recordSuccess(): void {
    this.failures = 0;
    this.openUntilMs = 0;
  }

  recordFailure(now: number = Date.now()): void {
    this.failures += 1;
    if (this.failures >= this.threshold) {
      this.openUntilMs = now + this.cooldownMs;
    }
  }
}
