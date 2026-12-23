import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMMENTARY_DAILY_RESERVE,
  COMMENTARY_MIN_INTERVAL_MS,
  MIN_RATE_LIMIT_PAUSE_MS,
  OpenAiCompatClient,
  parseRetryAfterMs,
  REMAINING_REQUESTS_TTL_MS
} from '../../src/ai/llmClient';
import {
  generateBallCommentary,
  isNotableBall
} from '../../src/ai/commentary';
import { CircuitBreaker } from '../../src/ai/llmClient';
import { classifyIntent } from '../../src/ai/ask';
import { moderateChatMessage } from '../../src/chat/moderation';
import { Ball } from '../../src/types';

describe('OpenAiCompatClient reasoning model handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends reasoning_effort="low" for openai/gpt-oss models and returns content on stop', async () => {
    let sentBody: Record<string, unknown> = {};
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body));
      // Real response shape from Groq probe: openai/gpt-oss-20b (max_tokens=600, reasoning_effort=low)
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: '"Nothing to show here – a clean dot ball, no runs, no wickets."',
                reasoning: 'Short line.'
              }
            }
          ],
          usage: {
            prompt_tokens: 83,
            completion_tokens: 32,
            total_tokens: 115,
            completion_tokens_details: { reasoning_tokens: 6 }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = new OpenAiCompatClient({
      llmBaseUrl: 'https://api.groq.com/openai/v1',
      llmApiKey: 'test-placeholder-key',
      llmModel: 'openai/gpt-oss-20b'
    });

    const out = await client.complete({
      messages: [{ role: 'user', content: 'Write one short line of cricket commentary for a dot ball.' }],
      maxTokens: 400,
      temperature: 0.3
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(sentBody.reasoning_effort).toBe('low');
    expect(sentBody.max_tokens).toBe(400);
    expect(out).toBe('"Nothing to show here – a clean dot ball, no runs, no wickets."');
  });

  it('treats finish_reason="length" with empty content as a failure and logs safe token usage', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      // Real response shape from Groq probe: openai/gpt-oss-20b (max_tokens=60)
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'length',
              message: {
                role: 'assistant',
                content: '',
                reasoning: 'Thinking about dot ball commentary...'
              }
            }
          ],
          usage: {
            prompt_tokens: 83,
            completion_tokens: 60,
            total_tokens: 143,
            completion_tokens_details: { reasoning_tokens: 58 }
          }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const client = new OpenAiCompatClient({
      llmBaseUrl: 'https://api.groq.com/openai/v1',
      llmApiKey: 'test-placeholder-key',
      llmModel: 'openai/gpt-oss-20b'
    });

    await expect(
      client.complete({
        messages: [{ role: 'user', content: 'dot ball' }],
        maxTokens: 60
      })
    ).rejects.toThrow(/finish_reason=length/);

    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = String(warnSpy.mock.calls[0][0]);
    expect(logged).toContain('finish_reason=length');
    expect(logged).toContain('reasoning_tokens=58');
    expect(logged).not.toContain('test-placeholder-key');
    expect(logged).not.toContain('Thinking about dot ball');
  });

  it('does not send reasoning_effort for non-gpt-oss models', async () => {
    let sentBody: Record<string, unknown> = {};
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      sentBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'Clean dot ball!' }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = new OpenAiCompatClient({
      llmBaseUrl: 'https://api.groq.com/openai/v1',
      llmApiKey: 'test-placeholder-key',
      llmModel: 'qwen/qwen3.8-27b'
    });

    const out = await client.complete({
      messages: [{ role: 'user', content: 'dot ball' }],
      maxTokens: 400
    });
    expect(sentBody.reasoning_effort).toBeUndefined();
    expect(out).toBe('Clean dot ball!');
  });
});

const baseBall: Ball = {
  matchId: 'demo',
  seq: 1,
  cycle: 1,
  innings: 1,
  over: 0,
  ballInOver: 1,
  legal: true,
  batter: 'Aarav Nair',
  bowler: 'Chirag Bansal',
  runsBat: 0,
  extras: 0,
  extraType: null,
  totalRuns: 0,
  wicket: false,
  dismissal: null,
  commentary: null,
  commentarySource: null,
  createdAt: '2026-01-01T00:00:00.000Z'
};

describe('LLM budget tracking, reserve, notable-only, and 429 pause/resume', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses rate-limit headers and retry-after (seconds, date, minimum 60s)', async () => {
    const now = Date.parse('2026-12-22T07:00:00.000Z');
    expect(parseRetryAfterMs('5', now)).toBe(MIN_RATE_LIMIT_PAUSE_MS);
    expect(parseRetryAfterMs('120', now)).toBe(120_000);
    expect(parseRetryAfterMs('2026-12-22T07:03:00.000Z', now)).toBe(180_000);
    expect(parseRetryAfterMs(null, now)).toBe(MIN_RATE_LIMIT_PAUSE_MS);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'ok' } }]
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-ratelimit-remaining-requests': '74',
            'x-ratelimit-remaining-tokens': '5120'
          }
        }
      )
    );

    const client = new OpenAiCompatClient(
      {
        llmBaseUrl: 'https://api.groq.com/openai/v1',
        llmApiKey: 'test-placeholder-key',
        llmModel: 'openai/gpt-oss-20b'
      },
      () => now
    );

    await client.complete({ messages: [{ role: 'user', content: 'hi' }] });
    expect(client.getBudgetState()).toMatchObject({
      remainingRequests: 74,
      remainingTokens: 5120
    });
  });

  it('respects daily reserve (>60) for commentary while allowing high-priority calls', async () => {
    let now = Date.parse('2026-12-22T07:00:00.000Z');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'FOUR! Aarav Nair drives Chirag Bansal for 4.' } }]
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-ratelimit-remaining-requests': String(COMMENTARY_DAILY_RESERVE),
            'x-ratelimit-remaining-tokens': '4000'
          }
        }
      )
    );

    const client = new OpenAiCompatClient(
      {
        llmBaseUrl: 'https://api.groq.com/openai/v1',
        llmApiKey: 'test-placeholder-key',
        llmModel: 'openai/gpt-oss-20b'
      },
      () => now
    );

    const fourBall: Ball = { ...baseBall, runsBat: 4, totalRuns: 4 };
    const job = { ball: fourBall, runs: 4, wickets: 0, overs: '0.1' };

    // First call learns remaining=60 from headers.
    expect(client.canCall('commentary')).toBe(true);
    const first = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(first.source).toBe('llm');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // After 15s, remaining is exactly 60 (not > 60) -> commentary MUST skip LLM completely.
    now += COMMENTARY_MIN_INTERVAL_MS + 1;
    expect(client.canCall('commentary')).toBe(false);
    expect(client.canCall('high')).toBe(true);

    const second = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(second.source).toBe('template');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // High-priority call still proceeds despite daily reserve.
    await client.complete({ messages: [{ role: 'user', content: 'ask' }], priority: 'high' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('allows LLM commentary only on notable balls and enforces 1 call per 15s', async () => {
    let now = Date.parse('2026-12-22T07:00:00.000Z');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'FOUR! Aarav Nair drives Chirag Bansal for 4.' } }]
        }),
        {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'x-ratelimit-remaining-requests': '90'
          }
        }
      )
    );

    const client = new OpenAiCompatClient(
      {
        llmBaseUrl: 'https://api.groq.com/openai/v1',
        llmApiKey: 'test-placeholder-key',
        llmModel: 'openai/gpt-oss-20b'
      },
      () => now
    );

    const dotBall: Ball = { ...baseBall, ballInOver: 1, runsBat: 0, totalRuns: 0 };
    const singleBall: Ball = { ...baseBall, ballInOver: 2, runsBat: 1, totalRuns: 1 };
    const fourBall: Ball = { ...baseBall, ballInOver: 3, runsBat: 4, totalRuns: 4 };
    const sixBall: Ball = { ...baseBall, ballInOver: 4, runsBat: 6, totalRuns: 6 };
    const wicketBall: Ball = { ...baseBall, ballInOver: 5, wicket: true, dismissal: 'bowled' };
    const lastBall: Ball = { ...baseBall, ballInOver: 6, legal: true, runsBat: 0, totalRuns: 0 };
    const wideSixth: Ball = { ...baseBall, ballInOver: 6, legal: false, extraType: 'wide', extras: 1, totalRuns: 1 };

    expect(isNotableBall(dotBall)).toBe(false);
    expect(isNotableBall(singleBall)).toBe(false);
    expect(isNotableBall(wideSixth)).toBe(false);
    expect(isNotableBall(fourBall)).toBe(true);
    expect(isNotableBall(sixBall)).toBe(true);
    expect(isNotableBall(wicketBall)).toBe(true);
    expect(isNotableBall(lastBall)).toBe(true);

    // Non-notable dot ball never hits fetch.
    const dotRes = await generateBallCommentary(
      { ball: dotBall, runs: 0, wickets: 0, overs: '0.1' },
      client,
      new CircuitBreaker(),
      4000
    );
    expect(dotRes.source).toBe('template');
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // First notable ball calls LLM.
    const fourRes = await generateBallCommentary(
      { ball: fourBall, runs: 4, wickets: 0, overs: '0.3' },
      client,
      new CircuitBreaker(),
      4000
    );
    expect(fourRes.source).toBe('llm');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Another notable ball 5s later is skipped by the 15s cooldown.
    now += 5_000;
    const sixRes = await generateBallCommentary(
      { ball: sixBall, runs: 10, wickets: 0, overs: '0.4' },
      client,
      new CircuitBreaker(),
      4000
    );
    expect(sixRes.source).toBe('template');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // After 15s total, commentary may call LLM again.
    now += 10_000;
    const nextRes = await generateBallCommentary(
      { ball: fourBall, runs: 14, wickets: 0, overs: '0.5' },
      client,
      new CircuitBreaker(),
      4000
    );
    expect(nextRes.source).toBe('llm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('pauses ALL LLM calls on 429 until retry-after passes, logs state changes once, and resumes', async () => {
    let now = Date.parse('2026-12-22T07:00:00.000Z');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response('rate limited', {
          status: 429,
          headers: {
            'retry-after': '90',
            'x-ratelimit-remaining-requests': '0',
            'x-ratelimit-remaining-tokens': '200'
          }
        })
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: '{"intent":"top_scorer"}' } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

    const client = new OpenAiCompatClient(
      {
        llmBaseUrl: 'https://api.groq.com/openai/v1',
        llmApiKey: 'test-placeholder-key',
        llmModel: 'openai/gpt-oss-20b'
      },
      () => now
    );

    // Trigger 429 (retry-after: 90s).
    await expect(
      client.complete({ messages: [{ role: 'user', content: 'test' }], priority: 'high' })
    ).rejects.toThrow(/429/);

    const warns = warnSpy.mock.calls.map((c) => String(c[0]));
    expect(warns).toContain('llm budget: commentary paused, remaining 0 <= 60');
    expect(warns.some((line) => line.startsWith('llm budget: paused until '))).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(2);
    expect(client.getBudgetState().remainingRequests).toBe(0);
    expect(client.canCall('high')).toBe(false);
    expect(client.canCall('commentary')).toBe(false);

    // While paused, Ask uses keyword fallback and moderation uses local check with NO fetch call.
    const askRes = await classifyIntent('who is the top scorer?', client, new CircuitBreaker());
    expect(askRes.intent).toBe('top_scorer');
    const modRes = await moderateChatMessage('Great bowling!', client);
    expect(modRes).toEqual({ allowed: true, reason: 'ok', source: 'local' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Advance 90s -> resumes and logs once.
    now += 90_000;
    expect(client.canCall('high')).toBe(true);
    const resumeLogs = logSpy.mock.calls.map((c) => String(c[0])).filter((l) => l === 'llm budget: resumed');
    expect(resumeLogs).toHaveLength(1);
    expect(logSpy).toHaveBeenCalledWith('[moderation] allowed by local (llm skipped: budget paused)');

    const resumedAsk = await classifyIntent('who is the top scorer?', client, new CircuitBreaker());
    expect(resumedAsk.intent).toBe('top_scorer');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // Repeated checks do not emit duplicate resume logs.
    expect(client.canCall('high')).toBe(true);
    const resumeLogsAfter = logSpy.mock.calls.map((c) => String(c[0])).filter((l) => l === 'llm budget: resumed');
    expect(resumeLogsAfter).toHaveLength(1);
  });

  it('expires stale remainingRequests after 20m, logs reserve pause/resume once, and does not advance 15s gap when skipped', async () => {
    let now = Date.parse('2026-12-22T07:00:00.000Z');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'FOUR! Aarav Nair drives Chirag Bansal for 4.' } }]
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'x-ratelimit-remaining-requests': '60'
            }
          }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'FOUR! Aarav Nair drives Chirag Bansal for 4.' } }]
          }),
          {
            status: 200,
            headers: {
              'Content-Type': 'application/json',
              'x-ratelimit-remaining-requests': '100'
            }
          }
        )
      );

    const client = new OpenAiCompatClient(
      {
        llmBaseUrl: 'https://api.groq.com/openai/v1',
        llmApiKey: 'test-placeholder-key',
        llmModel: 'openai/gpt-oss-20b'
      },
      () => now
    );

    const fourBall: Ball = { ...baseBall, runsBat: 4, totalRuns: 4 };
    const job = { ball: fourBall, runs: 4, wickets: 0, overs: '0.1' };

    // 1. First call records remaining=60 at t=0 and logs commentary paused once.
    const first = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(first.source).toBe('llm');
    expect(client.getBudgetState().remainingRequests).toBe(60);
    expect(client.getBudgetState().remainingRequestsAtMs).toBe(now);
    const firstCallAt = client.getBudgetState().lastCommentaryCallMs;
    expect(warnSpy).toHaveBeenCalledWith('llm budget: commentary paused, remaining 60 <= 60');
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // 2. While fresh (19m 59s later), reserve is still respected and 15s gap timestamp does NOT advance.
    now += REMAINING_REQUESTS_TTL_MS - 1000;
    expect(client.canCall('commentary')).toBe(false);
    const skipped = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(skipped.source).toBe('template');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(client.getBudgetState().lastCommentaryCallMs).toBe(firstCallAt);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    // 3. At exactly 20m, cached value expires -> unknown, logs resumed once, allows one refresh call.
    now += 1000;
    expect(client.canCall('commentary')).toBe(true);
    expect(client.getBudgetState().remainingRequests).toBeNull();
    expect(logSpy).toHaveBeenCalledWith('llm budget: commentary resumed');
    expect(logSpy).toHaveBeenCalledTimes(1);

    const refreshed = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(refreshed.source).toBe('llm');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(client.getBudgetState().remainingRequests).toBe(100);
    expect(client.getBudgetState().remainingRequestsAtMs).toBe(now);
    expect(client.getBudgetState().lastCommentaryCallMs).toBe(now);

    // 4. Immediately after the refresh call, a skipped call inside the 15s gap does NOT move lastCommentaryCallMs.
    const refreshedCallAt = now;
    now += 5_000;
    const skippedByGap = await generateBallCommentary(job, client, new CircuitBreaker(), 4000);
    expect(skippedByGap.source).toBe('template');
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(client.getBudgetState().lastCommentaryCallMs).toBe(refreshedCallAt);

    // 5. After the remaining 10s (15s since refreshedCallAt), commentary is allowed again.
    now += 10_000;
    expect(client.canCall('commentary')).toBe(true);
  });
});
