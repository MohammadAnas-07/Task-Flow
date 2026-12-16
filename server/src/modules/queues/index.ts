// BullMQ plumbing: one shared Redis connection for producers, one per worker, lazy so the API
// boots (and tests import it) without Redis. Feature modules own their queues and processors.
import { Queue, Worker, type Job, type JobsOptions, type Processor } from 'bullmq';
import { Redis } from 'ioredis';
import logger from '../../lib/logger.js';

export const JOB_TIMEOUT_MS = 60_000;
// Fail an enqueue fast instead of hanging the request while Redis reconnects.
export const ENQUEUE_TIMEOUT_MS = 3_000;
export const PING_TIMEOUT_MS = 1_000;

export const defaultJobOptions: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { count: 100, age: 24 * 3600 },
  removeOnFail: { count: 500, age: 7 * 24 * 3600 },
};

export class QueueUnavailableError extends Error {
  constructor(message = 'Queue unavailable') {
    super(message);
    this.name = 'QueueUnavailableError';
  }
}

let shared: Redis | null = null;
const queues = new Map<string, Queue>();
const workers: Worker[] = [];
const connections: Redis[] = [];

// Every job that touches Postgres runs at this minute of the hour, so an idle Neon database wakes once
// per hour instead of once per job (`every` intervals drift apart; a cron minute does not).
export const HOURLY_DB_PATTERN = '7 * * * *';

export const isFinalAttempt = (job: Job, err: Error): boolean =>
  err.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);

export const isQueueConfigured = (): boolean => Boolean(process.env.REDIS_URL);

const connect = (role: 'shared' | 'worker' | 'subscriber'): Redis => {
  const url = process.env.REDIS_URL;
  if (!url) throw new QueueUnavailableError('REDIS_URL is not set');
  // BullMQ needs maxRetriesPerRequest: null on worker (blocking) connections. The adapter subscriber needs it too:
  // a SUBSCRIBE that fails while Redis is down is never retried, so it must wait for the connection instead.
  const conn = new Redis(url, { maxRetriesPerRequest: role === 'shared' ? 1 : null, connectTimeout: 5_000 });
  // Without a listener an 'error' event throws and would take the API down on a Redis blip.
  conn.on('error', (err) => logger.warn({ err, role }, 'Redis connection error'));
  connections.push(conn);
  return conn;
};

const sharedConnection = (): Redis => (shared ??= connect('shared'));

// The one app-wide Redis client (queues, Socket.io pub, rate limits, OAuth nonces). Throws when REDIS_URL is unset.
export const redisConnection = sharedConnection;
// Dedicated connection for pub/sub subscribers (a subscribed client cannot run other commands). Closed by closeQueues.
export const subscriberConnection = (): Redis => connect('subscriber');

export const withTimeout = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
};

// Redis key prefix for every queue and worker. Unset in production (BullMQ default "bull"); tests set a
// unique one per file so parallel test files never take or obliterate each other's jobs.
const prefix = (): string | undefined => process.env.QUEUE_PREFIX || undefined;

export const getQueue = (name: string): Queue => {
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue(name, { connection: sharedConnection(), defaultJobOptions, prefix: prefix() });
    queue.on('error', (err) => logger.warn({ err, queue: name }, 'Queue error'));
    queues.set(name, queue);
  }
  return queue;
};

// Adds a job or throws QueueUnavailableError (no REDIS_URL, Redis down or slow).
export const enqueue = async (name: string, data: unknown, opts: JobsOptions = {}) => {
  if (!isQueueConfigured()) throw new QueueUnavailableError('REDIS_URL is not set');
  try {
    return await withTimeout(getQueue(name).add(name, data, opts), ENQUEUE_TIMEOUT_MS, 'Enqueue timed out');
  } catch (err) {
    logger.warn({ err, queue: name }, 'Enqueue failed');
    throw new QueueUnavailableError();
  }
};

// BullMQ has no per-job timeout: a processor that overruns throws, so the job retries.
// shortcut: the overrun work keeps running until it settles; fine for short exports, revisit for long jobs.
export const createWorker = (name: string, processor: Processor, timeoutMs = JOB_TIMEOUT_MS): Worker => {
  const worker = new Worker(name, (job, token) => withTimeout(processor(job, token), timeoutMs, `Job timed out after ${timeoutMs}ms`), {
    connection: connect('worker'),
    concurrency: 2,
    prefix: prefix(),
  });
  worker.on('error', (err) => logger.warn({ err, queue: name }, 'Worker error'));
  worker.on('failed', (job, err) => {
    logger.warn({ err, queue: name, jobId: job?.id, attemptsMade: job?.attemptsMade }, 'Job attempt failed');
  });
  workers.push(worker);
  return worker;
};

// Readiness: true/false when Redis is configured, null when it is not (local dev without Redis).
export const pingRedis = async (): Promise<boolean | null> => {
  if (!isQueueConfigured()) return null;
  try {
    return (await withTimeout(sharedConnection().ping(), PING_TIMEOUT_MS, 'Redis ping timed out')) === 'PONG';
  } catch (err) {
    logger.warn({ err }, 'Redis ping failed');
    return false;
  }
};

// Workers first (they finish active jobs, which use Prisma), then queues, then connections.
export const closeQueues = async (): Promise<void> => {
  await Promise.all(workers.splice(0).map((w) => w.close()));
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
  await Promise.all(connections.splice(0).map((c) => c.quit().catch(() => c.disconnect())));
  shared = null;
};
