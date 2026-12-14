const request = require('supertest');
const { signToken } = require('../lib/token');

jest.mock('../lib/prisma', () => {
  const model = () => ({
    findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(),
  });
  return {
    user: model(), project: model(), projectMember: model(), task: model(), comment: model(),
    savedView: model(), integration: model(), exportJob: model(), notification: model(), activity: model(),
  };
});

const prisma = require('../lib/prisma');
const { app } = require('../index');

const ORIGIN = process.env.CLIENT_URL;
const cookie = `token=${signToken({ id: 'u-val', tokenVersion: 0 })}`;

let ipSeq = 0;
const ip = () => `10.88.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const send = (method, url, body) =>
  request(app)[method](url).set('Origin', ORIGIN).set('Cookie', cookie).set('X-Forwarded-For', ip()).send(body);
const get = (url) => request(app).get(url).set('Cookie', cookie).set('X-Forwarded-For', ip());

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({ tokenVersion: 0 });
  prisma.project.findUnique.mockResolvedValue({ id: 'p1', ownerId: 'u-val' }); // owner passes requireRole
});

const T = '/api/projects/p1/tasks';
const long = (n) => 'x'.repeat(n);

describe('task body validation (A5, C2)', () => {
  it.each([
    ['title too long', { title: long(201) }],
    ['title not a string', { title: { $ne: 1 } }],
    ['order negative', { title: 'Valid', order: -1 }],
    ['order fractional', { title: 'Valid', order: 1.5 }],
    ['order NaN string', { title: 'Valid', order: 'NaN' }],
    ['order huge', { title: 'Valid', order: 1e12 }],
    ['description too long', { title: 'Valid', description: long(1001) }],
    ['too many tags', { title: 'Valid', tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['tag too long', { title: 'Valid', tags: [long(51)] }],
    ['tag not a string', { title: 'Valid', tags: [{}] }],
    ['bad due date', { title: 'Valid', dueDate: 'not-a-date' }],
    ['assignee not a string', { title: 'Valid', assigneeId: ['a'] }],
  ])('create rejects %s', async (_n, body) => {
    const res = await send('post', T, body);
    expect(res.status).toBe(400);
    expect(prisma.task.create).not.toHaveBeenCalled();
  });

  it.each([
    ['order negative', { order: -1 }],
    ['status unknown', { status: 'ARCHIVED' }],
    ['priority unknown', { priority: 'URGENT' }],
  ])('update rejects %s', async (_n, body) => {
    const res = await send('put', `${T}/t1`, body);
    expect(res.status).toBe(400);
    expect(prisma.task.update).not.toHaveBeenCalled();
  });

  it('accepts the payload the task modal sends', async () => {
    const res = await send('post', T, {
      title: 'Write report', priority: 'MEDIUM', status: 'TODO', assigneeId: null, dueDate: null, tags: ['ops', 'q4'],
    });
    expect(res.status).not.toBe(400);
  });

  it('accepts the payload a Kanban drag sends', async () => {
    const res = await send('put', `${T}/t1`, { status: 'DONE', order: 3 });
    expect(res.status).not.toBe(400);
  });
});

describe('query validation (B20, C7 length caps)', () => {
  it.each([
    `${T}?dueDateStart=garbage`,
    `${T}?sortBy=password`,
    `${T}?status=ARCHIVED`,
    `${T}?tag=${long(51)}`,
    `/api/search?q=${long(101)}`,
    '/api/dashboard/tasks?status=ARCHIVED',
  ])('rejects %s', async (url) => {
    const res = await get(url);
    expect(res.status).toBe(400);
  });

  it('accepts the filters the Kanban filter bar sends', async () => {
    prisma.task.findMany.mockResolvedValue([]);
    const res = await get(`${T}?assigneeId=u2&priority=HIGH&dueDateStart=2026-12-01&dueDateEnd=2026-12-31&sortBy=dueDate&sortOrder=asc`);
    expect(res.status).toBe(200);
  });
});

describe('path params (B20)', () => {
  it.each([`/api/projects/${long(129)}`, "/api/projects/p1'%20OR%201=1"])('rejects %s', async (url) => {
    const res = await get(url);
    expect(res.status).toBe(400);
  });
});

describe('other bodies (B20)', () => {
  it.each([
    ['comment too long', 'post', `${T}/t1/comments`, { content: long(2001) }],
    ['comment not a string', 'post', `${T}/t1/comments`, { content: ['x'] }],
    ['saved view name too long', 'post', '/api/projects/p1/saved-views', { name: long(101), filters: {}, sort: {} }],
    ['saved view filters not an object', 'post', '/api/projects/p1/saved-views', { name: 'Mine', filters: 'x', sort: {} }],
    ['integration events unknown', 'put', '/api/integrations/i1/events', { events: ['DROP_TABLE'] }],
    ['integration events not an array', 'put', '/api/integrations/i1/events', { events: 'TASK_CREATED' }],
    ['AI notes too long', 'post', '/api/ai/meeting-notes', { notes: long(20001) }],
    ['AI notes not a string', 'post', '/api/ai/meeting-notes', { notes: { a: 1 } }],
    ['project name too long', 'post', '/api/projects', { name: long(101) }],
    ['member email too long', 'post', '/api/projects/p1/members', { email: `${long(250)}@x.co` }],
    ['profile name too long', 'put', '/api/auth/profile', { name: long(51) }],
  ])('rejects %s', async (_n, method, url, body) => {
    const res = await send(method, url, body);
    expect(res.status).toBe(400);
  });
});

describe('auth bodies (A11)', () => {
  it('rejects a signup password longer than bcrypt can hash (72 bytes)', async () => {
    const res = await send('post', '/api/auth/signup', { name: 'Ann', email: 'ann@x.co', password: 'é'.repeat(37) });
    expect(res.status).toBe(400);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('rejects an oversized login password before bcrypt runs', async () => {
    const res = await send('post', '/api/auth/login', { email: 'ann@x.co', password: long(1025) });
    expect(res.status).toBe(400);
  });

  it('rejects a non-string email', async () => {
    const res = await send('post', '/api/auth/login', { email: ['a@b.co'], password: 'x' });
    expect(res.status).toBe(400);
  });

  it('rejects an email longer than 254 characters', async () => {
    const res = await send('post', '/api/auth/signup', { name: 'Ann', email: `${long(250)}@x.co`, password: 'password123' });
    expect(res.status).toBe(400);
  });

  it('stores a script-looking name as plain text (React escapes it on render)', async () => {
    prisma.user.findUnique.mockResolvedValue(null); // no existing account
    prisma.user.findMany.mockResolvedValue([]);
    prisma.user.create.mockImplementation(async ({ data }) => ({ id: 'n1', tokenVersion: 0, ...data }));
    const res = await send('post', '/api/auth/signup', { name: '<img src=x onerror=alert(1)>', email: 'xss@x.co', password: 'password123' });
    expect(res.status).toBe(201);
    expect(prisma.user.create.mock.calls[0][0].data.name).toBe('<img src=x onerror=alert(1)>');
  });
});
