export type BroadcastHandler = (payload: string) => void;

export interface Broadcaster {
  publish(matchId: string, payload: string): void;
  subscribe(matchId: string, handler: BroadcastHandler): () => void;
  close?(): Promise<void>;
}

/**
 * Default single-instance in-memory broadcaster.
 * Phase 7 can swap in a Redis pub/sub implementation behind the same interface.
 */
export class InMemoryBroadcaster implements Broadcaster {
  private readonly channels = new Map<string, Set<BroadcastHandler>>();

  publish(matchId: string, payload: string): void {
    const handlers = this.channels.get(matchId);
    if (!handlers || handlers.size === 0) return;
    for (const handler of handlers) {
      try {
        handler(payload);
      } catch (err) {
        console.error('[broadcaster] handler error:', err instanceof Error ? err.message : err);
      }
    }
  }

  subscribe(matchId: string, handler: BroadcastHandler): () => void {
    let handlers = this.channels.get(matchId);
    if (!handlers) {
      handlers = new Set<BroadcastHandler>();
      this.channels.set(matchId, handlers);
    }
    handlers.add(handler);

    return () => {
      const current = this.channels.get(matchId);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.channels.delete(matchId);
      }
    };
  }
}
