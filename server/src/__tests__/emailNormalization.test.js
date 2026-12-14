const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcryptjs');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
}));

const prisma = require('../lib/prisma');
const { normalizeEmail } = require('../lib/userLookup');

const app = express();
app.set('trust proxy', 1);
app.use(express.json());
app.use(cookieParser());
app.use('/api/auth', require('../routes/auth.routes'));

let ipSeq = 0;
const post = (url, body) => request(app).post(url).set('X-Forwarded-For', `10.99.0.${++ipSeq}`).send(body);

const PASSWORD = 'correct-horse-battery';
let hash;
beforeAll(async () => { hash = await bcrypt.hash(PASSWORD, 4); });

// Simulated users table keyed by stored email.
let rows;
beforeEach(() => {
  jest.clearAllMocks();
  rows = {};
  prisma.user.findUnique.mockImplementation(async ({ where }) => rows[where.email] || null);
  prisma.user.findMany.mockImplementation(async ({ where }) => Object.values(rows).filter((u) =>
    where.OR.some((c) => (typeof c.email === 'string'
      ? u.email === c.email
      : u.email.toLowerCase() === c.email.equals.toLowerCase()))));
  prisma.user.create.mockImplementation(async ({ data }) => ({ id: 'new', tokenVersion: 0, ...data }));
  prisma.user.update.mockImplementation(async ({ data }) => data);
});

const addUser = (email) => { rows[email] = { id: `id-${email}`, email, password: hash, tokenVersion: 0 }; };

describe('email normalisation (C20)', () => {
  it('normalizeEmail trims, applies NFKC and lowercases', () => {
    expect(normalizeEmail('  Ann.Lee+work@Example.COM ')).toBe('ann.lee+work@example.com');
    expect(normalizeEmail('ａｎｎ@ｅｘａｍｐｌｅ.com')).toBe('ann@example.com'); // fullwidth letters
  });

  it('signup stores the normalised email', async () => {
    const res = await post('/api/auth/signup', { name: 'Ann', email: ' Ann@Example.COM ', password: PASSWORD });
    expect(res.status).toBe(201);
    expect(prisma.user.create.mock.calls[0][0].data.email).toBe('ann@example.com');
  });

  it('signup with fullwidth or upper-case lookalikes collides with the existing account', async () => {
    addUser('ann@example.com');
    const res = await post('/api/auth/signup', { name: 'Ann', email: 'ＡＮＮ@example.com', password: PASSWORD });
    expect(res.status).toBe(409);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('login works whatever the case or width the user types', async () => {
    addUser('ann@example.com');
    expect((await post('/api/auth/login', { email: 'ANN@Example.com', password: PASSWORD })).status).toBe(200);
    expect((await post('/api/auth/login', { email: 'ａｎｎ@example.com', password: PASSWORD })).status).toBe(200);
  });

  it('existing account stored in the old Gmail-stripped form still logs in', async () => {
    addUser('johnsmith@gmail.com'); // pre-normalisation signups dropped dots and +tags
    expect((await post('/api/auth/login', { email: 'John.Smith@gmail.com', password: PASSWORD })).status).toBe(200);
  });

  it('existing account stored with mixed case (OAuth) still logs in', async () => {
    addUser('Mixed.Case@Example.com');
    expect((await post('/api/auth/login', { email: 'mixed.case@example.com', password: PASSWORD })).status).toBe(200);
  });

  it('refuses to pick when two existing accounts normalise to the same email', async () => {
    addUser('Dup@Example.com');
    addUser('DUP@example.com');
    const res = await post('/api/auth/login', { email: 'dup@example.com', password: PASSWORD });
    expect(res.status).toBe(401);
  });

  it('signup does not create a third account when existing accounts are ambiguous', async () => {
    addUser('Dup@Example.com');
    addUser('DUP@example.com');
    const res = await post('/api/auth/signup', { name: 'Dup', email: 'dup@example.com', password: PASSWORD });
    expect(res.status).toBe(409);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });
});
