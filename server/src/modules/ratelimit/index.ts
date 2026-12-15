// express-rate-limit store shared across instances through Redis. While Redis is down (or REDIS_URL is unset)
// it counts in process memory instead: fail open, counts are per instance until Redis is back.
import { MemoryStore, type IncrementResponse, type Options, type Store } from 'express-rate-limit';
import { RedisStore, type RedisReply } from 'rate-limit-redis';
import logger from '../../lib/logger.js';
import { isQueueConfigured, redisConnection, withTimeout } from '../queues/index.ts';

export const REDIS_TIMEOUT_MS = 250;

let degraded = false;

const redisReady = (): boolean => isQueueConfigured() && redisConnection().status === 'ready';

export class FallbackStore implements Store {
  prefix: string;
  localKeys = false;
  private memory = new MemoryStore();
  private redis: RedisStore | null = null;

  constructor(prefix: string) {
    this.prefix = `rl:${prefix}:`;
  }

  init(options: Options): void {
    this.memory.init(options);
    if (!isQueueConfigured()) return;
    this.redis = new RedisStore({
      prefix: this.prefix,
      // Resolve the client per call: closeQueues() replaces it.
      sendCommand: (command: string, ...args: string[]) => redisConnection().call(command, ...args) as Promise<RedisReply>,
    });
    // Script load fails while Redis is down; RedisStore reloads the scripts on first use.
    this.redis.init(options).catch(() => {});
  }

  private async run<T>(useRedis: (store: RedisStore) => Promise<T>, useMemory: () => Promise<T>): Promise<T> {
    if (this.redis && redisReady()) {
      try {
        const result = await withTimeout(useRedis(this.redis), REDIS_TIMEOUT_MS, 'Rate limit store timed out');
        if (degraded) {
          degraded = false;
          logger.info('Rate limiting is back on Redis');
        }
        return result;
      } catch (err) {
        if (!degraded) logger.warn({ err }, 'Rate limit Redis store failed, counting in memory');
        degraded = true;
      }
    } else if (this.redis && !degraded) {
      logger.warn('Redis is not ready, rate limits count in memory');
      degraded = true;
    }
    return useMemory();
  }

  increment(key: string): Promise<IncrementResponse> {
    return this.run((s) => s.increment(key), () => this.memory.increment(key));
  }

  decrement(key: string): Promise<void> {
    return this.run((s) => s.decrement(key), () => this.memory.decrement(key));
  }

  resetKey(key: string): Promise<void> {
    return this.run((s) => s.resetKey(key), () => this.memory.resetKey(key));
  }

  shutdown(): void {
    this.memory.shutdown();
  }
}

