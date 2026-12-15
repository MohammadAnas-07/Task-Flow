// Export worker wiring against a real Redis. Skipped unless RUN_REDIS_TESTS=1.
jest.mock('../services/export.service', () => ({
  processExportJob: jest.fn(),
  markExportFailed: jest.fn().mockResolvedValue({ count: 1 }),
  cleanupExpiredExports: jest.fn().mockResolvedValue(0),
}));

const exportService = require('../services/export.service');
const queues = require('../modules/queues/index.ts');
const { startExportWorkers, enqueueExport, isFinalAttempt, EXPORT_QUEUE } = require('../modules/exports/index.ts');

const describeRedis = process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;
const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};
const fast = (id) => ({ jobId: id, backoff: { type: 'fixed', delay: 10 } });

test('isFinalAttempt: last attempt or unrecoverable', () => {
  const job = (attemptsMade) => ({ attemptsMade, opts: { attempts: 3 } });
  expect(isFinalAttempt(job(1), new Error('x'))).toBe(false);
  expect(isFinalAttempt(job(3), new Error('x'))).toBe(true);
  const fatal = Object.assign(new Error('too big'), { name: 'UnrecoverableError' });
  expect(isFinalAttempt(job(1), fatal)).toBe(true);
});

describeRedis('export worker on real Redis', () => {
  beforeAll(async () => {
    process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    await queues.getQueue(EXPORT_QUEUE).obliterate({ force: true });
    await startExportWorkers();
  });
  afterAll(() => queues.closeQueues());
  beforeEach(() => jest.clearAllMocks());

  it('retries a failing export, then succeeds without marking it failed', async () => {
    exportService.processExportJob.mockRejectedValueOnce(new Error('blip')).mockResolvedValueOnce(undefined);
    await queues.enqueue(EXPORT_QUEUE, { exportJobId: 'retry-ok' }, fast('retry-ok'));
    await until(() => exportService.processExportJob.mock.calls.length === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(exportService.markExportFailed).not.toHaveBeenCalled();
  });

  it('marks the export FAILED once, after the last attempt', async () => {
    exportService.processExportJob.mockRejectedValue(new Error('always'));
    await queues.enqueue(EXPORT_QUEUE, { exportJobId: 'exhaust' }, fast('exhaust'));
    await until(() => exportService.markExportFailed.mock.calls.length === 1);
    expect(exportService.processExportJob).toHaveBeenCalledTimes(3);
    expect(exportService.markExportFailed).toHaveBeenCalledWith('exhaust');
  });

  it('a duplicate enqueue of the same export runs it once', async () => {
    exportService.processExportJob.mockResolvedValue(undefined);
    await enqueueExport('dup');
    await enqueueExport('dup');
    await until(() => exportService.processExportJob.mock.calls.length >= 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(exportService.processExportJob).toHaveBeenCalledTimes(1);
  });
});
