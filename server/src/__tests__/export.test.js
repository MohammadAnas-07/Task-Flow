const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const { signToken } = require('../lib/token');
const fs = require('fs');
const path = require('path');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn().mockResolvedValue({ tokenVersion: 0 }) },
  exportJob: { findFirst: jest.fn() },
  projectMember: { findFirst: jest.fn() },
}));

const prisma = require('../lib/prisma');
const exportRoutes = require('../routes/export.routes');
const { EXPORTS_DIR } = require('../services/export.service');

describe('GET /api/exports/download/:fileName authorization', () => {
  const JWT_SECRET = 'test_jwt_secret';
  const fileName = 'export_project-1_csv_1234567890_test-token.csv';
  const filePath = path.join(EXPORTS_DIR, fileName);
  let app;

  const makeToken = (userId) =>
    signToken({ id: userId });

  beforeAll(() => {
    process.env.JWT_SECRET = JWT_SECRET;
    fs.writeFileSync(filePath, 'id,title\n1,Test Task');

    app = express();
    app.use(cookieParser());
    app.use('/api/exports', exportRoutes);
  });

  afterAll(() => {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test('rejects with 403 when an authenticated user who is not a project member requests another project\'s export', async () => {
    prisma.exportJob.findFirst.mockResolvedValue({
      id: 'job-1',
      fileName,
      projectId: 'project-1',
      userId: 'owner-user',
    });
    prisma.projectMember.findFirst.mockResolvedValue(null);

    const res = await request(app)
      .get(`/api/exports/download/${fileName}`)
      .set('Cookie', [`token=${makeToken('intruder-user')}`]);

    expect(res.status).toBe(403);
    expect(prisma.projectMember.findFirst).toHaveBeenCalledWith({
      where: { userId: 'intruder-user', projectId: 'project-1' },
    });
  });

  test('allows the export job owner to download with 200', async () => {
    prisma.exportJob.findFirst.mockResolvedValue({
      id: 'job-1',
      fileName,
      projectId: 'project-1',
      userId: 'owner-user',
    });

    const res = await request(app)
      .get(`/api/exports/download/${fileName}`)
      .set('Cookie', [`token=${makeToken('owner-user')}`]);

    expect(res.status).toBe(200);
    expect(prisma.projectMember.findFirst).not.toHaveBeenCalled();
  });

  test('allows a project member (non-owner) to download with 200', async () => {
    prisma.exportJob.findFirst.mockResolvedValue({
      id: 'job-1',
      fileName,
      projectId: 'project-1',
      userId: 'owner-user',
    });
    prisma.projectMember.findFirst.mockResolvedValue({
      id: 'member-1',
      userId: 'teammate-user',
      projectId: 'project-1',
    });

    const res = await request(app)
      .get(`/api/exports/download/${fileName}`)
      .set('Cookie', [`token=${makeToken('teammate-user')}`]);

    expect(res.status).toBe(200);
  });

  test('rejects with 401 when no auth token is provided', async () => {
    const res = await request(app).get(`/api/exports/download/${fileName}`);
    expect(res.status).toBe(401);
    expect(prisma.exportJob.findFirst).not.toHaveBeenCalled();
  });
});
