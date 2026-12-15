// Event dispatcher wiring: the dispatch worker, the Redis-only flag tick and the hourly database jobs.
//
// Idle cost on Neon: the minute tick reads only Redis. Every job that queries Postgres runs at the same
// HOURLY_DB_PATTERN minute (recovery sweep, deadline reminders, outbox prune, export cleanup), so an idle
// database wakes once per hour. Writes add at most one more wake, at the next minute tick.
import type { Job } from 'bullmq';
import logger from '../../lib/logger.js';
import deadlines from '../../services/deadlineCheck.service.js';
import { HOURLY_DB_PATTERN, createWorker, getQueue, isFinalAttempt } from '../queues/index.ts';
import { DISPATCH_QUEUE, checkPendingFlag, dispatchEvent, prunePublished, recordFailure, sweepPending } from './outbox.ts';

export { recordEvent, publish, TX_OPTIONS } from './outbox.ts';

export const SCHEDULE_QUEUE = 'outbox-schedule';
const FLAG_CHECK_EVERY_MS = 60_000;

type DispatchJobData = { eventId: string };

const scheduled: Record<string, () => Promise<unknown>> = {
  'flag-check': checkPendingFlag,
  'recovery-sweep': sweepPending,
  'deadline-check': deadlines.checkApproachingDueDates,
  'outbox-prune': prunePublished,
};

export const startEventWorkers = async (): Promise<void> => {
  const dispatcher = createWorker(DISPATCH_QUEUE, (job: Job<DispatchJobData>) => dispatchEvent(job.data.eventId));
  // Every failed attempt is recorded on the row; the last one dead-letters it (status DEAD).
  dispatcher.on('failed', (job, err) => {
    if (!job) return;
    recordFailure(job.data.eventId, err, isFinalAttempt(job, err)).catch((e: unknown) =>
      logger.error({ err: e, eventId: job.data.eventId }, 'Could not record event failure')
    );
  });

  createWorker(SCHEDULE_QUEUE, (job: Job) => {
    const run = scheduled[job.name];
    if (!run) throw new Error(`Unknown scheduled job ${job.name}`);
    return run();
  });

  const queue = getQueue(SCHEDULE_QUEUE);
  // Each scheduler id is unique, so restarts and several instances keep exactly one of each.
  await Promise.all([
    queue.upsertJobScheduler('outbox-flag-check', { every: FLAG_CHECK_EVERY_MS }, { name: 'flag-check' }),
    queue.upsertJobScheduler('outbox-recovery-sweep', { pattern: HOURLY_DB_PATTERN }, { name: 'recovery-sweep' }),
    queue.upsertJobScheduler('deadline-check-hourly', { pattern: HOURLY_DB_PATTERN }, { name: 'deadline-check' }),
    // Daily, inside the 03:07 hourly wake.
    queue.upsertJobScheduler('outbox-prune-daily', { pattern: '7 3 * * *' }, { name: 'outbox-prune' }),
  ]);
};
