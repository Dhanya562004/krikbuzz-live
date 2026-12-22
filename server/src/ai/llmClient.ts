import { AppConfig } from '../config';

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
}

export interface LlmClient {
  isConfigured(): boolean;
  complete(opts: LlmCallOptions): Promise<string>;
}

/**
 * Tiny OpenAI-compatible chat client driven strictly by env vars:
 * LLM_BASE_URL, LLM_API_KEY, LLM_MODEL.
 * Works with Gemini, Groq, and OpenRouter without code changes.
 */
export class OpenAiCompatClient implements LlmClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: Pick<AppConfig, 'llmBaseUrl' | 'llmApiKey' | 'llmModel'>) {
    this.baseUrl = config.llmBaseUrl
      .replace(/\/+$/, '')
      .replace(/\/chat\/completions$/i, '');
    this.apiKey = config.llmApiKey;
    this.model = config.llmModel;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey && this.model);
  }

  async complete(opts: LlmCallOptions): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('LLM client is not configured');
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
