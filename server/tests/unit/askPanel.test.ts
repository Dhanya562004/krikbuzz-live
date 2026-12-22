import { describe, expect, it } from 'vitest';
import { submitAskQuestion } from '../../../client/src/components/AskMatchPanel';

function makeHarness(fetchAnswer: (matchId: string, q: string) => Promise<string>) {
  const state = {
    question: 'Who is the top scorer?',
    answer: null as string | null,
    lastAsked: null as string | null,
    loading: false,
    error: null as string | null
  };

  return {
    state,
    handlers: {
      fetchAnswer,
      setLoading: (v: boolean) => { state.loading = v; },
      setError: (v: string | null) => { state.error = v; },
      setLastAsked: (v: string) => { state.lastAsked = v; },
      setAnswer: (v: string | null) => { state.answer = v; },
      setQuestion: (v: string) => { state.question = v; }
    }
  };
}

describe('AskMatchPanel submitAskQuestion', () => {
  it('clears the input after a successful response while keeping lastAsked and answer', async () => {
    const { state, handlers } = makeHarness(async () => 'Nikhil Deshmukh has 95 runs.');
    const ok = await submitAskQuestion('demo', '  Who is the top scorer?  ', handlers);

    expect(ok).toBe(true);
    expect(state.question).toBe('');
    expect(state.lastAsked).toBe('Who is the top scorer?');
    expect(state.answer).toBe('Nikhil Deshmukh has 95 runs.');
    expect(state.error).toBeNull();
    expect(state.loading).toBe(false);
  });

  it('keeps the input intact when the request fails so the user can retry', async () => {
    const { state, handlers } = makeHarness(async () => {
      throw new Error('Network error');
    });
    const ok = await submitAskQuestion('demo', state.question, handlers);

    expect(ok).toBe(false);
    expect(state.question).toBe('Who is the top scorer?');
    expect(state.lastAsked).toBe('Who is the top scorer?');
    expect(state.answer).toBeNull();
    expect(state.error).toBe('Network error');
    expect(state.loading).toBe(false);
  });

  it('does nothing for blank input', async () => {
    let called = false;
    const { state, handlers } = makeHarness(async () => {
      called = true;
      return 'unused';
    });
    state.question = '   ';
    const ok = await submitAskQuestion('demo', state.question, handlers);

    expect(ok).toBe(false);
    expect(called).toBe(false);
    expect(state.lastAsked).toBeNull();
  });
});
