const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const { signToken } = require('../lib/token');
const fs = require('fs');
const path = require('path');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn().mockResolvedValue({ tokenVersion: 0 }) },
  project: { findUnique: jest.fn() },
  projectMember: { findUnique: jest.fn(), findFirst: jest.fn() },
  task: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  exportJob: { create: jest.fn(), findFirst: jest.fn() },
  integration: { create: jest.fn(), findMany: jest.fn() },
  savedView: { findMany: jest.fn(), create: jest.fn() },
  comment: { findMany: jest.fn() },
}));
jest.mock('../services/slack.service', () => ({
  exchangeSlackCode: jest.fn(),
  sendSlackEventNotification: jest.fn(),
}));
jest.mock('../services/googleCalendar.service', () => ({
  getGoogleCalendarAuthUrl: jest.fn((state) => `https://calendar.example/auth?state=${encodeURIComponent(state)}`),
  exchangeGoogleCalendarCode: jest.fn(),
  syncTaskToGoogleCalendar: jest.fn(),
  removeGoogleCalendarTaskEvent: jest.fn(),
}));
jest.mock('../services/notification.service', () => ({
  notifyUser: jest.fn(),
  logActivity: jest.fn(),
}));
jest.mock('../services/export.service', () => ({
  ...jest.requireActual('../services/export.service'),
  processExportJob: jest.fn(),
}));

const prisma = require('../lib/prisma');
const { exchangeSlackCode } = require('../services/slack.service');
const { exchangeGoogleCalendarCode } = require('../services/googleCalendar.service');
const { EXPORTS_DIR } = require('../services/export.service');

// Project p1: "owner" owns it, "member" is a member, "outsider" has no relation.
let members;
const auth = (userId) => `token=${signToken({ id: userId })}`;

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use('/api/projects/:projectId/tasks', require('../routes/task.routes'));
app.use('/api/projects/:projectId/saved-views', require('../routes/savedView.routes'));
app.use('/api/projects/:projectId/tasks/:taskId/comments', require('../routes/comment.routes'));
app.use('/api/integrations', require('../routes/integration.routes'));
app.use('/api/exports', require('../routes/export.routes'));

beforeEach(() => {
  jest.clearAllMocks();
  members = { owner: 'ADMIN', member: 'MEMBER' };
  prisma.project.findUnique.mockImplementation(async ({ where }) => (where.id === 'p1' ? { ownerId: 'owner' } : null));
  prisma.projectMember.findUnique.mockImplementation(async ({ where }) => {
    const { userId, projectId } = where.userId_projectId;
    return projectId === 'p1' && members[userId] ? { userId, projectId, role: members[userId] } : null;
  });
  prisma.exportJob.create.mockResolvedValue({ id: 'job-1' });
  prisma.integration.create.mockResolvedValue({ id: 'int-1' });
  prisma.savedView.findMany.mockResolvedValue([]);
  prisma.savedView.create.mockResolvedValue({ id: 'view-1' });
  prisma.task.findFirst.mockResolvedValue({ id: 't1', projectId: 'p1', assigneeId: null, order: 0 });
  prisma.task.update.mockImplementation(async ({ data }) => ({ id: 't1', projectId: 'p1', ...data }));
  exchangeSlackCode.mockResolvedValue({ accessToken: 'xoxb-test', teamName: 'Team' });
  exchangeGoogleCalendarCode.mockResolvedValue({ access_token: 'access', refresh_token: 'refresh' });
});

describe('exports', () => {
  test('non-member cannot create an export for a project', async () => {
    const res = await request(app).post('/api/exports/projects/p1').set('Cookie', auth('outsider')).send({ format: 'CSV' });
    expect(res.status).toBe(403);
    expect(prisma.exportJob.create).not.toHaveBeenCalled();
  });

  test('member can create an export', async () => {
    const res = await request(app).post('/api/exports/projects/p1').set('Cookie', auth('member')).send({ format: 'CSV' });
    expect(res.status).toBe(202);
  });
});

describe('saved views', () => {
  test('non-member cannot list or create saved views on a project', async () => {
    const list = await request(app).get('/api/projects/p1/saved-views').set('Cookie', auth('outsider'));
    expect(list.status).toBe(403);
    const create = await request(app).post('/api/projects/p1/saved-views').set('Cookie', auth('outsider')).send({ name: 'v' });
    expect(create.status).toBe(403);
    expect(prisma.savedView.create).not.toHaveBeenCalled();
  });

  test('member can list saved views', async () => {
    const res = await request(app).get('/api/projects/p1/saved-views').set('Cookie', auth('member'));
    expect(res.status).toBe(200);
  });
});

describe('comments', () => {
  test('listing comments is scoped to a task inside the project in the URL', async () => {
    prisma.comment.findMany.mockResolvedValue([]);
    await request(app).get('/api/projects/p1/tasks/t-other/comments').set('Cookie', auth('member'));
    expect(prisma.comment.findMany.mock.calls[0][0].where).toMatchObject({ taskId: 't-other', task: { projectId: 'p1' } });
  });
});

describe('project roles', () => {
  test('a MEMBER cannot use an ADMIN-only action', async () => {
    const res = await request(app).delete('/api/projects/p1/tasks/t1').set('Cookie', auth('member'));
    expect(res.status).toBe(403);
  });
});

describe('task assignee', () => {
  test('updateTask rejects an assignee who is not a project member', async () => {
    const res = await request(app).put('/api/projects/p1/tasks/t1').set('Cookie', auth('owner')).send({ assigneeId: 'outsider' });
    expect(res.status).toBe(400);
    expect(prisma.task.update).not.toHaveBeenCalled();
  });

  test('updateTask accepts an assignee who is a project member', async () => {
    const res = await request(app).put('/api/projects/p1/tasks/t1').set('Cookie', auth('owner')).send({ assigneeId: 'member' });
    expect(res.status).toBe(200);
    expect(prisma.task.update).toHaveBeenCalled();
  });
});

describe('integration OAuth', () => {
  const stateFrom = (url) => new URL(url).searchParams.get('state');
  const authorize = async (provider, userId, projectId = 'p1') =>
    request(app).get(`/api/integrations/${provider}/authorize?projectId=${projectId}`).set('Cookie', auth(userId));

  test.each([['slack'], ['google-calendar']])('%s authorize requires project membership', async (provider) => {
    process.env.SLACK_CLIENT_ID = 'slack-id';
    process.env.GOOGLE_CLIENT_ID = 'g-id';
    process.env.GOOGLE_CLIENT_SECRET = 'g-secret';
    const res = await authorize(provider, 'outsider');
    expect(res.status).toBe(403);
  });

  test.each([['slack'], ['google']])('%s callback rejects an unsigned state', async (provider) => {
    const unsigned = encodeURIComponent('not-a-signed-state');
    const res = await request(app).get(`/api/integrations/${provider}/callback?code=c&state=${unsigned}`).set('Cookie', auth('outsider'));
    expect(prisma.integration.create).not.toHaveBeenCalled();
    expect(res.status).toBeGreaterThanOrEqual(300);
  });

  test('callback rejects a missing state', async () => {
    await request(app).get('/api/integrations/slack/callback?code=c').set('Cookie', auth('outsider'));
    expect(prisma.integration.create).not.toHaveBeenCalled();
  });

  test('valid state works once, then cannot be replayed', async () => {
    process.env.SLACK_CLIENT_ID = 'slack-id';
    const state = stateFrom((await authorize('slack', 'member')).body.url);
    const first = await request(app).get(`/api/integrations/slack/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', auth('member'));
    expect(first.headers.location).toContain('integration_success=slack');
    expect(prisma.integration.create).toHaveBeenCalledTimes(1);
    expect(prisma.integration.create.mock.calls[0][0].data).toMatchObject({ projectId: 'p1', userId: 'member' });

    await request(app).get(`/api/integrations/slack/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', auth('member'));
    expect(prisma.integration.create).toHaveBeenCalledTimes(1);
  });

  test('state issued to one user cannot be completed by another', async () => {
    const state = stateFrom((await authorize('google-calendar', 'member')).body.url);
    await request(app).get(`/api/integrations/google/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', auth('outsider'));
    expect(prisma.integration.create).not.toHaveBeenCalled();
  });

  test('callback re-checks membership', async () => {
    const state = stateFrom((await authorize('google-calendar', 'member')).body.url);
    delete members.member;
    await request(app).get(`/api/integrations/google/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', auth('member'));
    expect(prisma.integration.create).not.toHaveBeenCalled();
  });

  test('google calendar happy path stores the integration', async () => {
    const state = stateFrom((await authorize('google-calendar', 'owner')).body.url);
    const res = await request(app).get(`/api/integrations/google/callback?code=c&state=${encodeURIComponent(state)}`).set('Cookie', auth('owner'));
    expect(res.headers.location).toContain('integration_success=google_calendar');
    expect(prisma.integration.create.mock.calls[0][0].data).toMatchObject({ projectId: 'p1', userId: 'owner' });
  });
});

describe('export files', () => {
  test('are not reachable through unauthenticated static serving', async () => {
    const fileName = 'export_static-check.csv';
    const filePath = path.join(EXPORTS_DIR, fileName);
    fs.writeFileSync(filePath, 'id\n1');
    try {
      const { app: realApp } = require('../index');
      const res = await request(realApp).get(`/public/exports/${fileName}`);
      expect(res.status).toBe(404);
    } finally {
      fs.unlinkSync(filePath);
    }
  });
});
