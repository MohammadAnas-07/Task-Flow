// Workflow module: data access lives in repository.ts; this file wires the retention job.
import prisma from '../../lib/prisma.js';
import logger from '../../lib/logger.js';
import { createWorker, getQueue } from '../queues/index.ts';
import { TERMINAL_RUN_STATUSES } from './repository.ts';

export const WORKFLOW_CLEANUP_QUEUE = 'workflow-cleanup';

// System job across all projects: deletes finished runs past expiresAt (steps and approvals cascade).
// Unfinished runs stay until they finish, so a WAITING approval is never lost to retention.
export const deleteExpiredRuns = async (): Promise<number> => {
  const { count } = await prisma.workflowRun.deleteMany({
    where: { expiresAt: { lt: new Date() }, status: { in: [...TERMINAL_RUN_STATUSES] } },
  });
  if (count > 0) logger.info({ count }, 'Deleted expired workflow runs');
  return count;
};

export const startWorkflowWorkers = async (): Promise<void> => {
  createWorker(WORKFLOW_CLEANUP_QUEUE, () => deleteExpiredRuns());
  // Daily inside the 03:07 hourly DB wake (Neon: no extra compute wake-ups).
  await getQueue(WORKFLOW_CLEANUP_QUEUE).upsertJobScheduler('workflow-run-cleanup-daily', { pattern: '7 3 * * *' });
};
