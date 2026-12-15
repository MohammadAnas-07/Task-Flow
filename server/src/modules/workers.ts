// Every background processor is registered here, so the API (RUN_WORKER_INLINE=true) and
// src/worker.js start exactly the same set.
import logger from '../lib/logger.js';
import { startExportWorkers } from './exports/index.ts';
import { startEventWorkers } from './events/index.ts';
import { startWorkflowWorkers } from './workflows/index.ts';
import { startExecutionWorkers } from './execution/index.ts';

export const startWorkers = async (): Promise<void> => {
  await startExportWorkers();
  await startEventWorkers();
  await startWorkflowWorkers();
  await startExecutionWorkers();
  logger.info('Background workers started');
};
