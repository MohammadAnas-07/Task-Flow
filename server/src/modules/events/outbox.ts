// Transactional outbox. Writers call recordEvent() inside the same prisma.$transaction as the change and
// publish() after commit. The dispatcher (index.ts) runs the event's handlers (handlers.ts) once per event id.
//
// Neon scales to zero, so nothing here polls the database on a short timer: publish() sets a Redis flag,
// the minute tick reads only that flag, and the database is queried only when it is set (plus one hourly
// recovery sweep for events a crash left behind).
import type { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import logger from '../../lib/logger.js';
import { enqueue, getQueue, isQueueConfigured, redisConnection } from '../queues/index.ts';

export const DISPATCH_QUEUE = 'outbox-dispatch';
export const PENDING_FLAG = 'outbox:pending';
export const DISPATCH_ATTEMPTS = 5;
export const PUBLISHED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_BATCH = 500;

// Interactive transactions default to maxWait 2s / timeout 5s; a Neon cold start can exceed that.
export const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

// Dates become ISO strings, as in a socket emit. Binary fields (the task's Yjs descriptionState, up to
// hundreds of KB) are dropped: no event consumer reads them and the description syncs over the Yjs channel.
function dropBinary(this: Record<string, unknown>, key: string, value: unknown) {
  return this[key] instanceof Uint8Array ? undefined : value;
}

export const recordEvent = (tx: Prisma.TransactionClient, type: string, aggregateId: string, payload: unknown) =>
  tx.eventOutbox.create({
    data: { type, aggregateId, payload: JSON.parse(JSON.stringify(payload, dropBinary)) },
    select: { id: true },
  });

// jobId = event id: BullMQ ignores a second add while the job is queued or retained.
const jobOptions = (eventId: string) => ({ jobId: eventId, attempts: DISPATCH_ATTEMPTS });

// Set when a publish failed in this process; the minute tick treats it like the Redis flag.
let localPending = false;
let reconnectHooked = false;

// A failed publish could not set the flag either (Redis is down), so set it once Redis is back.
const flagOnReconnect = (): void => {
  if (reconnectHooked) return;
  reconnectHooked = true;
  const conn = redisConnection();
  conn.once('ready', () => {
    reconnectHooked = false;
    conn.set(PENDING_FLAG, '1').catch((err: unknown) => logger.warn({ err }, 'Could not set outbox flag'));
  });
};

// Runs once per event id. A redelivered PUBLISHED or DEAD event is a no-op; handlers skip keys they already ran.
export const dispatchEvent = async (eventId: string): Promise<void> => {
  const event = await prisma.eventOutbox.findUnique({ where: { id: eventId } });
  if (!event || event.status !== 'PENDING') return;
  // Loaded on first dispatch: writers (controllers, workflow executors) import this module for recordEvent
  // and must not pull in every side-effect service, nor the engine the trigger wiring imports (a cycle).
  const { handlers } = await import('./handlers.ts');
  const handle = handlers[event.type];
  if (!handle) throw new Error(`No handler for event type ${event.type}`);
  await handle(event);
  await prisma.eventOutbox.updateMany({
    where: { id: eventId, status: 'PENDING' },
    data: { status: 'PUBLISHED', publishedAt: new Date(), attempts: { increment: 1 }, lastError: null },
  });
};

// After commit. Never awaited by a request and never throws: a failure leaves the row PENDING for the sweeps.
export const publish = (eventId: string): void => {
  if (!isQueueConfigured()) {
    // Local dev and tests without Redis: run the handlers in-process, one attempt.
    dispatchEvent(eventId).catch((err: unknown) => logger.error({ err, eventId }, 'Inline event dispatch failed'));
    return;
  }
  (async () => {
    await redisConnection().set(PENDING_FLAG, '1');
    await enqueue(DISPATCH_QUEUE, { eventId }, jobOptions(eventId));
  })().catch((err: unknown) => {
    localPending = true;
    flagOnReconnect();
    logger.warn({ err, eventId }, 'Event publish failed, left for the sweep');
  });
};

// Queues every PENDING event. Events already queued keep their job (same jobId), so this is safe to repeat.
export const sweepPending = async (): Promise<number> => {
  const rows = await prisma.eventOutbox.findMany({
    where: { status: 'PENDING' },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: SWEEP_BATCH,
  });
  if (rows.length > 0) {
    await getQueue(DISPATCH_QUEUE).addBulk(
      rows.map(({ id }) => ({ name: DISPATCH_QUEUE, data: { eventId: id }, opts: jobOptions(id) }))
    );
    logger.info({ count: rows.length }, 'Outbox sweep queued pending events');
  }
  return rows.length;
};

// Minute tick: reads only Redis. Queries the database only when a write happened since the last tick
// or a publish failed. Returns the number of events queued, or null when the database was not touched.
export const checkPendingFlag = async (): Promise<number | null> => {
  const local = localPending;
  localPending = false;
  let flagged = local;
  try {
    // GETDEL before the query: a write committed during the sweep sets the flag again for the next tick.
    flagged = (await redisConnection().getdel(PENDING_FLAG)) !== null || local;
    return flagged ? await sweepPending() : null;
  } catch (err) {
    if (flagged) localPending = true;
    throw err;
  }
};

export const prunePublished = async (): Promise<number> => {
  const { count } = await prisma.eventOutbox.deleteMany({
    where: { status: 'PUBLISHED', createdAt: { lt: new Date(Date.now() - PUBLISHED_TTL_MS) } },
  });
  if (count > 0) logger.info({ count }, 'Pruned published outbox events');
  return count;
};

// Records a failed attempt; the last one dead-letters the event (status DEAD, kept for inspection).
export const recordFailure = (eventId: string, err: Error, final: boolean) =>
  prisma.eventOutbox.updateMany({
    where: { id: eventId, status: 'PENDING' },
    data: { attempts: { increment: 1 }, lastError: String(err.message).slice(0, 1000), ...(final && { status: 'DEAD' }) },
  });
