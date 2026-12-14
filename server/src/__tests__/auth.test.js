const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
}));

const prisma = require('../lib/prisma');

const buildApp = () => {
  const app = express();
  app.set('trust proxy', 1); // same as production; each test picks its client IP via X-Forwarded-For
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', require('../routes/auth.routes'));
  return app;
};
const app = buildApp();

const PASSWORD = 'correct-horse-battery';
let users;
let ipCounter = 0;
const nextIp = () => `10.0.${Math.floor(++ipCounter / 250)}.${ipCounter % 250}`;

const tokenCookie = (res) =>
  (res.headers['set-cookie'] || []).find((c) => c.startsWith('token=') && !c.startsWith('token=;'));

const login = (email, password, ip = nextIp()) =>
  request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });

beforeAll(async () => {
  users = {};
  users['alice@example.com'] = {
    id: 'u-alice', name: 'Alice', email: 'alice@example.com', provider: 'email',
    password: await bcrypt.hash(PASSWORD, 12), tokenVersion: 0, createdAt: new Date(),
  };
  users['oauth@example.com'] = {
    id: 'u-oauth', name: 'OAuth', email: 'oauth@example.com', provider: 'google',
    password: null, tokenVersion: 0, createdAt: new Date(),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  users['alice@example.com'].tokenVersion = 0;
  const byId = (id) => Object.values(users).find((u) => u.id === id);
  prisma.user.findUnique.mockImplementation(async ({ where }) =>
    (where.email ? users[where.email] : byId(where.id)) || null);
  prisma.user.update.mockImplementation(async ({ where, data }) => {
    const u = byId(where.id);
    if (data.tokenVersion?.increment) u.tokenVersion += data.tokenVersion.increment;
    if (data.password) u.password = data.password;
    if (data.name) u.name = data.name;
    return { ...u };
  });
  prisma.user.findMany.mockResolvedValue([]); // no legacy-form matches
  prisma.user.create.mockImplementation(async ({ data }) => ({ id: 'u-new', tokenVersion: 0, createdAt: new Date(), ...data }));
});

describe('JWT hardening (C8, B7)', () => {
  const secret = () => process.env.JWT_SECRET;
  const me = (token) => request(app).get('/api/auth/me').set('Cookie', `token=${token}`);

  it('accepts the token issued at login', async () => {
    const res = await login('alice@example.com', PASSWORD);
    expect(res.status).toBe(200);
    const cookie = tokenCookie(res).split(';')[0];
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);
  });

  it('rejects a token signed with another HMAC algorithm', async () => {
    const forged = jwt.sign({ userId: 'u-alice', tv: 0 }, secret(), { algorithm: 'HS512', issuer: 'task-flow-api', audience: 'task-flow-web' });
    expect((await me(forged)).status).toBe(401);
  });

  it('rejects an unsigned (alg=none) token', async () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ userId: 'u-alice', tv: 0, iss: 'task-flow-api', aud: 'task-flow-web' })).toString('base64url');
    expect((await me(`${header}.${body}.`)).status).toBe(401);
  });

  it('rejects a token without issuer and audience', async () => {
    const legacy = jwt.sign({ userId: 'u-alice' }, secret(), { expiresIn: '7d' });
    expect((await me(legacy)).status).toBe(401);
  });

  it('rejects a token with the wrong audience', async () => {
    const wrong = jwt.sign({ userId: 'u-alice', tv: 0 }, secret(), { algorithm: 'HS256', issuer: 'task-flow-api', audience: 'someone-else' });
    expect((await me(wrong)).status).toBe(401);
  });

  it('issues a token that lives at most one day', async () => {
    const res = await login('alice@example.com', PASSWORD);
    const token = tokenCookie(res).split(';')[0].slice('token='.length);
    const { iat, exp } = jwt.decode(token);
    expect(exp - iat).toBeLessThanOrEqual(24 * 60 * 60);
    expect(tokenCookie(res)).toMatch(/Max-Age=86400/);
  });

  it('kills old tokens when tokenVersion changes', async () => {
    const res = await login('alice@example.com', PASSWORD);
    const cookie = tokenCookie(res).split(';')[0];
    users['alice@example.com'].tokenVersion = 1;
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('logout bumps tokenVersion so the same token stops working', async () => {
    const res = await login('alice@example.com', PASSWORD);
    const cookie = tokenCookie(res).split(';')[0];
    const out = await request(app).post('/api/auth/logout').set('Cookie', cookie);
    expect(out.status).toBe(200);
    expect(users['alice@example.com'].tokenVersion).toBe(1);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('logout without a valid cookie still succeeds and clears the cookie', async () => {
    const out = await request(app).post('/api/auth/logout').set('Cookie', 'token=garbage');
    expect(out.status).toBe(200);
    expect(out.headers['set-cookie'].join()).toMatch(/token=;/);
  });
});

describe('Session cookie and token exposure (B12)', () => {
  it('sets an httpOnly cookie and never returns the token in the body', async () => {
    const res = await login('alice@example.com', PASSWORD);
    const cookie = tokenCookie(res);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    const token = cookie.split(';')[0].slice('token='.length);
    expect(JSON.stringify(res.body)).not.toContain(token);
    expect(res.body.user.password).toBeUndefined();
    expect(res.body.user.tokenVersion).toBeUndefined();
  });

  it('uses Secure + SameSite=None in production (cross-site client)', () => {
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    jest.isolateModules(() => {
      const { cookieOptions } = require('../controllers/auth.controller');
      expect(cookieOptions).toMatchObject({ httpOnly: true, secure: true, sameSite: 'none' });
    });
    process.env.NODE_ENV = prev;
  });
});

describe('Login enumeration and timing (B21, C14)', () => {
  it('returns the same error for unknown user, OAuth-only user and wrong password', async () => {
    const results = await Promise.all([
      login('nobody@example.com', PASSWORD),
      login('oauth@example.com', PASSWORD),
      login('alice@example.com', 'wrong-password'),
    ]);
    for (const r of results) {
      expect(r.status).toBe(401);
      expect(r.body).toEqual(results[0].body);
    }
  }, 30000); // cost-12 bcryptjs compares are slow when every suite runs in parallel

  it('runs one bcrypt compare even when the user does not exist', async () => {
    const spy = jest.spyOn(bcrypt, 'compare');
    await login('nobody@example.com', PASSWORD);
    await login('oauth@example.com', PASSWORD);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  }, 30000);

  it('locks one account after 5 failures, even from different IPs', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login('target@example.com', 'bad', nextIp())).status).toBe(401);
    }
    expect((await login('target@example.com', 'bad', nextIp())).status).toBe(429);
  }, 30000);

  it('per-account lock does not affect other accounts', async () => {
    for (let i = 0; i < 6; i++) await login('victim2@example.com', 'bad', nextIp());
    expect((await login('alice@example.com', PASSWORD)).status).toBe(200);
  }, 30000);

  it('still throttles a single IP across many accounts', async () => {
    const ip = nextIp();
    let last;
    for (let i = 0; i < 11; i++) last = await login(`spray${i}@example.com`, 'bad', ip);
    expect(last.status).toBe(429);
  }, 30000);
});

describe('Password hashing (B9, B22)', () => {
  it('hashes new passwords with bcrypt cost 12', async () => {
    await request(app).post('/api/auth/signup').set('X-Forwarded-For', nextIp())
      .send({ name: 'Bob', email: 'bob@example.com', password: PASSWORD });
    const { password } = prisma.user.create.mock.calls[0][0].data;
    expect(password).toMatch(/^\$2[aby]\$/);
    expect(bcrypt.getRounds(password)).toBe(12);
  });

  it('rehashes a low-cost hash on successful login', async () => {
    users['alice@example.com'].password = await bcrypt.hash(PASSWORD, 4);
    expect((await login('alice@example.com', PASSWORD)).status).toBe(200);
    expect(bcrypt.getRounds(users['alice@example.com'].password)).toBe(12);
    expect(await bcrypt.compare(PASSWORD, users['alice@example.com'].password)).toBe(true);
  });
});

describe('Mass assignment (A8)', () => {
  it('signup stores only allow-listed fields', async () => {
    await request(app).post('/api/auth/signup').set('X-Forwarded-For', nextIp())
      .send({ name: 'Eve', email: 'eve@example.com', password: PASSWORD, role: 'ADMIN', provider: 'google', providerId: 'x', tokenVersion: -1, isAdmin: true });
    const { data } = prisma.user.create.mock.calls[0][0];
    expect(Object.keys(data).sort()).toEqual(['email', 'name', 'password', 'provider']);
    expect(data.provider).toBe('email');
  });

  it('profile update changes only the name', async () => {
    const res = await login('alice@example.com', PASSWORD);
    const cookie = tokenCookie(res).split(';')[0];
    await request(app).put('/api/auth/profile').set('Cookie', cookie)
      .send({ name: 'Alice B', email: 'evil@example.com', provider: 'github', tokenVersion: 99, password: 'x' });
    const call = prisma.user.update.mock.calls.find(([arg]) => arg.data.name);
    expect(call[0].data).toEqual({ name: 'Alice B' });
  });
});
