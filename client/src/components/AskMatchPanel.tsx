import React, { useState } from 'react';
import { apiFetch } from '../api';

const EXAMPLE_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer?',
  'How many sixes?',
  'Who is batting?',
  'Last ball?',
  'Who will win?'
];

export interface AskSubmitHandlers {
  fetchAnswer: (matchId: string, question: string) => Promise<string>;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setLastAsked: (question: string) => void;
  setAnswer: (answer: string | null) => void;
  setQuestion: (question: string) => void;
}

export async function submitAskQuestion(
  matchId: string,
  rawQuestion: string,
  handlers: AskSubmitHandlers
): Promise<boolean> {
  const trimmed = rawQuestion.trim();
  if (!trimmed) return false;
  handlers.setLoading(true);
  handlers.setError(null);
  handlers.setLastAsked(trimmed);
  handlers.setAnswer(null);
  try {
    const nextAnswer = await handlers.fetchAnswer(matchId, trimmed);
    handlers.setAnswer(nextAnswer);
    handlers.setQuestion('');
    return true;
  } catch (err) {
    handlers.setError(err instanceof Error ? err.message : 'Could not ask the match.');
    return false;
  } finally {
    handlers.setLoading(false);
  }
}

export function AskMatchPanel({ matchId }: { matchId: string }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState<string | null>(null);
  const [lastAsked, setLastAsked] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ask = async (raw: string) => {
    await submitAskQuestion(matchId, raw, {
      fetchAnswer: async (id, q) => {
        const data = await apiFetch<{ answer: string }>(
          `/api/matches/${encodeURIComponent(id)}/ask`,
          {
            method: 'POST',
            body: JSON.stringify({ question: q })
          }
        );
        return data.answer;
      },
      setLoading,
      setError,
      setLastAsked,
      setAnswer,
      setQuestion
    });
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void ask(question);
  };

  return (
    <section className="card" aria-labelledby="ask-heading">
      <div className="section-header">
        <h3 id="ask-heading">Ask the match</h3>
        <span className="muted small">Grounded facts only</span>
      </div>

      <div className="chip-row" aria-label="Example questions">
        {EXAMPLE_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            className="btn-chip"
            disabled={loading}
            onClick={() => {
              setQuestion(q);
              void ask(q);
            }}
          >
            {q}
          </button>
        ))}
      </div>

      <form onSubmit={onSubmit} className="chat-form">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about this match
        </label>
        <input
          id="ask-input"
          type="text"
          value={question}
          maxLength={300}
          placeholder="Ask about score, wickets, overs, top scorer…"
          onChange={(e) => setQuestion(e.target.value)}
          disabled={loading}
        />
        <button type="submit" className="btn-primary" disabled={loading || !question.trim()}>
          {loading ? 'Asking…' : 'Ask'}
        </button>
      </form>

      {error && (
        <div role="alert" className="error-box" style={{ marginTop: '0.6rem' }}>
          <span className="small">{error}</span>
          <button type="button" onClick={() => lastAsked && void ask(lastAsked)}>
            Retry
          </button>
        </div>
      )}

      {answer && (
        <div className="ask-answer" role="status" aria-live="polite">
          {lastAsked && <div className="muted small">Q: {lastAsked}</div>}
          <div>{answer}</div>
        </div>
      )}
    </section>
  );
}
