const request = require('supertest');
const { signToken } = require('../lib/token');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn() },
  project: { findMany: jest.fn() },
  task: { findMany: jest.fn() },
}));

const prisma = require('../lib/prisma');
const { app } = require('../index');

const CLIENT = process.env.CLIENT_URL; // http://localhost:5173 in tests
const user = { id: 'u-sec', tokenVersion: 0 };
const authCookie = `token=${signToken(user)}`;

let ipCounter = 0;
const nextIp = () => `10.9.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

beforeEach(() => {
  jest.clearAllMocks();
  prisma.user.findUnique.mockResolvedValue({ tokenVersion: 0 });
  prisma.project.findMany.mockResolvedValue([]);
  prisma.task.findMany.mockResolvedValue([]);
});

describe('security headers (helmet)', () => {
  it('sets a strict CSP and hardening headers on API responses', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(res.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('marks API responses private, no-store', async () => {
    const res = await request(app).get('/api/health');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });
});

describe('CORS (B11)', () => {
  it('reflects only the exact client origin with credentials', async () => {
    const res = await request(app).get('/api/health').set('Origin', CLIENT);
    expect(res.headers['access-control-allow-origin']).toBe(CLIENT);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
  });

  it.each(['https://evil.example', `${CLIENT}.evil.example`, 'null'])('gives no CORS grant to %s', async (origin) => {
    const res = await request(app).get('/api/health').set('Origin', origin);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('never answers with a wildcard origin', async () => {
    const res = await request(app).options('/api/auth/login').set('Origin', CLIENT).set('Access-Control-Request-Method', 'POST');
    expect(res.headers['access-control-allow-origin']).not.toBe('*');
  });
});

describe('CSRF origin check (B3)', () => {
  it.each([
    ['foreign Origin', { Origin: 'https://evil.example' }],
    ['look-alike Origin', { Origin: `${CLIENT}.evil.example` }],
    ['null Origin', { Origin: 'null' }],
    ['foreign Referer', { Referer: 'https://evil.example/page' }],
    ['no Origin or Referer', {}],
  ])('blocks a state-changing request with %s', async (_name, headers) => {
    const res = await request(app).post('/api/auth/logout').set(headers).set('Cookie', authCookie);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Forbidden' });
  });

  it.each(['put', 'patch', 'delete'])('also blocks %s', async (method) => {
    const res = await request(app)[method]('/api/projects/p1').set('Origin', 'https://evil.example').set('Cookie', authCookie);
    expect(res.status).toBe(403);
  });

  it('allows the client Origin', async () => {
    const res = await request(app).post('/api/auth/logout').set('Origin', CLIENT);
    expect(res.status).toBe(200);
  });

  it('allows a client Referer when Origin is missing', async () => {
    const res = await request(app).post('/api/auth/logout').set('Referer', `${CLIENT}/dashboard`);
    expect(res.status).toBe(200);
  });

  it('does not check safe methods (OAuth callbacks stay GET + state)', async () => {
    const res = await request(app).get('/api/health').set('Origin', 'https://evil.example');
    expect(res.status).toBe(200);
  });
});

describe('body limits and generic errors (B23)', () => {
  it('rejects an oversized JSON body with 413 and a generic message', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', CLIENT)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ error: 'Payload too large' });
  });

  it('rejects malformed JSON with 400 and no parser detail', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', CLIENT)
      .set('Content-Type', 'application/json')
      .send('{"email": ');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid request body' });
  });
});

describe('prototype pollution keys (C16)', () => {
  it.each([
    '{"__proto__": {"admin": true}, "email": "a@b.co", "password": "x"}',
    '{"email": "a@b.co", "password": "x", "nested": {"constructor": {"prototype": {"admin": true}}}}',
  ])('rejects %s', async (raw) => {
    const res = await request(app).post('/api/auth/login').set('Origin', CLIENT).set('Content-Type', 'application/json').send(raw);
    expect(res.status).toBe(400);
    expect({}.admin).toBeUndefined();
  });

  it('rejects __proto__ in the query string', async () => {
    const res = await request(app).get('/api/search?__proto__=x&q=ab').set('Cookie', authCookie);
    expect(res.status).toBe(400);
  });

  it('rejects nested or repeated query params (no object/array injection into Prisma filters)', async () => {
    // The simple query parser keeps "q[contains]" as a literal key, so q is never an object.
    await request(app).get('/api/search?q[contains]=ab').set('Cookie', authCookie);
    expect(prisma.project.findMany).not.toHaveBeenCalled();
    const repeated = await request(app).get('/api/search?q=ab&q=cd').set('Cookie', authCookie);
    expect(repeated.status).toBe(400);
  });
});

describe('rate limits (B6/O15) and client IP (C11)', () => {
  it('limits search per IP', async () => {
    const ip = nextIp();
    let last;
    for (let i = 0; i < 61; i++) {
      last = await request(app).get('/api/search?q=ab').set('X-Forwarded-For', ip).set('Cookie', authCookie);
    }
    expect(last.status).toBe(429);
    expect(last.body).toEqual({ error: 'Too many requests. Please try again later.' });
  });

  it('keys on the IP the proxy saw, not a spoofed X-Forwarded-For entry', async () => {
    const realIp = nextIp();
    let last;
    for (let i = 0; i < 61; i++) {
      // The client prepends a fake hop each time; Render appends the real one last.
      last = await request(app).get('/api/search?q=ab').set('X-Forwarded-For', `1.2.3.${i}, ${realIp}`).set('Cookie', authCookie);
    }
    expect(last.status).toBe(429);
  });

  it('limits OAuth login starts per IP', async () => {
    const ip = nextIp();
    let last;
    for (let i = 0; i < 21; i++) last = await request(app).get('/api/auth/github').set('X-Forwarded-For', ip);
    expect(last.status).toBe(429);
  });

  it('has a global limit on every API route', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.headers['ratelimit-policy'] || res.headers['ratelimit']).toBeDefined();
  });
});
