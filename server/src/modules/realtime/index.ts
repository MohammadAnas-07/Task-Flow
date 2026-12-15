// Socket.io across instances (Redis adapter) and per-socket input limits.
import type { Server, Socket } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import logger from '../../lib/logger.js';
import { isQueueConfigured, pingRedis, redisConnection, subscriberConnection } from '../queues/index.ts';

// Yjs updates arrive as JSON number arrays (up to 4 bytes per update byte), so the packet cap is 4x plus room.
export const MAX_YJS_UPDATE_BYTES = 128 * 1024;
export const MAX_HTTP_BUFFER_SIZE = 4 * MAX_YJS_UPDATE_BYTES + 16 * 1024;

// Token bucket per socket. Typing sends one collab_update and one presence per keystroke.
export const RATE_BURST = 200;
export const RATE_PER_SECOND = 40;

// Cross-instance fetchSockets/serverSideEmit wait at most this long for other instances.
export const REQUEST_TIMEOUT_MS = 2_000;

let crossInstance = false;
export const isCrossInstance = (): boolean => crossInstance;

// Attach the Redis adapter before the server listens. Without Redis (dev) sockets stay single-instance.
// In production REDIS_URL is required and the adapter is attached even if Redis is briefly down (ioredis reconnects).
export const attachRedisAdapter = async (io: Server): Promise<boolean> => {
  crossInstance = false;
  if (!isQueueConfigured()) {
    logger.warn('REDIS_URL is not set: Socket.io runs in single-instance mode');
    return false;
  }
  if (process.env.NODE_ENV !== 'production' && !(await pingRedis())) {
    logger.warn('Redis is unreachable: Socket.io runs in single-instance mode');
    return false;
  }
  io.adapter(createAdapter(redisConnection(), subscriberConnection(), { requestsTimeout: REQUEST_TIMEOUT_MS }));
  crossInstance = true;
  return true;
};

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
const hasTaskId = (v: unknown): v is { taskId: string } =>
  typeof v === 'object' && v !== null && isId((v as { taskId?: unknown }).taskId);

const isUpdate = (u: unknown): boolean => {
  if (Buffer.isBuffer(u) || u instanceof Uint8Array) return u.length > 0 && u.length <= MAX_YJS_UPDATE_BYTES;
  if (!Array.isArray(u) || u.length === 0 || u.length > MAX_YJS_UPDATE_BYTES) return false;
  return u.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
};

const isCursor = (c: unknown): boolean => c === undefined || c === null || (Number.isInteger(c) && (c as number) >= 0);

// One validator per client event; events not listed here are dropped.
const validators: Record<string, (payload: unknown) => boolean> = {
  join_project: isId,
  leave_project: isId,
  join_task: isId,
  leave_task: isId,
  'task:collab_join': hasTaskId,
  'task:collab_leave': hasTaskId,
  'task:collab_update': (p) => hasTaskId(p) && isUpdate((p as { update?: unknown }).update),
  'task:presence': (p) =>
    hasTaskId(p) &&
    typeof (p as { isEditing?: unknown }).isEditing === 'boolean' &&
    isCursor((p as { cursorPosition?: unknown }).cursorPosition),
};

// socket.use() middleware: rate limit (disconnect on abuse), then payload validation.
export const guardSocket = (socket: Socket): void => {
  let tokens = RATE_BURST;
  let last = Date.now();

  socket.use(([event, payload], next) => {
    const now = Date.now();
    tokens = Math.min(RATE_BURST, tokens + ((now - last) / 1000) * RATE_PER_SECOND);
    last = now;
    tokens -= 1;
    if (tokens < 0) {
      logger.warn({ socketId: socket.id, event }, 'Socket event rate exceeded, disconnecting');
      socket.disconnect(true);
      return;
    }

    const validate = validators[event];
    if (!validate) return;
    if (!validate(payload)) {
      socket.emit('error', { event, message: 'Invalid payload' });
      return;
    }
    next();
  });
};
