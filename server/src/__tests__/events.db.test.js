// Transactional outbox, dispatcher and scheduled jobs against a real Postgres (RUN_DB_TESTS=1);
// the queue blocks also need a real Redis (RUN_REDIS_TESTS=1). Side-effect transports are mocked.
jest.mock('../lib/socket', () => ({ emitToUser: jest.fn(), emitToProject: jest.fn(), emitToTask: jest.fn() }));
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../services/googleCalendar.service', () => ({
  syncTaskToGoogleCalendar: jest.fn(),
  removeGoogleCalendarTaskEvent: jest.fn(),
}));
jest.mock('../services/email.service', () => ({ sendEmail: jest.fn() }));

const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;
const describeDbRedis = process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;

const until = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('Timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 25));
  }
};

const tag = `evt-${Date.now()}`;
let prisma;
let owner;
let member;
let project;
let task;

// The events module reads REDIS_URL per call; without it publish() dispatches inline.
const withoutRedis = async (fn) => {
  const url = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  try {
    return await fn();
  } finally {
    if (url) process.env.REDIS_URL = url;
  }
};

if (process.env.RUN_DB_TESTS === '1') {
  beforeAll(async () => {
    prisma = require('../lib/prisma');
    [owner, member] = await Promise.all(
      ['owner', 'member'].map((n) => prisma.user.create({ data: { name: n, email: `${n}-${tag}@example.test` } }))
    );
    project = await prisma.project.create({
      data: { name: tag, ownerId: owner.id, members: { create: { userId: member.id } } },
    });
    task = await prisma.task.create({ data: { title: 'Ship it', projectId: project.id, creatorId: owner.id, assigneeId: member.id } });
  });

  afterAll(async () => {
    await prisma.eventOutbox.deleteMany({ where: { aggregateId: { startsWith: tag } } });
    await prisma.project.deleteMany({ where: { name: tag } }); // cascades tasks, exports, integrations
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });
}

beforeEach(() => jest.clearAllMocks());

// Writes an outbox row the way the controllers do: inside a transaction, nothing published.
let seq = 0;
const commitEvent = (type, payload) => {
  const { recordEvent } = require('../modules/events/outbox.ts');
  const aggregateId = `${tag}-${++seq}`;
  return prisma.$transaction((tx) => recordEvent(tx, type, aggregateId, payload));
};

const taskPayload = (extra = {}) => ({
  projectId: project.id,
  actorId: owner.id,
  task: { id: task.id, title: 'Ship it', assigneeId: member.id, status: 'TODO' },
  assignedTo: member.id,
  ...extra,
});

const notificationsFor = (userId) => prisma.notification.count({ where: { userId, message: { contains: 'Ship it' } } });

describeDb('outbox write path (real database)', () => {
  it('a rolled-back transaction writes no outbox row', async () => {
    const { recordEvent } = require('../modules/events/outbox.ts');
    const aggregateId = `${tag}-rollback`;
    await expect(
      prisma.$transaction(async (tx) => {
        await recordEvent(tx, 'TASK_CREATED', aggregateId, taskPayload());
        throw new Error('task write failed');
      })
    ).rejects.toThrow('task write failed');
    expect(await prisma.eventOutbox.count({ where: { aggregateId } })).toBe(0);
  });

  it('drops binary fields (Yjs state) from the stored payload', async () => {
    const { id } = await commitEvent('TASK_UPDATED', taskPayload({ task: { id: 't', title: 'x', descriptionState: new Uint8Array([1, 2]) } }));
    const row = await prisma.eventOutbox.findUnique({ where: { id } });
    expect(row.payload.task).toEqual({ id: 't', title: 'x' });
  });

  it('without Redis, publish dispatches inline after commit', async () => {
    const socket = require('../lib/socket');
    const { id } = await commitEvent('TASK_CREATED', taskPayload());
    await withoutRedis(async () => {
      require('../modules/events/outbox.ts').publish(id);
      await until(async () => (await prisma.eventOutbox.findUnique({ where: { id } })).status === 'PUBLISHED');
    });
    expect(socket.emitToProject).toHaveBeenCalledWith(project.id, 'task_created', expect.objectContaining({ task: expect.any(Object) }));
  });
});

describeDb('dispatcher idempotency (real database)', () => {
  it('a duplicate delivery causes no duplicate notification, emit, Slack post or calendar sync', async () => {
    const axios = require('axios');
    const socket = require('../lib/socket');
    const calendar = require('../services/googleCalendar.service');
    const { dispatchEvent } = require('../modules/events/outbox.ts');
    await prisma.integration.create({
      data: { type: 'SLACK', encryptedAccessToken: 'x', webhookUrl: 'https://hooks.slack.test/a', projectId: project.id, userId: owner.id },
    });
    const before = await notificationsFor(member.id);
    const { id } = await commitEvent('TASK_UPDATED', taskPayload({ statusChangedTo: 'DONE', actorId: owner.id }));

    await dispatchEvent(id);
    const row = await prisma.eventOutbox.findUnique({ where: { id } });
    // Redelivery after PUBLISHED, and a redelivery that slipped past the status check (handled keys).
    await dispatchEvent(id);
    await prisma.eventOutbox.update({ where: { id }, data: { status: 'PENDING' } });
    await dispatchEvent(id);

    expect(row.status).toBe('PUBLISHED');
    expect(await notificationsFor(member.id)).toBe(before + 2); // assigned + status changed, once each
    expect(socket.emitToUser).toHaveBeenCalledTimes(2);
    expect(socket.emitToProject).toHaveBeenCalledTimes(1);
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(calendar.syncTaskToGoogleCalendar).toHaveBeenCalledTimes(0); // no due date, nothing to sync
    await prisma.integration.deleteMany({ where: { projectId: project.id } });
  });

  it('a retry after a partial failure skips the handlers that already ran', async () => {
    const axios = require('axios');
    const socket = require('../lib/socket');
    const { dispatchEvent } = require('../modules/events/outbox.ts');
    await prisma.integration.createMany({
      data: ['a', 'b'].map((c) => ({
        type: 'SLACK', encryptedAccessToken: 'x', webhookUrl: `https://hooks.slack.test/${c}`, projectId: project.id, userId: owner.id,
      })),
    });
    const { id } = await commitEvent('TASK_CREATED', taskPayload({ assignedTo: null }));
    axios.post.mockImplementation(async (url) => {
      if (url.endsWith('/b')) throw new Error('slack 500');
    });

    await expect(dispatchEvent(id)).rejects.toThrow('slack 500');
    expect((await prisma.eventOutbox.findUnique({ where: { id } })).status).toBe('PENDING');

    axios.post.mockReset();
    await dispatchEvent(id);
    expect(axios.post).toHaveBeenCalledTimes(1);
    expect(axios.post.mock.calls[0][0]).toBe('https://hooks.slack.test/b');
    expect(socket.emitToProject).toHaveBeenCalledTimes(1);
    expect((await prisma.eventOutbox.findUnique({ where: { id } })).status).toBe('PUBLISHED');
    await prisma.integration.deleteMany({ where: { projectId: project.id } });
  });

  it('a late TASK_CREATED for a task deleted since emits nothing (no ghost card)', async () => {
    const socket = require('../lib/socket');
    const { dispatchEvent } = require('../modules/events/outbox.ts');
    const { id } = await commitEvent('TASK_CREATED', taskPayload({ task: { id: 'deleted-since', title: 'Ship it', assigneeId: member.id } }));
    await dispatchEvent(id);
    expect(socket.emitToProject).not.toHaveBeenCalled();
    expect(socket.emitToUser).not.toHaveBeenCalled();
    expect((await prisma.eventOutbox.findUnique({ where: { id } })).status).toBe('PUBLISHED');
  });

  it('emits the task as it is now, not the snapshot in the event', async () => {
    const socket = require('../lib/socket');
    const { dispatchEvent } = require('../modules/events/outbox.ts');
    const { id } = await commitEvent('TASK_UPDATED', taskPayload({ assignedTo: null, task: { ...taskPayload().task, status: 'IN_PROGRESS' } }));
    await prisma.task.update({ where: { id: task.id }, data: { status: 'DONE' } });
    await dispatchEvent(id);
    const [, event, body] = socket.emitToProject.mock.calls[0];
    expect(event).toBe('task_updated');
    expect(body.task.status).toBe('DONE');
    expect(body.task).not.toHaveProperty('descriptionState');
    await prisma.task.update({ where: { id: task.id }, data: { status: 'TODO' } });
  });

  it('TASK_DELETED removes the calendar event from the payload (the task row is gone)', async () => {
    const calendar = require('../services/googleCalendar.service');
    const socket = require('../lib/socket');
    const { dispatchEvent } = require('../modules/events/outbox.ts');
    const task = { id: 'gone', title: 'Old', googleCalendarEventId: 'gcal-1' };
    const { id } = await commitEvent('TASK_DELETED', { projectId: project.id, actorId: owner.id, taskId: 'gone', task });
    await dispatchEvent(id);
    expect(calendar.removeGoogleCalendarTaskEvent).toHaveBeenCalledWith(task, project.id, owner.id);
    expect(socket.emitToProject).toHaveBeenCalledWith(project.id, 'task_deleted', { taskId: 'gone' });
  });

  it('prunes published rows older than 7 days only', async () => {
    const { prunePublished } = require('../modules/events/outbox.ts');
    const old = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    const [a, b, c] = await Promise.all([
      commitEvent('TASK_CREATED', {}), commitEvent('TASK_CREATED', {}), commitEvent('TASK_CREATED', {}),
    ]);
    await prisma.eventOutbox.update({ where: { id: a.id }, data: { status: 'PUBLISHED', createdAt: old } });
    await prisma.eventOutbox.update({ where: { id: b.id }, data: { status: 'PUBLISHED' } });
    await prisma.eventOutbox.update({ where: { id: c.id }, data: { status: 'DEAD', createdAt: old } });
    await prunePublished();
    const left = await prisma.eventOutbox.findMany({ where: { id: { in: [a.id, b.id, c.id] } }, select: { id: true } });
    expect(left.map((r) => r.id).sort()).toEqual([b.id, c.id].sort());
  });
});

describeDb('scheduled jobs (real database)', () => {
  it('deadline reminders are idempotent across a restart', async () => {
    const socket = require('../lib/socket');
    const task = await prisma.task.create({
      data: { title: `Due ${tag}`, projectId: project.id, creatorId: owner.id, assigneeId: member.id, dueDate: new Date(Date.now() + 2 * 3600 * 1000) },
    });
    const count = () => prisma.notification.count({ where: { userId: member.id, type: 'DEADLINE', message: { contains: `Due ${tag}` } } });

    await require('../services/deadlineCheck.service').checkApproachingDueDates();
    // A restart loads a fresh module (no in-memory state survives).
    await jest.isolateModulesAsync(async () => {
      await require('../services/deadlineCheck.service').checkApproachingDueDates();
    });

    expect(await count()).toBe(1);
    expect(socket.emitToUser).toHaveBeenCalledWith(member.id, 'due_date_approaching', {
      task: expect.objectContaining({ id: task.id }),
    });
  });

  it('marks exports stuck in PENDING/PROCESSING as FAILED once and notifies the owner', async () => {
    const { failStuckExports } = require('../services/export.service');
    const old = new Date(Date.now() - 2 * 3600 * 1000);
    const [stuck, fresh, done] = await Promise.all(
      ['PROCESSING', 'PENDING', 'COMPLETED'].map((status) =>
        prisma.exportJob.create({ data: { format: 'CSV', status, projectId: project.id, userId: owner.id } })
      )
    );
    // An explicit value overrides @updatedAt.
    await prisma.exportJob.updateMany({ where: { id: { in: [stuck.id, done.id] } }, data: { updatedAt: old } });

    expect(await failStuckExports()).toBeGreaterThanOrEqual(1);
    expect(await failStuckExports()).toBe(0);

    const byId = Object.fromEntries(
      (await prisma.exportJob.findMany({ where: { id: { in: [stuck.id, fresh.id, done.id] } } })).map((j) => [j.id, j.status])
    );
    expect(byId).toEqual({ [stuck.id]: 'FAILED', [fresh.id]: 'PENDING', [done.id]: 'COMPLETED' });
    expect(await prisma.notification.count({ where: { userId: owner.id, title: 'Export Failed' } })).toBe(1);
  });
});

describeDbRedis('dispatcher on real Redis + Postgres', () => {
  let queues;
  let outbox;

  beforeAll(async () => {
    queues = require('../modules/queues/index.ts');
    outbox = require('../modules/events/outbox.ts');
    const { startEventWorkers } = require('../modules/events/index.ts');
    await startEventWorkers();
  });

  afterAll(async () => {
    await Promise.all(
      [outbox.DISPATCH_QUEUE, 'outbox-schedule'].map((name) => queues.getQueue(name).obliterate({ force: true }).catch(() => {}))
    );
    await queues.closeQueues();
  });

  const statusOf = async (id) => (await prisma.eventOutbox.findUnique({ where: { id } })).status;

  it('fast path: publish after commit delivers the event', async () => {
    const socket = require('../lib/socket');
    const { id } = await commitEvent('TASK_CREATED', taskPayload({ assignedTo: null }));
    outbox.publish(id);
    await until(async () => (await statusOf(id)) === 'PUBLISHED');
    expect(socket.emitToProject).toHaveBeenCalledTimes(1);
  });

  it('crash between commit and publish: the recovery sweep still delivers the event', async () => {
    const { id } = await commitEvent('TASK_CREATED', taskPayload({ assignedTo: null }));
    // No publish(): the process died right after commit.
    await outbox.sweepPending();
    await until(async () => (await statusOf(id)) === 'PUBLISHED');
  });

  it('the minute tick queries the database only when the pending flag is set', async () => {
    const redis = queues.redisConnection();
    await redis.del(outbox.PENDING_FLAG);
    expect(await outbox.checkPendingFlag()).toBeNull();

    const { id } = await commitEvent('TASK_CREATED', taskPayload({ assignedTo: null }));
    await redis.set(outbox.PENDING_FLAG, '1');
    expect(await outbox.checkPendingFlag()).toBeGreaterThanOrEqual(1);
    expect(await redis.exists(outbox.PENDING_FLAG)).toBe(0);
    await until(async () => (await statusOf(id)) === 'PUBLISHED');
  });

  it('a failing handler retries, then dead-letters with the error recorded', async () => {
    const { id } = await commitEvent('NO_SUCH_EVENT', {});
    await queues.getQueue(outbox.DISPATCH_QUEUE).add(outbox.DISPATCH_QUEUE, { eventId: id }, {
      jobId: id, attempts: 3, backoff: { type: 'fixed', delay: 10 },
    });
    await until(async () => (await statusOf(id)) === 'DEAD');
    const row = await prisma.eventOutbox.findUnique({ where: { id } });
    expect(row.attempts).toBe(3);
    expect(row.lastError).toMatch('No handler for event type NO_SUCH_EVENT');
  });

  it('Redis down: the write commits, publish does not throw, and the event is delivered after recovery', async () => {
    const { id } = await commitEvent('TASK_CREATED', taskPayload({ assignedTo: null }));
    await jest.isolateModulesAsync(async () => {
      const url = process.env.REDIS_URL;
      process.env.REDIS_URL = 'redis://127.0.0.1:1'; // nothing listens here
      try {
        const downQueues = require('../modules/queues/index.ts');
        const downOutbox = require('../modules/events/outbox.ts');
        expect(() => downOutbox.publish(id)).not.toThrow();
        await new Promise((r) => setTimeout(r, 1500));
        // The failed publish is remembered, so this process sweeps once Redis answers again.
        await expect(downOutbox.checkPendingFlag()).rejects.toThrow();
        downQueues.redisConnection().disconnect();
      } finally {
        process.env.REDIS_URL = url;
      }
    });
    expect(await statusOf(id)).toBe('PENDING');
    // Redis is back: the recovery sweep (or the flag tick) delivers it.
    await outbox.sweepPending();
    await until(async () => (await statusOf(id)) === 'PUBLISHED');
  });
});
