import { describe, expect, it, vi } from 'vitest';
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
  it('allows normal cricket banter and complaints', () => {
    expect(checkLocalModeration('What a cover drive!').allowed).toBe(true);
    expect(checkLocalModeration('Terrible bowling that over').allowed).toBe(true);
    expect(checkLocalModeration('that was a terrible shot').allowed).toBe(true);
    expect(checkLocalModeration('what a useless shot').allowed).toBe(true);
    expect(checkLocalModeration('you are playing great').allowed).toBe(true);
    expect(checkLocalModeration('this batter will die out there in this heat').allowed).toBe(true);
    expect(checkLocalModeration("don't leave now, great match").allowed).toBe(true);
    expect(checkLocalModeration('that shot does not belong in T20').allowed).toBe(true);
    expect(checkLocalModeration('you are useless at predictions lol').allowed).toBe(true);
    expect(checkLocalModeration('our bowling is pathetic').allowed).toBe(true);
    expect(checkLocalModeration('Go Comets!! 6 more runs please').allowed).toBe(true);
  });

  it('blocks direct abuse, slurs, threats, obfuscations, and personal harassment', () => {
    expect(checkLocalModeration('you are a fucking idiot').allowed).toBe(false);
    expect(checkLocalModeration('f*ck this team').allowed).toBe(false);
    expect(checkLocalModeration('f u c k you').allowed).toBe(false);
    expect(checkLocalModeration('what a sh1t shot').allowed).toBe(false);
    expect(checkLocalModeration('go and die').allowed).toBe(false);
    expect(checkLocalModeration('k1ll yourself').allowed).toBe(false);
    expect(checkLocalModeration('you are worthless and everyone here wishes you would leave').allowed).toBe(false);
    expect(checkLocalModeration("you're completely useless").allowed).toBe(false);
    expect(checkLocalModeration('you are useless at life').allowed).toBe(false);
    expect(checkLocalModeration('nobody wants you here').allowed).toBe(false);
    expect(checkLocalModeration("you don't belong here").allowed).toBe(false);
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

  it('logs one safe decision line including skip reason when LLM is paused or unconfigured', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      await moderateChatMessage('great shot', null, 3000);
      expect(logSpy).toHaveBeenCalledWith(
        '[moderation] allowed by local (llm skipped: not configured)'
      );

      const pausedLlm: LlmClient = {
        isConfigured: () => true,
        canCall: () => false,
        complete: async () => {
          throw new Error('should not call');
        }
      };
      const res = await moderateChatMessage('great shot', pausedLlm, 3000);
      expect(res).toEqual({ allowed: true, reason: 'ok', source: 'local' });
      expect(logSpy).toHaveBeenCalledWith(
        '[moderation] allowed by local (llm skipped: budget paused)'
      );

      const llmAllow = mockLlm(async () => '{"allowed":true,"reason":"ok"}');
      await moderateChatMessage('nice yorker', llmAllow, 3000);
      expect(logSpy).toHaveBeenCalledWith('[moderation] allowed by llm');

      const llmBlock = mockLlm(async () => '{"allowed":false,"reason":"Harassment"}');
      await moderateChatMessage('subtle insult', llmBlock, 3000);
      expect(logSpy).toHaveBeenCalledWith('[moderation] blocked by llm');
    } finally {
      logSpy.mockRestore();
    }
  });
});
