import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { useAuth } from '../auth/AuthContext';
import { ChatMessage } from '../types';

interface Props {
  matchId: string;
  incomingMessage: ChatMessage | null;
  onRequireAuth: () => void;
}

export function ChatPanel({ matchId, incomingMessage, onRequireAuth }: Props) {
  const { token, user } = useAuth();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<{ messages: ChatMessage[] }>(
        `/api/matches/${encodeURIComponent(matchId)}/chat?limit=50`
      );
      setMessages(data.messages ?? []);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Failed to load chat.');
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  useEffect(() => {
    if (!incomingMessage) return;
    setMessages((prev) => {
      if (prev.some((m) => m.id === incomingMessage.id)) return prev;
      return [...prev, incomingMessage].slice(-100);
    });
  }, [incomingMessage]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setSendError(null);
    try {
      const data = await apiFetch<{ message: ChatMessage }>(
        `/api/matches/${encodeURIComponent(matchId)}/chat`,
        {
          method: 'POST',
          body: JSON.stringify({ text: trimmed })
        },
        token
      );
      setText('');
      setMessages((prev) =>
        prev.some((m) => m.id === data.message.id) ? prev : [...prev, data.message].slice(-100)
      );
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Could not send message.');
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="card" aria-labelledby="chat-heading">
      <div className="section-header">
        <h3 id="chat-heading">Fan chat</h3>
        <span className="muted small">5 msgs / 10s</span>
      </div>

      {loading && <p className="muted small">Loading chat…</p>}

      {loadError && (
        <div role="alert" className="error-box">
          <span className="small">{loadError}</span>
          <button type="button" onClick={loadMessages}>
            Retry
          </button>
        </div>
      )}

      {!loading && !loadError && messages.length === 0 && (
        <p className="muted small">No messages yet. Say hello to fellow fans!</p>
      )}

      {messages.length > 0 && (
        <ul className="chat-list" aria-live="polite">
          {messages.map((msg) => (
            <li key={msg.id} className="chat-item">
              <strong className="chat-author">{msg.userName}:</strong>{' '}
              <span>{msg.text}</span>
            </li>
          ))}
        </ul>
      )}

      {user ? (
        <form onSubmit={onSubmit} className="chat-form">
          <label htmlFor="chat-input" className="sr-only">
            Chat message
          </label>
          <input
            id="chat-input"
            type="text"
            value={text}
            maxLength={300}
            placeholder="Share your take on the match…"
            onChange={(e) => setText(e.target.value)}
            disabled={sending}
          />
          <button type="submit" className="btn-primary" disabled={sending || !text.trim()}>
            {sending ? 'Sending…' : 'Send'}
          </button>
        </form>
      ) : (
        <button type="button" className="btn-secondary full-width" onClick={onRequireAuth}>
          Sign in to join fan chat
        </button>
      )}

      {sendError && (
        <p className="error-text small" role="alert">
          {sendError}
        </p>
      )}
    </section>
  );
}
