import { describe, expect, it } from 'vitest';
import { LlmClient } from '../../src/ai/llmClient';
import {
  checkLocalModeration,
  escapeHtml,
  moderateChatMessage
} from '../../src/chat/moderation';

function mockLlm(fn: (timeoutMs?: number) => Promise<string>): LlmClient {
  return {
    isConfigured: () => true,
    complete: (opts) => fn(opts.timeoutMs)
  };
}

describe('escapeHtml', () => {
  it('escapes HTML special characters to prevent XSS', () => {
    expect(escapeHtml('<script>alert("x")</script>')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
    );
  });
});

describe('checkLocalModeration', () => {
  it('allows normal cricket banter', () => {
    expect(checkLocalModeration('What a cover drive!').allowed).toBe(true);
    expect(checkLocalModeration('Terrible bowling that over').allowed).toBe(true);
    expect(checkLocalModeration('Go Comets!! 6 more runs please').allowed).toBe(true);
  });

  it('blocks direct abuse, slurs, threats, and obfuscations', () => {
    expect(checkLocalModeration('you are a fucking idiot').allowed).toBe(false);
    expect(checkLocalModeration('f*ck this team').allowed).toBe(false);
    expect(checkLocalModeration('f u c k you').allowed).toBe(false);
    expect(checkLocalModeration('what a sh1t shot').allowed).toBe(false);
    expect(checkLocalModeration('go and die').allowed).toBe(false);
    expect(checkLocalModeration('k1ll yourself').allowed).toBe(false);
  });
});

describe('moderateChatMessage with LLM', () => {
  it('short-circuits on local block without calling LLM', async () => {
    let called = false;
    const llm = mockLlm(async () => {
      called = true;
      return '{"allowed":true,"reason":"ok"}';
    });
    const res = await moderateChatMessage('f*ck off', llm, 3000);
    expect(res.allowed).toBe(false);
    expect(res.source).toBe('local');
    expect(called).toBe(false);
  });

  it('blocks when LLM returns allowed:false JSON', async () => {
    const llm = mockLlm(async () => '{"allowed":false,"reason":"Harassment"}');
    const res = await moderateChatMessage('subtle harassment', llm, 3000);
    expect(res.allowed).toBe(false);
    expect(res.source).toBe('llm');
    expect(res.reason).toBe('Harassment');
  });

  it('passes 3000ms timeout and falls back to local on LLM failure or timeout', async () => {
    let seenTimeout: number | undefined;
    const failingLlm = mockLlm(async (timeoutMs) => {
      seenTimeout = timeoutMs;
      throw new Error('Request aborted (timeout)');
    });
    const res = await moderateChatMessage('Great catch at mid-off!', failingLlm, 3000);
    expect(seenTimeout).toBe(3000);
    expect(res.allowed).toBe(true);
    expect(res.source).toBe('fallback');
  });

  it('falls back safely on invalid LLM JSON', async () => {
    const badJsonLlm = mockLlm(async () => 'not valid json at all');
    const res = await moderateChatMessage('Close LBW shout!', badJsonLlm, 3000);
    expect(res.allowed).toBe(true);
    expect(res.source).toBe('fallback');
  });
});
