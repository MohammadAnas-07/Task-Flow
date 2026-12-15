// Workflow executors and trigger wiring against real Postgres + Redis (RUN_DB_TESTS=1 and RUN_REDIS_TESTS=1).
// Events are dispatched by calling the dispatcher directly (no dispatch worker), so each test controls
// which events reach the trigger wiring. Slack (axios) and the other side-effect transports are mocked.
jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../lib/socket', () => ({ emitToUser: jest.fn(), emitToProject: jest.fn(), emitToTask: jest.fn() }));
jest.mock('../services/googleCalendar.service', () => ({
  syncTaskToGoogleCalendar: jest.fn(),
  removeGoogleCalendarTaskEvent: jest.fn(),
}));
jest.mock('../services/email.service', () => ({ sendEmail: jest.fn() }));

const describeDbRedis = process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;

const tag = `trig-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WEBHOOK = 'https://hooks.slack.com/services/T000/B000/SECRETxyz123';

let axios;
let prisma;
let repo;
let engine;
let outbox;
let queues;
let logger;
let taskService;
let triggered;
let crypto;
let owner;
let creator;
let projectA;
let projectB;
let slackA;
let slackB;
let worker;

if (process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1') {
  beforeAll(async () => {
    axios = require('axios');
    prisma = require('../lib/prisma');
    logger = require('../lib/logger');
    crypto = require('../lib/crypto');
    repo = require('../modules/workflows/repository.ts');
    engine = require('../modules/execution/engine.ts');
    outbox = require('../modules/events/outbox.ts');
    queues = require('../modules/queues/index.ts');
    taskService = require('../services/task.service');
    triggered = require('../modules/execution/triggered.ts');
    engine.EXECUTION_LIMITS.retryBaseMs = 50;
    owner = await prisma.user.create({ data: { name: 'owner', email: `owner-${tag}@example.test` } });
    creator = await prisma.user.create({ data: { name: 'creator', email: `creator-${tag}@example.test` } });
    [projectA, projectB] = await Promise.all(
      ['A', 'B'].map((n) => prisma.project.create({ data: { name: `${tag}-${n}`, ownerId: owner.id } }))
    );
    await prisma.projectMember.create({ data: { projectId: projectA.id, userId: creator.id, role: 'MEMBER' } });
    // events: DEADLINE only, so the built-in task handlers never post to these channels themselves.
    const slack = (projectId) =>
      prisma.integration.create({
        data: {
          type: 'SLACK',
          projectId,
          userId: owner.id,
          webhookUrl: WEBHOOK,
          encryptedAccessToken: crypto.encryptToken('xoxb-111-222-secrettoken'),
          events: ['DEADLINE'],
        },
      });
    [slackA, slackB] = await Promise.all([slack(projectA.id), slack(projectB.id)]);
    worker = queues.createWorker(engine.EXECUTION_QUEUE, (job) => engine.processRun(job.data));
  });

  afterAll(async () => {
    await worker?.close();
    await Promise.all(
      [engine.EXECUTION_QUEUE, outbox.DISPATCH_QUEUE].map((name) => queues.getQueue(name).obliterate({ force: true }).catch(() => {}))
    );
    await queues.closeQueues();
    await prisma.project.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });
}

beforeEach(() => {
  if (axios) axios.post.mockReset().mockResolvedValue({ status: 200, data: 'ok' });
});
afterEach(async () => {
  jest.restoreAllMocks();
  // Each test's workflows stop listening, so they do not fire on the next test's tasks.
  if (prisma) await prisma.workflow.updateMany({ where: { project: { name: { startsWith: tag } } }, data: { status: 'INACTIVE' } });
});

const def = (nodes, edges, triggerType = 'task.created') => ({ schemaVersion: 1, trigger: { type: triggerType, config: {} }, nodes, edges });
const chain = (...nodes) =>
  def(
    nodes,
    nodes.map((n, i) => ({ source: i === 0 ? 'trigger' : nodes[i - 1].id, target: n.id }))
  );

// An ACTIVE workflow on its first published version.
const activate = async (definition, { projectId = projectA.id, createdById = creator.id, name = 'flow' } = {}) => {
  const workflow = await repo.createWorkflow(projectId, { name, createdById });
  await repo.publishVersion(projectId, workflow.id, { definition, publishedById: createdById });
  await repo.updateWorkflow(projectId, workflow.id, { status: 'ACTIVE' });
  return workflow;
};

// What the task API does: the task and its TASK_CREATED event commit together. Returns the event row.
const humanCreatesTask = async (title, { projectId = projectA.id, priority = 'HIGH' } = {}) => {
  const { eventId } = await prisma.$transaction((tx) =>
    taskService.createTaskInTx(tx, { projectId, actorId: owner.id, data: { title, priority, status: 'TODO' } })
  );
  return prisma.eventOutbox.findUnique({ where: { id: eventId } });
};

const runsOf = (workflowId) =>
  prisma.workflowRun.findMany({ where: { workflowId }, include: { steps: { orderBy: [{ nodeId: 'asc' }, { attempt: 'asc' }] } } });

const waitForRun = async (workflowId, statuses, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const [run] = await runsOf(workflowId);
    if (run && statuses.includes(run.status)) return run;
    if (Date.now() > end) throw new Error(`Run of ${workflowId} stuck in ${run?.status ?? 'nothing'}`);
    await sleep(100);
  }
};

const steps = (run) => run.steps.map((s) => `${s.nodeId}#${s.attempt}:${s.status}`);

describeDbRedis('workflow executors and triggers', () => {
  it('end to end: task.created event -> condition -> Slack message, run SUCCEEDED with step history', async () => {
    const workflow = await activate(
      def(
        [
          { id: 'check', type: 'condition', config: { field: 'task.priority', operator: 'equals', value: 'HIGH' } },
          { id: 'notify', type: 'action.slack.send_message', config: { integrationId: slackA.id, message: '*New:* {{task.title}}' } },
          { id: 'skip', type: 'end', config: {} },
        ],
        [
          { source: 'trigger', target: 'check' },
          { source: 'check', target: 'notify', sourceHandle: 'true' },
          { source: 'check', target: 'skip', sourceHandle: 'false' },
        ]
      )
    );
    const event = await humanCreatesTask('<!channel> ship & <https://x.test|click>');
    await outbox.dispatchEvent(event.id);

    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('SUCCEEDED');
    expect(run.depth).toBe(0);
    expect(steps(run)).toEqual(['check#1:SUCCEEDED', 'notify#1:SUCCEEDED']);
    expect(axios.post).toHaveBeenCalledTimes(1);
    const [url, body] = axios.post.mock.calls[0];
    expect(url).toBe(WEBHOOK);
    // The author's *bold* stays; the task title cannot ping the channel or inject a link.
    expect(body.text).toBe('*New:* &lt;!channel&gt; ship &amp; &lt;https://x.test|click&gt;');
  });

  it('a duplicate event starts one run and creates one task', async () => {
    const workflow = await activate(chain({ id: 'make', type: 'action.task.create', config: { title: 'Follow up: {{task.title}}' } }));
    const event = await humanCreatesTask('dup-source');
    await Promise.all([triggered.startTriggeredRuns(event), triggered.startTriggeredRuns(event)]);
    await triggered.startTriggeredRuns(event);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('SUCCEEDED');
    // A late re-delivery of the finished run's job is a no-op.
    await engine.processRun({ projectId: projectA.id, runId: run.id });

    expect(await runsOf(workflow.id)).toHaveLength(1);
    const made = await prisma.task.findMany({ where: { projectId: projectA.id, title: 'Follow up: dup-source' } });
    expect(made).toHaveLength(1);
    expect(made[0].creatorId).toBe(creator.id);
    const activity = await prisma.activity.findFirst({ where: { projectId: projectA.id, details: { contains: 'Follow up: dup-source' } } });
    expect(activity.details).toBe('Created task "Follow up: dup-source" via workflow "flow"');
    expect(activity.userId).toBe(creator.id);
  });

  it('a task write that commits after its step timed out is rolled back, so the retry makes the only task', async () => {
    const workflow = await activate(chain({ id: 'make', type: 'action.task.create', config: { title: 'slow-{{task.title}}' } }));
    const event = await humanCreatesTask('race');
    const real = taskService.createTaskInTx;
    jest.spyOn(taskService, 'createTaskInTx').mockImplementationOnce(async (...args) => {
      await sleep(400); // past the step timeout, inside the open transaction
      return real(...args);
    });
    const saved = engine.EXECUTION_LIMITS.stepTimeoutMs;
    engine.EXECUTION_LIMITS.stepTimeoutMs = 150;
    try {
      await outbox.dispatchEvent(event.id);
      const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
      expect(run.status).toBe('SUCCEEDED');
      expect(steps(run)).toEqual(['make#1:FAILED', 'make#2:SUCCEEDED']);
    } finally {
      engine.EXECUTION_LIMITS.stepTimeoutMs = saved;
    }
    await sleep(500); // let the slow first attempt finish its (rolled back) transaction
    expect(await prisma.task.count({ where: { projectId: projectA.id, title: 'slow-race' } })).toBe(1);
  });

  it('task.update acts on a task of the same project only', async () => {
    const other = await prisma.task.create({ data: { title: 'foreign', projectId: projectB.id, creatorId: owner.id } });
    const workflow = await activate(
      chain({ id: 'edit', type: 'action.task.update', config: { taskId: other.id, status: 'DONE' } })
    );
    await outbox.dispatchEvent((await humanCreatesTask('update-scope')).id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('FAILED');
    expect(run.steps[0].errorMessage).toBe('Task not found in this project');
    expect((await prisma.task.findUnique({ where: { id: other.id } })).status).toBe('TODO');
  });

  it('task.update changes the triggering task and logs it as the workflow', async () => {
    const workflow = await activate(chain({ id: 'edit', type: 'action.task.update', config: { taskId: '{{task.id}}', status: 'DONE' } }));
    const event = await humanCreatesTask('to-complete');
    await outbox.dispatchEvent(event.id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('SUCCEEDED');
    expect((await prisma.task.findUnique({ where: { id: event.aggregateId } })).status).toBe('DONE');
    const activity = await prisma.activity.findFirst({ where: { projectId: projectA.id, details: { contains: 'to-complete' }, action: 'TASK_COMPLETED' } });
    expect(activity.details).toBe('Updated task "to-complete" via workflow "flow"');
  });

  it('Slack 5xx: the message may have been posted, so the step needs review and is not resent', async () => {
    axios.post.mockRejectedValue(Object.assign(new Error('boom'), { response: { status: 503 } }));
    const workflow = await activate(chain({ id: 'notify', type: 'action.slack.send_message', config: { integrationId: slackA.id, message: 'hi' } }));
    await outbox.dispatchEvent((await humanCreatesTask('slack-5xx')).id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(steps(run)).toEqual(['notify#1:NEEDS_REVIEW']);
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it('refuses a Slack integration from another project and never calls Slack', async () => {
    const workflow = await activate(chain({ id: 'notify', type: 'action.slack.send_message', config: { integrationId: slackB.id, message: 'hi' } }));
    await outbox.dispatchEvent((await humanCreatesTask('cross-project')).id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('FAILED');
    expect(steps(run)).toEqual(['notify#1:FAILED']);
    expect(run.steps[0].errorMessage).toBe('Slack integration not found in this project');
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('marks the step NEEDS_REVIEW when the workflow creator was removed from the project', async () => {
    const leaver = await prisma.user.create({ data: { name: 'leaver', email: `leaver-${tag}@example.test` } });
    await prisma.projectMember.create({ data: { projectId: projectA.id, userId: leaver.id, role: 'ADMIN' } });
    const workflow = await activate(chain({ id: 'make', type: 'action.task.create', config: { title: 'by-leaver' } }), { createdById: leaver.id });
    await prisma.projectMember.deleteMany({ where: { projectId: projectA.id, userId: leaver.id } });

    await outbox.dispatchEvent((await humanCreatesTask('after-removal')).id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('FAILED');
    expect(steps(run)).toEqual(['make#1:NEEDS_REVIEW']);
    expect(run.steps[0].errorMessage).toBe('The workflow creator is no longer a project member');
    expect(await prisma.task.count({ where: { title: 'by-leaver' } })).toBe(0);
  });

  it('never retriggers a workflow from its own action, and stops a chain past depth 3', async () => {
    const self = await activate(chain({ id: 'make', type: 'action.task.create', config: { title: 'loop-{{task.title}}' } }), { name: 'self' });
    await outbox.dispatchEvent((await humanCreatesTask('seed')).id);
    await waitForRun(self.id, ['SUCCEEDED']);
    // The task the workflow made has its own TASK_CREATED event, tagged with the workflow as origin.
    const made = await prisma.task.findFirst({ where: { title: 'loop-seed' } });
    const ownEvent = await prisma.eventOutbox.findFirst({ where: { aggregateId: made.id, type: 'TASK_CREATED' } });
    expect(ownEvent.payload.origin).toEqual(expect.objectContaining({ workflowId: self.id, depth: 0 }));
    await outbox.dispatchEvent(ownEvent.id);
    expect(await runsOf(self.id)).toHaveLength(1);
    expect(await prisma.task.count({ where: { title: 'loop-loop-seed' } })).toBe(0);
    await repo.updateWorkflow(projectA.id, self.id, { status: 'INACTIVE' });

    // Another workflow's event may start this one, one level deeper, up to depth 3.
    const listener = await activate(chain({ id: 'end', type: 'end', config: {} }), { name: 'listener' });
    const fromOther = (depth) => ({ ...ownEvent, id: `${ownEvent.id}-d${depth}`, payload: { ...ownEvent.payload, origin: { runId: 'r', workflowId: 'other', depth } } });
    expect(await triggered.startTriggeredRuns(fromOther(2))).toBe(1);
    const [run] = await runsOf(listener.id);
    expect(run.depth).toBe(3);
    expect(await triggered.startTriggeredRuns(fromOther(3))).toBe(0);
    expect(await runsOf(listener.id)).toHaveLength(1);
    await repo.updateWorkflow(projectA.id, listener.id, { status: 'INACTIVE' });
  });

  it('only starts ACTIVE workflows of the event project', async () => {
    const inB = await activate(chain({ id: 'end', type: 'end', config: {} }), { projectId: projectB.id, createdById: owner.id });
    const draft = await repo.createWorkflow(projectA.id, { name: 'draft', createdById: creator.id });
    await repo.publishVersion(projectA.id, draft.id, { definition: chain({ id: 'end', type: 'end', config: {} }), publishedById: creator.id });
    await outbox.dispatchEvent((await humanCreatesTask('scope-check')).id);
    await sleep(300);
    expect(await runsOf(inB.id)).toHaveLength(0);
    expect(await runsOf(draft.id)).toHaveLength(0);
    await repo.updateWorkflow(projectB.id, inB.id, { status: 'INACTIVE' });
  });

  it('Redis down during the event write: the task commits and the run starts once the event is swept', async () => {
    const workflow = await activate(chain({ id: 'make', type: 'action.task.create', config: { title: 'after-outage' } }));
    const dispatchQueue = queues.getQueue(outbox.DISPATCH_QUEUE);
    jest.spyOn(queues, 'enqueue').mockRejectedValue(new queues.QueueUnavailableError('Redis down'));
    const event = await humanCreatesTask('during-outage');
    outbox.publish(event.id);
    await sleep(200);
    // The write committed, but the event never reached the queue and no run exists.
    expect((await prisma.eventOutbox.findUnique({ where: { id: event.id } })).status).toBe('PENDING');
    expect(await dispatchQueue.getJob(event.id)).toBeUndefined();
    expect(await runsOf(workflow.id)).toHaveLength(0);
    jest.restoreAllMocks();

    // Redis is back: the minute tick sweeps the remembered failure and queues the event.
    expect(await outbox.checkPendingFlag()).toBeGreaterThanOrEqual(1);
    expect(await dispatchQueue.getJob(event.id)).toBeDefined();
    await outbox.dispatchEvent(event.id); // what the dispatch worker does with that job
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(run.status).toBe('SUCCEEDED');
    expect(await prisma.task.count({ where: { projectId: projectA.id, title: 'after-outage' } })).toBe(1);
  });

  it('keeps webhook URLs, tokens and emails out of step summaries, errors and logs', async () => {
    const logged = [];
    for (const level of ['info', 'warn', 'error']) jest.spyOn(logger, level).mockImplementation((...args) => logged.push(args));
    // A network failure whose axios error carries the webhook URL and the bearer token in its config.
    const err = Object.assign(new Error(`connect ECONNREFUSED ${WEBHOOK}`), {
      code: 'ECONNREFUSED',
      config: { url: WEBHOOK, headers: { Authorization: 'Bearer xoxb-111-222-secrettoken' } },
    });
    axios.post.mockRejectedValue(err);
    const workflow = await activate(
      chain({ id: 'notify', type: 'action.slack.send_message', config: { integrationId: slackA.id, message: 'From {{task.title}}' } })
    );
    await outbox.dispatchEvent((await humanCreatesTask('mail me at someone@example.com xoxb-999-888-leak')).id);
    const run = await waitForRun(workflow.id, ['SUCCEEDED', 'FAILED']);
    expect(steps(run)).toEqual(['notify#1:NEEDS_REVIEW']);
    expect(run.steps[0].errorMessage).toContain('Slack did not answer (ECONNREFUSED)');

    // The run context is left out on purpose: it is the whitelisted trigger data templates read (Part A).
    const runs = (await runsOf(workflow.id)).map(({ context, ...rest }) => rest);
    const stored = JSON.stringify(runs) + JSON.stringify(logged);
    for (const secret of ['SECRETxyz123', 'hooks.slack.com', 'xoxb-111', 'xoxb-999', 'someone@example.com']) {
      expect(stored).not.toContain(secret);
    }
  });
});
