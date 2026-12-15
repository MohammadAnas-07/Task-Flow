/* eslint-disable no-restricted-syntax -- mocks the single reviewed $queryRaw call in routes/health.routes.js */
const request = require('supertest');

jest.mock('../lib/prisma', () => ({ $queryRaw: jest.fn() }));
jest.mock('../modules/queues/index.ts', () => ({ ...jest.requireActual('../modules/queues/index.ts'), pingRedis: jest.fn().mockResolvedValue(null) }));

const prisma = require('../lib/prisma');
const queues = require('../modules/queues/index.ts');
const { app } = require('../index');

describe('GET /api/health', () => {
  it('returns 200 without auth or DB', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(queues.pingRedis).not.toHaveBeenCalled();
  });
});

describe('GET /api/health/ready', () => {
  afterEach(() => prisma.$queryRaw.mockReset());

  it('returns 200 when the DB answers', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ready' });
  });

  it('returns 200 when the DB and Redis answer', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    queues.pingRedis.mockResolvedValueOnce(true);
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(200);
  });

  it('returns 503 when Redis is configured but does not answer', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);
    queues.pingRedis.mockResolvedValueOnce(false);
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
  });

  it('returns 503 with a generic body when the DB errors', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('connect ECONNREFUSED postgres://u:p@host/db'));
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'unavailable' });
  });

  it('returns 503 when the DB hangs past the timeout', async () => {
    prisma.$queryRaw.mockReturnValue(new Promise(() => {}));
    const { READY_TIMEOUT_MS } = require('../routes/health.routes');
    const started = Date.now();
    const res = await request(app).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(Date.now() - started).toBeGreaterThanOrEqual(READY_TIMEOUT_MS - 50);
  }, 10000);

  it('sets an X-Request-Id header on responses', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
});
