jest.mock('../lib/prisma', () => ({
  exportJob: { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  exportFile: { upsert: jest.fn(), deleteMany: jest.fn() },
  task: { findMany: jest.fn() },
  $transaction: jest.fn((ops) => Promise.all(ops)),
}));
jest.mock('../services/notification.service', () => ({ notifyUser: jest.fn().mockResolvedValue({ id: 'n1' }) }));
jest.mock('../lib/socket', () => ({ emitToUser: jest.fn() }));

const prisma = require('../lib/prisma');
const { emitToUser } = require('../lib/socket');
const { notifyUser } = require('../services/notification.service');
const { processExportJob, markExportFailed, cleanupExpiredExports, MAX_EXPORT_BYTES } = require('../services/export.service');

const task = (description = 'd') => ({
  id: 't1', title: 'Write docs', description, status: 'TODO', priority: 'HIGH', tags: ['a'], dueDate: null,
  createdAt: new Date(), assignee: { name: 'Alice' }, creator: { name: 'Bob' },
});

const setup = ({ format = 'CSV', status = 'PENDING', tasks = [task()], completed = 1 } = {}) => {
  prisma.exportJob.findUnique.mockResolvedValue({ id: 'j1', format, status, projectId: 'p1', userId: 'u1', project: { name: 'Demo', description: null } });
  prisma.task.findMany.mockResolvedValue(tasks);
  prisma.exportJob.update.mockImplementation(async ({ data }) => ({ id: 'j1', ...data }));
  prisma.exportJob.updateMany.mockResolvedValue({ count: completed });
  prisma.exportFile.upsert.mockResolvedValue({});
};

beforeEach(() => jest.clearAllMocks());

describe('processExportJob', () => {
  test.each([['CSV', 'Task ID', 'text/csv; charset=utf-8'], ['PDF', '%PDF', 'application/pdf']])('%s export is stored in the DB and the user notified', async (format, header, contentType) => {
    setup({ format });
    await processExportJob('j1');

    const { create } = prisma.exportFile.upsert.mock.calls[0][0];
    expect(Buffer.from(create.content).toString('latin1')).toContain(header);
    expect(create).toMatchObject({ exportJobId: 'j1', ownerId: 'u1', projectId: 'p1', contentType, size: create.content.length });
    expect(create.expiresAt.getTime()).toBeGreaterThan(Date.now());

    const { where, data } = prisma.exportJob.updateMany.mock.calls[0][0];
    expect(where).toEqual({ id: 'j1', status: { not: 'COMPLETED' } });
    expect(data.status).toBe('COMPLETED');
    expect(data.fileUrl).toBe(`/api/exports/download/${data.fileName}`);
    expect(emitToUser).toHaveBeenCalledWith('u1', 'export_ready', expect.objectContaining({ exportJob: expect.objectContaining({ status: 'COMPLETED', fileUrl: data.fileUrl }) }));
  });

  test('a duplicate run of a completed export does nothing', async () => {
    setup({ status: 'COMPLETED' });
    await processExportJob('j1');
    expect(prisma.exportFile.upsert).not.toHaveBeenCalled();
    expect(notifyUser).not.toHaveBeenCalled();
  });

  test('a concurrent duplicate that loses the COMPLETED race does not notify twice', async () => {
    setup({ completed: 0 });
    await processExportJob('j1');
    expect(notifyUser).not.toHaveBeenCalled();
    expect(emitToUser).not.toHaveBeenCalled();
  });

  test('a missing export job is a no-op', async () => {
    prisma.exportJob.findUnique.mockResolvedValue(null);
    await expect(processExportJob('gone')).resolves.toBeUndefined();
  });

  test('an export over the size cap fails without retry and stores nothing', async () => {
    setup({ tasks: [task('x'.repeat(MAX_EXPORT_BYTES + 1))] });
    await expect(processExportJob('j1')).rejects.toMatchObject({ name: 'UnrecoverableError' });
    expect(prisma.exportFile.upsert).not.toHaveBeenCalled();
  });

  test('a generation error propagates so the queue can retry', async () => {
    setup();
    prisma.task.findMany.mockRejectedValue(new Error('db blip'));
    await expect(processExportJob('j1')).rejects.toThrow('db blip');
    expect(prisma.exportJob.updateMany).not.toHaveBeenCalled();
  });
});

test('markExportFailed sets FAILED with a generic message, never over a completed job', async () => {
  prisma.exportJob.updateMany.mockResolvedValue({ count: 1 });
  await markExportFailed('j1');
  expect(prisma.exportJob.updateMany).toHaveBeenCalledWith({
    where: { id: 'j1', status: { not: 'COMPLETED' } },
    data: { status: 'FAILED', error: 'Export failed' },
  });
});

test('cleanupExpiredExports deletes only expired files', async () => {
  prisma.exportFile.deleteMany.mockResolvedValue({ count: 2 });
  await expect(cleanupExpiredExports()).resolves.toBe(2);
  const { where } = prisma.exportFile.deleteMany.mock.calls[0][0];
  expect(where.expiresAt.lt).toBeInstanceOf(Date);
});
