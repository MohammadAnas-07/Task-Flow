const fs = require('fs');
const path = require('path');

jest.mock('../lib/prisma', () => ({
  exportJob: { findUnique: jest.fn(), update: jest.fn() },
  task: { findMany: jest.fn() },
}));
jest.mock('../services/notification.service', () => ({ notifyUser: jest.fn().mockResolvedValue({ id: 'n1' }) }));
jest.mock('../lib/socket', () => ({ emitToUser: jest.fn() }));

const prisma = require('../lib/prisma');
const { emitToUser } = require('../lib/socket');
const { processExportJob, EXPORTS_DIR } = require('../services/export.service');

const tasks = [
  { id: 't1', title: 'Write docs', description: 'd', status: 'TODO', priority: 'HIGH', tags: ['a'], dueDate: null, createdAt: new Date(), assignee: { name: 'Alice' }, creator: { name: 'Bob' } },
];

// Runs one export job and resolves with the final status update the service made.
const runJob = (format) => {
  prisma.exportJob.findUnique.mockResolvedValue({ id: 'j1', format, projectId: 'p1', userId: 'u1', project: { name: 'Demo', description: null } });
  prisma.task.findMany.mockResolvedValue(tasks);
  return new Promise((resolve) => {
    prisma.exportJob.update.mockImplementation(async ({ data }) => {
      if (data.status === 'COMPLETED' || data.status === 'FAILED') resolve(data);
      return { id: 'j1', ...data };
    });
    processExportJob('j1');
  });
};

const created = [];
afterAll(() => created.forEach((f) => fs.rmSync(path.join(EXPORTS_DIR, f), { force: true })));

describe('export service', () => {
  test.each([['CSV', 'Task ID'], ['PDF', '%PDF']])('%s export completes and writes a file', async (format, header) => {
    const data = await runJob(format);
    expect(data.error).toBeUndefined();
    expect(data.status).toBe('COMPLETED');
    created.push(data.fileName);
    const content = fs.readFileSync(path.join(EXPORTS_DIR, data.fileName), 'latin1');
    expect(content.startsWith(header) || content.includes(header)).toBe(true);
    await new Promise((r) => setTimeout(r, 50)); // notify + emit run after the status update
    expect(emitToUser).toHaveBeenCalledWith('u1', 'export_ready', expect.any(Object));
  });
});
