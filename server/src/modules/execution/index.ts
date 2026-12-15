// Execution engine wiring: the step worker and the hourly recovery sweep. No polling: runs move only
// when an event, a queued step or a delayed job arrives; the sweep shares the hourly Neon wake.
import type { Job } from 'bullmq';
import { HOURLY_DB_PATTERN, createWorker, getQueue } from '../queues/index.ts';
import { EXECUTION_QUEUE, processRun, recoverRuns, type RunJob } from './engine.ts';

export { EXECUTION_QUEUE, EXECUTION_LIMITS, processRun, recoverRuns, requestCancel, startRun } from './engine.ts';

export const EXECUTION_RECOVERY_QUEUE = 'workflow-recovery';

export const startExecutionWorkers = async (): Promise<void> => {
  createWorker(EXECUTION_QUEUE, (job: Job<RunJob>) => processRun(job.data));
  createWorker(EXECUTION_RECOVERY_QUEUE, () => recoverRuns());
  await getQueue(EXECUTION_RECOVERY_QUEUE).upsertJobScheduler('workflow-run-recovery-hourly', { pattern: HOURLY_DB_PATTERN });
};
