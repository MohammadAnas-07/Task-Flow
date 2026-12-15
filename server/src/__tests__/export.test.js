const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const { signToken } = require('../lib/token');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn().mockResolvedValue({ tokenVersion: 0 }) },
  exportJob: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  exportFile: { findUnique: jest.fn() },
  project: { findUnique: jest.fn() },
  projectMember: { findUnique: jest.fn() },
}));
jest.mock('../modules/exports/index.ts', () => ({ enqueueExport: jest.fn() }));

const prisma = require('../lib/prisma');
const { enqueueExport } = require('../modules/exports/index.ts');
const { QueueUnavailableError } = require('../modules/queues/index.ts');
const exportRoutes = require('../routes/export.routes');

const fileName = 'export_project-1_csv_1234567890_test-token.csv';
const job = { id: 'job-1', fileName, projectId: 'project-1', userId: 'creator-user' };
const file = (expiresAt = new Date(Date.now() + 60_000)) => ({ content: Buffer.from('id,title\n1,Test Task'), contentType: 'text/csv', expiresAt });

const cookie = (userId) => [`token=${signToken({ id: userId })}`];

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/exports', exportRoutes);
});

beforeEach(() => {
  jest.clearAllMocks();
  prisma.project.findUnique.mockResolvedValue({ ownerId: 'owner-user' });
  prisma.projectMember.findUnique.mockResolvedValue(null);
});

const download = (userId) => {
  const req = request(app).get(`/api/exports/download/${fileName}`);
  return userId ? req.set('Cookie', cookie(userId)) : req;
};

describe('GET /api/exports/download/:fileName', () => {
  test('401 without a token, before any lookup', async () => {
    const res = await download();
    expect(res.status).toBe(401);
    expect(prisma.exportJob.findFirst).not.toHaveBeenCalled();
  });

  test('404 for an unknown file name', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(null);
    expect((await download('owner-user')).status).toBe(404);
  });

  test('403 for a user who is not a project member', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    const res = await download('intruder-user');
    expect(res.status).toBe(403);
    expect(prisma.exportFile.findUnique).not.toHaveBeenCalled();
  });

  test('403 for the export creator after they left the project', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    expect((await download('creator-user')).status).toBe(403);
  });

  test('200 with the stored bytes for a project member', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    prisma.projectMember.findUnique.mockResolvedValue({ role: 'MEMBER' });
    prisma.exportFile.findUnique.mockResolvedValue(file());
    const res = await download('teammate-user');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toContain(`attachment; filename="${fileName}"`);
    expect(res.text).toBe('id,title\n1,Test Task');
    expect(prisma.exportFile.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { exportJobId: 'job-1' } }));
  });

  test('200 for the project owner', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    prisma.exportFile.findUnique.mockResolvedValue(file());
    expect((await download('owner-user')).status).toBe(200);
  });

  test('410 when the file has expired', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    prisma.exportFile.findUnique.mockResolvedValue(file(new Date(Date.now() - 1000)));
    expect((await download('owner-user')).status).toBe(410);
  });

  test('410 when the file was already cleaned up', async () => {
    prisma.exportJob.findFirst.mockResolvedValue(job);
    prisma.exportFile.findUnique.mockResolvedValue(null);
    expect((await download('owner-user')).status).toBe(410);
  });
});

describe('POST /api/exports/projects/:projectId', () => {
  const create = () => request(app).post('/api/exports/projects/project-1').set('Cookie', cookie('owner-user')).send({ format: 'CSV' });

  beforeEach(() => {
    prisma.exportJob.create.mockResolvedValue({ id: 'job-1', status: 'PENDING', format: 'CSV' });
  });

  test('202 and enqueues the job by its id', async () => {
    enqueueExport.mockResolvedValue({});
    const res = await create();
    expect(res.status).toBe(202);
    expect(enqueueExport).toHaveBeenCalledWith('job-1');
  });

  test('503 when the queue is unavailable, and the job is marked FAILED', async () => {
    enqueueExport.mockRejectedValue(new QueueUnavailableError());
    const res = await create();
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/temporarily unavailable/i);
    expect(prisma.exportJob.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'FAILED', error: 'Export queue unavailable' } });
  });
});
