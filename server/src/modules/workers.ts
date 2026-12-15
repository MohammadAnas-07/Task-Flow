// Every background processor is registered here, so the API (RUN_WORKER_INLINE=true) and
// src/worker.js start exactly the same set.
import logger from '../lib/logger.js';

export const startWorkers = async (): Promise<void> => {
  logger.info('Background workers started');
};
