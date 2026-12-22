import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAiCompatClient } from '../../src/ai/llmClient';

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
