const request = require('supertest');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const { signToken } = require('../lib/token');

jest.mock('axios');
jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
}));

const axios = require('axios');
const prisma = require('../lib/prisma');

const app = express();
app.set('trust proxy', 1);
app.use(cookieParser());
app.use('/api/auth', require('../routes/auth.routes'));

let users;
// Supports plain equality, Prisma's case-insensitive { equals, mode } filter and OR.
const fieldMatches = (actual, v) => (v && typeof v === 'object'
  ? typeof actual === 'string' && actual.toLowerCase() === v.equals.toLowerCase()
  : actual === v);
const matches = (u, where) => Object.entries(where).every(([k, v]) =>
  (k === 'OR' ? v.some((w) => matches(u, w)) : fieldMatches(u[k], v)));

const googleProfile = (over = {}) => ({ id: 'g-1', email: 'alice@example.com', verified_email: true, name: 'Alice', picture: 'pic', ...over });

const mockGoogle = (profile) => {
  axios.post.mockResolvedValue({ data: { access_token: 'at' } });
  axios.get.mockResolvedValue({ data: profile });
};

const mockGithub = (emails) => {
  axios.post.mockResolvedValue({ data: { access_token: 'at' } });
  axios.get.mockImplementation(async (url) =>
    url.endsWith('/user/emails') ? { data: emails } : { data: { id: 77, login: 'alice', name: 'Alice', avatar_url: 'pic' } });
};

const tokenCookie = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('token=') && !c.startsWith('token=;'));

// Each request gets its own client IP so the per-IP OAuth rate limit does not trip across tests.
let ipSeq = 0;
const freshIp = () => `10.77.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

// Starts the login flow and returns the callback request with the issued state and browser cookie.
const startFlow = async (provider, { cookie, query = '' } = {}) => {
  let req = request(app).get(`/api/auth/${provider}${query}`).set('X-Forwarded-For', freshIp());
  if (cookie) req = req.set('Cookie', cookie);
  const start = await req;
  const state = new URL(start.headers.location).searchParams.get('state');
  const cookies = (start.headers['set-cookie'] || []).map((c) => c.split(';')[0]);
  if (cookie) cookies.push(cookie);
  return { state, cookies };
};

const callback = (provider, state, cookies = []) =>
  request(app).get(`/api/auth/${provider}/callback?code=c&state=${encodeURIComponent(state || '')}`).set('Cookie', cookies).set('X-Forwarded-For', freshIp());

beforeEach(() => {
  jest.clearAllMocks();
  users = [];
  prisma.user.findUnique.mockImplementation(async ({ where }) => users.find((u) => matches(u, where)) || null);
  prisma.user.findFirst.mockImplementation(async ({ where }) => users.find((u) => matches(u, where)) || null);
  prisma.user.findMany.mockImplementation(async ({ where }) => users.filter((u) => matches(u, where)));
  prisma.user.create.mockImplementation(async ({ data }) => {
    const u = { id: `u${users.length + 1}`, ...data };
    users.push(u);
    return u;
  });
  prisma.user.update.mockImplementation(async ({ where, data }) => Object.assign(users.find((u) => u.id === where.id), data));
});

describe('OAuth login state', () => {
  test('login start issues a state bound to a browser cookie', async () => {
    const { state, cookies } = await startFlow('google');
    expect(state).toBeTruthy();
    expect(cookies.some((c) => c.startsWith('oauth_state='))).toBe(true);
  });

  test('callback without state does not log in', async () => {
    mockGoogle(googleProfile());
    const res = await callback('google', null);
    expect(tokenCookie(res)).toBeUndefined();
    expect(res.headers.location).toContain('error=');
  });

  test('callback with a state from a different browser does not log in', async () => {
    mockGoogle(googleProfile());
    const { state } = await startFlow('google');
    const res = await callback('google', state, []);
    expect(tokenCookie(res)).toBeUndefined();
  });
});

describe('OAuth login account handling', () => {
  test('new user with verified email is created and logged in', async () => {
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeDefined();
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ provider: 'google', providerId: 'g-1' });
  });

  test('provider email is stored normalised and cannot shadow an existing account by case (B23)', async () => {
    mockGoogle(googleProfile({ email: ' Alice@Example.COM ' }));
    let { state, cookies } = await startFlow('google');
    await callback('google', state, cookies);
    expect(users[0].email).toBe('alice@example.com');

    mockGoogle(googleProfile({ id: 'g-2', email: 'ALICE@example.com' }));
    ({ state, cookies } = await startFlow('google'));
    const res = await callback('google', state, cookies);
    expect(res.headers.location).toContain('error=account_exists');
    expect(users).toHaveLength(1);
  });

  test('does not create an account when existing accounts for the email are ambiguous (C20)', async () => {
    users.push({ id: 'd1', email: 'Dup@Example.com', provider: 'email' }, { id: 'd2', email: 'DUP@example.com', provider: 'email' });
    mockGoogle(googleProfile({ id: 'g-9', email: 'dup@example.com' }));
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(res.headers.location).toContain('error=account_exists');
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('unverified Google email is rejected', async () => {
    mockGoogle(googleProfile({ verified_email: false }));
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeUndefined();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('unverified GitHub primary email is rejected', async () => {
    mockGithub([{ email: 'alice@example.com', primary: true, verified: false }, { email: 'other@example.com', primary: false, verified: true }]);
    const { state, cookies } = await startFlow('github');
    const res = await callback('github', state, cookies);
    expect(tokenCookie(res)).toBeUndefined();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  test('existing password account with the same email is not linked or logged in', async () => {
    users.push({ id: 'pw', email: 'alice@example.com', password: 'hash', provider: 'email', providerId: null });
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeUndefined();
    expect(res.headers.location).toContain('error=account_exists');
    expect(users[0]).toMatchObject({ provider: 'email', providerId: null });
  });

  test('returning OAuth user logs in', async () => {
    users.push({ id: 'g', email: 'alice@example.com', provider: 'google', providerId: 'g-1' });
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(jwt.decode(tokenCookie(res).split(';')[0].slice(6)).userId).toBe('g');
  });

  test('account linked under an older provider label still logs in by provider id', async () => {
    users.push({ id: 'legacy', email: 'alice@example.com', provider: 'github', providerId: 'g-1' });
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(jwt.decode(tokenCookie(res).split(';')[0].slice(6)).userId).toBe('legacy');
  });

  test('legacy-linked account with the same provider id but another email is not logged in', async () => {
    users.push({ id: 'legacy', email: 'bob@example.com', provider: 'github', providerId: 'g-1' });
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeDefined();
    expect(jwt.decode(tokenCookie(res).split(';')[0].slice(6)).userId).not.toBe('legacy');
    expect(users.find((u) => u.id === 'legacy')).toMatchObject({ email: 'bob@example.com', provider: 'github' });
  });

  test('legacy-linked account that also has a password is not logged in without it', async () => {
    users.push({ id: 'legacy', email: 'alice@example.com', password: 'hash', provider: 'github', providerId: 'g-1' });
    mockGoogle(googleProfile());
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeUndefined();
    expect(res.headers.location).toContain('error=account_exists');
  });

  test('legacy match is not used when the provider email is unverified', async () => {
    users.push({ id: 'legacy', email: 'alice@example.com', provider: 'github', providerId: 'g-1' });
    mockGoogle(googleProfile({ verified_email: false }));
    const { state, cookies } = await startFlow('google');
    const res = await callback('google', state, cookies);
    expect(tokenCookie(res)).toBeUndefined();
    expect(res.headers.location).toContain('error=email_unverified');
  });

  test('logged-in password user can explicitly link a provider', async () => {
    users.push({ id: 'pw', email: 'alice@example.com', password: 'hash', provider: 'email', providerId: null, tokenVersion: 0 });
    mockGoogle(googleProfile());
    const session = `token=${signToken({ id: 'pw', tokenVersion: 0 })}`;
    const { state, cookies } = await startFlow('google', { cookie: session, query: '?link=1' });
    const res = await callback('google', state, cookies);
    expect(res.headers.location).not.toContain('error=');
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ id: 'pw', provider: 'google', providerId: 'g-1' });
  });

  test('link flow redirects with an error when the session lookup fails', async () => {
    prisma.user.findUnique.mockRejectedValueOnce(new Error('db down'));
    const session = `token=${signToken({ id: 'pw', tokenVersion: 0 })}`;
    const res = await request(app).get('/api/auth/google?link=1').set('X-Forwarded-For', freshIp()).set('Cookie', session);
    expect(res.status).toBe(302);
    expect(res.headers.location).toContain('error=oauth_failed');
  });
});
