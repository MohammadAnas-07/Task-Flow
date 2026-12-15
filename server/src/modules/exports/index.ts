// Export queue wiring. Generation and storage live in services/export.service.js.
import type { Job } from 'bullmq';
import exportService from '../../services/export.service.js';
import logger from '../../lib/logger.js';
import { HOURLY_DB_PATTERN, createWorker, enqueue, getQueue, isFinalAttempt } from '../queues/index.ts';

export { isFinalAttempt };

export const EXPORT_QUEUE = 'exports';
export const CLEANUP_QUEUE = 'export-cleanup';

type ExportJobData = { exportJobId: string };

// jobId = ExportJob id, so a double submit while the job is queued or retained is ignored.
export const enqueueExport = (exportJobId: string) => enqueue(EXPORT_QUEUE, { exportJobId }, { jobId: exportJobId });

export const startExportWorkers = async (): Promise<void> => {
  const worker = createWorker(EXPORT_QUEUE, (job: Job<ExportJobData>) => exportService.processExportJob(job.data.exportJobId));
  // FAILED only after the last attempt, so the status does not flip during retries.
  worker.on('failed', (job, err) => {
    if (!job || !isFinalAttempt(job, err)) return;
    exportService.markExportFailed(job.data.exportJobId).catch((e: unknown) => logger.error({ err: e }, 'Could not mark export failed'));
  });

  // Hourly: drop expired files, then fail exports a lost job left in PENDING/PROCESSING.
  createWorker(CLEANUP_QUEUE, async () => ({
    expired: await exportService.cleanupExpiredExports(),
    stuck: await exportService.failStuckExports(),
  }));
  await getQueue(CLEANUP_QUEUE).upsertJobScheduler('export-cleanup-hourly', { pattern: HOURLY_DB_PATTERN });
};
