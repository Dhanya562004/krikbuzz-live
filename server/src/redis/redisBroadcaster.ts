import { BroadcastHandler, Broadcaster, InMemoryBroadcaster } from '../realtime/broadcaster';

export interface PubSubRedisLike {
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

const CHANNEL_PREFIX = 'krikbuzz:match:';

/**
 * Multi-instance Broadcaster backed by Redis Pub/Sub.
 * Falls back cleanly to local InMemoryBroadcaster if Redis publish fails.
 */
export class RedisBroadcaster implements Broadcaster {
  private readonly pub: PubSubRedisLike;
  private readonly sub: PubSubRedisLike;
  private readonly local = new InMemoryBroadcaster();
  private readonly subscribedChannels = new Set<string>();
  private readonly onClose?: () => Promise<void>;

  constructor(pub: PubSubRedisLike, sub: PubSubRedisLike, onClose?: () => Promise<void>) {
    this.pub = pub;
    this.sub = sub;
    this.onClose = onClose;

    this.sub.on('message', (channel: string, message: string) => {
      if (!channel.startsWith(CHANNEL_PREFIX)) return;
      const matchId = channel.slice(CHANNEL_PREFIX.length);
      this.local.publish(matchId, message);
    });
  }

  publish(matchId: string, payload: string): void {
    const channel = `${CHANNEL_PREFIX}${matchId}`;
    this.pub.publish(channel, payload).catch((err) => {
      console.warn(
        '[redisBroadcaster] publish failed, falling back to local fan-out:',
        err instanceof Error ? err.message : err
      );
      this.local.publish(matchId, payload);
    });
  }

  subscribe(matchId: string, handler: BroadcastHandler): () => void {
    const channel = `${CHANNEL_PREFIX}${matchId}`;
    if (!this.subscribedChannels.has(channel)) {
      this.subscribedChannels.add(channel);
      this.sub.subscribe(channel).catch((err) => {
        console.warn(
          '[redisBroadcaster] subscribe failed:',
          err instanceof Error ? err.message : err
        );
      });
    }

    const unsubLocal = this.local.subscribe(matchId, handler);
    return () => {
      unsubLocal();
    };
  }

  async close(): Promise<void> {
    if (this.onClose) {
      await this.onClose();
    }
  }
}
