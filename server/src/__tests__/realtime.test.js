// Socket limits and multi-instance realtime. The Redis block runs against a real Redis (RUN_REDIS_TESTS=1).
const http = require('http');
// One Yjs copy for all instances: a second copy breaks its constructor checks (and only warns).
const mockY = jest.requireActual('yjs');
jest.mock('yjs', () => mockY);
const Y = mockY;
const { io: Client } = require('socket.io-client');

// One shared "database" for every instance (each isolated registry gets this same object):
// tasks honour the descriptionVersion compare-and-set.
const mockRows = new Map();
const mockPrisma = {
  user: { findUnique: jest.fn(async () => ({ tokenVersion: 0 })) },
  project: { findUnique: jest.fn(async () => ({ ownerId: 'u1' })) },
  projectMember: { findUnique: jest.fn(async () => null) },
  task: {
    findUnique: jest.fn(async ({ where }) => {
      const row = mockRows.get(where.id);
      return row ? { ...row } : null;
    }),
    updateMany: jest.fn(async ({ where, data }) => {
      const row = mockRows.get(where.id);
      if (!row || row.descriptionVersion !== where.descriptionVersion) return { count: 0 };
      Object.assign(row, data, { descriptionVersion: row.descriptionVersion + data.descriptionVersion.increment });
      return { count: 1 };
    }),
  },
};
jest.mock('../lib/prisma', () => mockPrisma);
const { signToken } = require('../lib/token');

const describeRedis = process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;

const addTask = (id, description = '') =>
  mockRows.set(id, { id, projectId: 'p1', description, descriptionState: null, descriptionVersion: 0 });

const storedText = (id) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, mockRows.get(id).descriptionState);
  return doc.getText('description').toString();
};

const waitFor = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

const once = (socket, event) => new Promise((resolve) => socket.once(event, resolve));

// Each instance gets its own module registry, like a separate process (own io, docs map, Redis clients).
const startInstance = async ({ redis = false } = {}) => {
  let m;
  jest.isolateModules(() => {
    m = {
      socket: require('../lib/socket'),
      yjs: require('../lib/yjs'),
      realtime: require('../modules/realtime/index.ts'),
      queues: require('../modules/queues/index.ts'),
      oauthState: require('../lib/oauthState'),
    };
  });
  const server = http.createServer();
  const io = m.socket.initSocket(server, ['http://localhost:5173']);
  if (redis) expect(await m.realtime.attachRedisAdapter(io)).toBe(true);
  io.on('connection', (s) => m.yjs.registerYjsSocketHandlers(io, s));
  await new Promise((r) => server.listen(0, r));
  const clients = [];
  return {
    ...m,
    io,
    connect: async (userId = 'u1') => {
      const c = Client(`http://localhost:${server.address().port}`, {
        auth: { token: signToken({ id: userId }) },
        transports: ['websocket'],
        reconnection: false,
      });
      clients.push(c);
      await once(c, 'connect');
      return c;
    },
    close: async () => {
      clients.forEach((c) => c.close());
      await m.yjs.flushAll();
      io.close();
      await m.queues.closeQueues();
    },
  };
};

// A client-side Yjs doc kept in sync from collab_init / collab_update.
const joinCollab = async (client, taskId) => {
  const doc = new Y.Doc();
  client.on('task:collab_update', (p) => p.taskId === taskId && Y.applyUpdate(doc, new Uint8Array(p.update)));
  const init = once(client, 'task:collab_init');
  client.emit('task:collab_join', { taskId });
  Y.applyUpdate(doc, new Uint8Array((await init).update));
  return doc;
};

const editAndSend = (client, doc, taskId, fn) => {
  const updates = [];
  const onUpdate = (u) => updates.push(u);
  doc.on('update', onUpdate);
  fn(doc.getText('description'));
  doc.off('update', onUpdate);
  updates.forEach((u) => client.emit('task:collab_update', { taskId, update: Array.from(u) }));
};

describe('socket limits and validation', () => {
  let inst;
  beforeAll(async () => {
    delete process.env.REDIS_URL;
    inst = await startInstance();
  });
  afterAll(() => inst.close());
  beforeEach(() => mockRows.clear());

  test('without REDIS_URL the adapter stays in-memory and local emits still arrive', async () => {
    const io = { adapter: jest.fn() };
    expect(await inst.realtime.attachRedisAdapter(io)).toBe(false);
    expect(io.adapter).not.toHaveBeenCalled();

    const c = await inst.connect();
    const got = once(c, 'ping_test');
    inst.socket.emitToUser('u1', 'ping_test', { ok: true });
    expect(await got).toEqual({ ok: true });
  });

  test('an oversized Yjs update is rejected and not applied', async () => {
    addTask('t-big');
    const c = await inst.connect();
    await joinCollab(c, 't-big');
    const err = once(c, 'error');
    c.emit('task:collab_update', { taskId: 't-big', update: new Array(inst.realtime.MAX_YJS_UPDATE_BYTES + 1).fill(0) });
    expect(await err).toEqual({ event: 'task:collab_update', message: 'Invalid payload' });
    expect((await inst.yjs.getOrCreateDoc('t-big')).text.toString()).toBe('');
    expect(c.connected).toBe(true);
  });

  test('a packet over maxHttpBufferSize closes the connection', async () => {
    const c = await inst.connect();
    const closed = once(c, 'disconnect');
    c.emit('task:collab_update', { taskId: 't', update: 'x'.repeat(inst.realtime.MAX_HTTP_BUFFER_SIZE + 1) });
    await closed;
  });

  test.each([
    ['task:presence', undefined],
    ['task:presence', { taskId: 't', isEditing: 'yes' }],
    ['task:presence', { taskId: 't', isEditing: true, cursorPosition: { evil: 1 } }],
    ['task:collab_leave', undefined],
    ['task:collab_update', { taskId: 't', update: [1, 256] }],
    ['task:collab_update', { taskId: 't', update: 'abc' }],
    ['join_project', { $ne: null }],
    ['join_task', 'x'.repeat(65)],
  ])('%s with payload %j is rejected without crashing', async (event, payload) => {
    const c = await inst.connect();
    const err = once(c, 'error');
    if (payload === undefined) c.emit(event);
    else c.emit(event, payload);
    expect(await err).toEqual({ event, message: 'Invalid payload' });
    expect(c.connected).toBe(true);
  });

  test('a socket over the event rate is disconnected', async () => {
    const c = await inst.connect();
    const closed = once(c, 'disconnect');
    for (let i = 0; i < inst.realtime.RATE_BURST + 50; i += 1) c.emit('leave_project', 'p1');
    await closed;
  });

  test('normal typing speed stays under the rate limit', async () => {
    addTask('t-typing');
    const c = await inst.connect();
    const doc = await joinCollab(c, 't-typing');
    for (let i = 0; i < 60; i += 1) {
      editAndSend(c, doc, 't-typing', (text) => text.insert(text.length, 'a'));
      c.emit('task:presence', { taskId: 't-typing', isEditing: true });
    }
    await waitFor(async () => (await inst.yjs.getOrCreateDoc('t-typing')).text.length === 60);
    expect(c.connected).toBe(true);
  });
});

describe('Yjs persistence across instances', () => {
  let a;
  let b;
  beforeAll(async () => {
    delete process.env.REDIS_URL;
    a = await startInstance();
    b = await startInstance();
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });
  beforeEach(() => mockRows.clear());

  test('a stale instance cannot overwrite a newer saved state', async () => {
    addTask('t-stale', 'base');
    const docA = await a.yjs.getOrCreateDoc('t-stale');
    const docB = await b.yjs.getOrCreateDoc('t-stale');
    // Both instances build on the one seeded history.
    expect(docA.text.toString()).toBe('base');
    expect(docB.text.toString()).toBe('base');

    docA.text.insert(4, ' from A');
    await a.yjs.flushImmediate('t-stale');
    expect(storedText('t-stale')).toBe('base from A');

    // B never saw A's edit: its save merges the stored state instead of replacing it.
    docB.text.insert(0, 'B: ');
    await b.yjs.flushImmediate('t-stale');
    expect(storedText('t-stale')).toBe('B: base from A');
    expect(mockRows.get('t-stale').description).toBe('B: base from A');
    expect(docB.text.toString()).toBe('B: base from A');

    // A save with no new edits from the stale side also keeps the newer state.
    docA.text.insert(docA.text.length, '!');
    await a.yjs.flushImmediate('t-stale');
    await b.yjs.flushImmediate('t-stale');
    expect(storedText('t-stale')).toBe('B: base from A!');
  });

  test('a write that loses the compare-and-set race retries on the newer state', async () => {
    addTask('t-race', 'x');
    const docA = await a.yjs.getOrCreateDoc('t-race');
    const docB = await b.yjs.getOrCreateDoc('t-race');
    docA.text.insert(1, 'A');
    docB.text.insert(0, 'B');

    // B's write lands between A's read and A's write.
    const real = mockPrisma.task.updateMany.getMockImplementation();
    mockPrisma.task.updateMany.mockImplementationOnce(async (args) => {
      await b.yjs.flushImmediate('t-race');
      return real(args);
    });
    await a.yjs.flushImmediate('t-race');
    expect(storedText('t-race')).toBe('BxA');
  });

  test('a description changed through the API is adopted on the next load', async () => {
    addTask('t-rest', 'old');
    const doc = await a.yjs.getOrCreateDoc('t-rest');
    doc.text.insert(3, '!');
    await a.yjs.flushAll();
    mockRows.get('t-rest').description = 'edited in the form';
    expect((await b.yjs.getOrCreateDoc('t-rest')).text.toString()).toBe('edited in the form');
  });

  test('two instances adopting the same API change at once do not duplicate the text', async () => {
    addTask('t-adopt', 'old');
    await a.yjs.getOrCreateDoc('t-adopt');
    await a.yjs.flushAll();
    mockRows.get('t-adopt').description = 'new';

    const [docA, docB] = await Promise.all([a.yjs.getOrCreateDoc('t-adopt'), b.yjs.getOrCreateDoc('t-adopt')]);
    await a.yjs.flushImmediate('t-adopt');
    await b.yjs.flushImmediate('t-adopt');
    expect(storedText('t-adopt')).toBe('new');
    expect(docA.text.toString()).toBe('new');
    expect(docB.text.toString()).toBe('new');
  });
});

describeRedis('two instances on one Redis', () => {
  let a;
  let b;
  beforeAll(async () => {
    process.env.REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
    a = await startInstance({ redis: true });
    b = await startInstance({ redis: true });
    await waitFor(async () => (await a.io.of('/').adapter.serverCount()) >= 2);
  });
  afterAll(async () => {
    await a.close();
    await b.close();
  });
  beforeEach(() => mockRows.clear());

  test('a client on A receives events emitted from B', async () => {
    const c = await a.connect();
    c.emit('join_project', 'p1');
    await waitFor(async () => (await b.io.in('project:p1').fetchSockets()).length === 1);

    const project = once(c, 'task_created');
    b.socket.emitToProject('p1', 'task_created', { id: 'x' });
    expect(await project).toEqual({ id: 'x' });

    const user = once(c, 'task_assigned');
    b.socket.emitToUser('u1', 'task_assigned', { id: 'y' });
    expect(await user).toEqual({ id: 'y' });
  });

  test('a collab edit on A reaches the client and the doc on B', async () => {
    addTask('t-collab', 'hello');
    const ca = await a.connect();
    const cb = await b.connect();
    const docA = await joinCollab(ca, 't-collab');
    const docB = await joinCollab(cb, 't-collab');
    expect(docB.getText('description').toString()).toBe('hello');

    editAndSend(ca, docA, 't-collab', (text) => text.insert(5, ' world'));
    await waitFor(() => docB.getText('description').toString() === 'hello world');
    await waitFor(async () => (await b.yjs.getOrCreateDoc('t-collab')).text.toString() === 'hello world');

    // And back: B's edit reaches A without echoing or duplicating.
    editAndSend(cb, docB, 't-collab', (text) => text.insert(0, '> '));
    await waitFor(() => docA.getText('description').toString() === '> hello world');
    await new Promise((r) => setTimeout(r, 200));
    expect(docA.getText('description').toString()).toBe('> hello world');
    expect(docB.getText('description').toString()).toBe('> hello world');
  });

  test('an instance that loads a doc later gets unsaved edits from the others', async () => {
    addTask('t-late', 'v1');
    const ca = await a.connect();
    const docA = await joinCollab(ca, 't-late');
    editAndSend(ca, docA, 't-late', (text) => text.insert(2, ' unsaved'));
    await waitFor(async () => (await a.yjs.getOrCreateDoc('t-late')).text.toString() === 'v1 unsaved');

    const cb = await b.connect();
    const docB = await joinCollab(cb, 't-late');
    expect(docB.getText('description').toString()).toBe('v1 unsaved');
  });

  test('presence lists editors on every instance', async () => {
    addTask('t-presence');
    const ca = await a.connect('u1');
    await joinCollab(ca, 't-presence');
    const cb = await b.connect('u1');
    const seen = new Promise((resolve) => {
      ca.on('task:presence_update', (p) => p.users.length === 2 && resolve(p.users));
    });
    await joinCollab(cb, 't-presence');
    expect((await seen).map((u) => u.userId)).toEqual(['u1', 'u1']);
  });

  test('an OAuth state is single-use across instances', async () => {
    const { state } = a.oauthState.createState('login_google');
    expect(await a.oauthState.consumeState(state, 'login_google')).toBeTruthy();
    expect(await b.oauthState.consumeState(state, 'login_google')).toBeNull();
  });
});

// Nothing listens on port 1: every Redis call fails, like an outage.
describe('Redis down', () => {
  let inst;
  beforeAll(async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1';
    inst = await startInstance();
  });
  afterAll(async () => {
    await inst.close();
    delete process.env.REDIS_URL;
  });

  test('the socket server starts single-instance and local emits still arrive', async () => {
    const io = { adapter: jest.fn() };
    expect(await inst.realtime.attachRedisAdapter(io)).toBe(false);
    expect(io.adapter).not.toHaveBeenCalled();

    const c = await inst.connect();
    const got = once(c, 'ping_test');
    inst.socket.emitToUser('u1', 'ping_test', { ok: true });
    expect(await got).toEqual({ ok: true });
  });

  test('rate limiters fail open to an in-memory count', async () => {
    let app;
    let queues;
    jest.isolateModules(() => {
      queues = require('../modules/queues/index.ts');
      const express = require('express');
      const { rateLimit } = require('express-rate-limit');
      const { FallbackStore } = require('../modules/ratelimit/index.ts');
      app = express();
      app.get('/x', rateLimit({ windowMs: 60_000, limit: 2, store: new FallbackStore('down-test') }), (req, res) => res.send('ok'));
    });
    const request = require('supertest');
    expect((await request(app).get('/x')).status).toBe(200);
    expect((await request(app).get('/x')).status).toBe(200);
    expect((await request(app).get('/x')).status).toBe(429);
    await queues.closeQueues();
  });

  test('the OAuth nonce store fails closed', async () => {
    const { state } = inst.oauthState.createState('login_google');
    await expect(inst.oauthState.consumeState(state, 'login_google')).rejects.toBeInstanceOf(inst.oauthState.OAuthStateUnavailableError);
  });

  test('an OAuth callback answers 503 while the nonce store is down', async () => {
    let app;
    let state;
    let queues;
    jest.isolateModules(() => {
      queues = require('../modules/queues/index.ts');
      const express = require('express');
      state = require('../lib/oauthState').createState('login_google').state;
      app = express();
      app.use('/api/auth', require('../routes/auth.routes'));
    });
    const request = require('supertest');
    const res = await request(app).get(`/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/temporarily unavailable/);
    await queues.closeQueues();
  });
});
