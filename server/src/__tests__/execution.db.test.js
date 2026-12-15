// Workflow execution engine against real Postgres + Redis (RUN_DB_TESTS=1 and RUN_REDIS_TESTS=1).
// A test worker runs the real processor; "crashes" are simulated by seeding the rows a dead worker leaves
// behind and delivering the job again, which is what BullMQ does after a stall.
const describeDbRedis = process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1' ? describe : describe.skip;

const tag = `exec-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let prisma;
let repo;
let engine;
let executors;
let queues;
let logger;
let owner;
let projectA;
let projectB;
let worker;

const startWorker = () => {
  worker = queues.createWorker(engine.EXECUTION_QUEUE, (job) => engine.processRun(job.data));
  return worker;
};

if (process.env.RUN_DB_TESTS === '1' && process.env.RUN_REDIS_TESTS === '1') {
  beforeAll(async () => {
    prisma = require('../lib/prisma');
    logger = require('../lib/logger');
    repo = require('../modules/workflows/repository.ts');
    engine = require('../modules/execution/engine.ts');
    executors = require('../modules/execution/executors.ts').executors;
    queues = require('../modules/queues/index.ts');
    engine.EXECUTION_LIMITS.retryBaseMs = 50;
    owner = await prisma.user.create({ data: { name: 'owner', email: `owner-${tag}@example.test` } });
    [projectA, projectB] = await Promise.all(
      ['A', 'B'].map((n) => prisma.project.create({ data: { name: `${tag}-${n}`, ownerId: owner.id } }))
    );
    startWorker();
  });

  afterAll(async () => {
    await queues.closeQueues();
    await prisma.project.deleteMany({ where: { name: { startsWith: tag } } });
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });
}

afterEach(() => jest.restoreAllMocks());

const def = (nodes, edges) => ({ schemaVersion: 1, trigger: { type: 'task.created', config: {} }, nodes, edges });
const isHigh = { field: 'task.priority', operator: 'equals', value: 'HIGH' };

// trigger -> check (condition) -true-> done (end); -false-> other (end)
const BRANCH = def(
  [
    { id: 'check', type: 'condition', config: isHigh },
    { id: 'done', type: 'end', config: {} },
    { id: 'other', type: 'end', config: {} },
  ],
  [
    { source: 'trigger', target: 'check' },
    { source: 'check', target: 'done', sourceHandle: 'true' },
    { source: 'check', target: 'other', sourceHandle: 'false' },
  ]
);

// trigger -> wait (flow.delay 1s) -> done (end)
const DELAY = def(
  [
    { id: 'wait', type: 'flow.delay', config: { seconds: 1 } },
    { id: 'done', type: 'end', config: {} },
  ],
  [
    { source: 'trigger', target: 'wait' },
    { source: 'wait', target: 'done' },
  ]
);

const publish = async (definition, projectId = projectA.id) => {
  const workflow = await repo.createWorkflow(projectId, { name: 'flow', createdById: owner.id });
  const version = await repo.publishVersion(projectId, workflow.id, { definition, publishedById: owner.id });
  return { workflow, version };
};

const start = (version, { projectId = projectA.id, key = crypto.randomUUID(), priority = 'HIGH', payload } = {}) =>
  engine.startRun({
    projectId,
    workflowVersionId: version.id,
    idempotencyKey: key,
    context: { task: { id: 't1', title: 'Ship it', priority } },
    triggerPayload: payload ?? { task: { title: 'Ship it' } },
  });

const getRun = (id) => prisma.workflowRun.findUnique({ where: { id }, include: { steps: { orderBy: [{ nodeId: 'asc' }, { attempt: 'asc' }] } } });

const waitForRun = async (id, statuses, timeout = 15_000) => {
  const end = Date.now() + timeout;
  for (;;) {
    const run = await getRun(id);
    if (statuses.includes(run.status)) return run;
    if (Date.now() > end) throw new Error(`Run ${id} stuck in ${run.status}`);
    await sleep(100);
  }
};

const steps = (run) => run.steps.map((s) => `${s.nodeId}#${s.attempt}:${s.status}`);

describeDbRedis('execution engine', () => {
  it('walks the pinned graph, follows the condition handle and succeeds', async () => {
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    const done = await waitForRun(run.id, ['SUCCEEDED', 'FAILED']);
    expect(done.status).toBe('SUCCEEDED');
    expect(steps(done)).toEqual(['check#1:SUCCEEDED', 'done#1:SUCCEEDED']);
    expect(done.steps[0].outputSummary).toEqual({ result: true, handle: 'true' });
    expect(done.startedAt).toBeTruthy();
    expect(done.completedAt).toBeTruthy();

    const low = await start(version, { priority: 'LOW' });
    expect(steps(await waitForRun(low.run.id, ['SUCCEEDED']))).toEqual(['check#1:SUCCEEDED', 'other#1:SUCCEEDED']);
  });

  it('creates one run for a duplicate event', async () => {
    const { version } = await publish(BRANCH);
    const key = `event-1:${version.workflowId}`;
    const [a, b] = await Promise.all([start(version, { key }), start(version, { key })]);
    expect(a.run.id).toBe(b.run.id);
    expect([a.created, b.created].sort()).toEqual([false, true]);
    await waitForRun(a.run.id, ['SUCCEEDED']);
    expect(await prisma.workflowRun.count({ where: { workflowId: version.workflowId } })).toBe(1);
  });

  it('retries a failed step with backoff and then succeeds', async () => {
    const real = executors.end.execute;
    const spy = jest
      .spyOn(executors.end, 'execute')
      .mockResolvedValueOnce({ status: 'failed', error: 'flaky', retryable: true })
      .mockImplementation(real);
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    const done = await waitForRun(run.id, ['SUCCEEDED', 'FAILED']);
    expect(done.status).toBe('SUCCEEDED');
    expect(steps(done)).toEqual(['check#1:SUCCEEDED', 'done#1:FAILED', 'done#2:SUCCEEDED']);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('fails the run and dead-letters the job when retries run out', async () => {
    jest.spyOn(executors.end, 'execute').mockRejectedValue(new Error('still broken'));
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    const failed = await waitForRun(run.id, ['FAILED', 'SUCCEEDED']);
    expect(failed.status).toBe('FAILED');
    expect(failed.errorSummary).toMatch(/"done" failed after 3 attempts: still broken/);
    expect(steps(failed)).toEqual(['check#1:SUCCEEDED', 'done#1:FAILED', 'done#2:FAILED', 'done#3:FAILED']);
    const dead = await queues.getQueue(engine.EXECUTION_QUEUE).getFailed();
    expect(dead.some((job) => job.data.runId === run.id && job.failedReason.includes('still broken'))).toBe(true);
  });

  it('fails without retry when the step says the error is permanent', async () => {
    jest.spyOn(executors.end, 'execute').mockResolvedValue({ status: 'failed', error: 'bad input', retryable: false });
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    const failed = await waitForRun(run.id, ['FAILED']);
    expect(steps(failed)).toEqual(['check#1:SUCCEEDED', 'done#1:FAILED']);
  });

  it('resumes after a worker crash without re-running finished steps', async () => {
    const { version } = await publish(BRANCH);
    // What a worker that died while running "done" leaves behind: check finished, done attempted.
    const { run } = await repo.createRun(projectA.id, {
      workflowVersionId: version.id,
      idempotencyKey: crypto.randomUUID(),
      context: { task: { priority: 'HIGH' } },
    });
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'RUNNING', startedAt: new Date() } });
    const check = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'check', status: 'RUNNING', startedAt: new Date() });
    await repo.updateStepRun(projectA.id, check.stepRun.id, { status: 'SUCCEEDED', outputSummary: { result: true, handle: 'true' } });
    await repo.recordStepRun(projectA.id, run.id, { nodeId: 'done', status: 'RUNNING', startedAt: new Date() });

    const condition = jest.spyOn(executors.condition, 'execute');
    const end = jest.spyOn(executors.end, 'execute');
    await engine.processRun({ projectId: projectA.id, runId: run.id }); // the stalled job, delivered again

    const done = await waitForRun(run.id, ['SUCCEEDED', 'FAILED']);
    expect(done.status).toBe('SUCCEEDED');
    expect(condition).not.toHaveBeenCalled();
    expect(end).toHaveBeenCalledTimes(1);
    expect(steps(done)).toEqual(['check#1:SUCCEEDED', 'done#1:FAILED', 'done#2:SUCCEEDED']);
    expect(done.steps[1].errorMessage).toMatch(/interrupted/i);
  });

  it('marks an interrupted external side effect NEEDS_REVIEW instead of retrying it', async () => {
    jest.replaceProperty(executors.end, 'sideEffect', 'external');
    const end = jest.spyOn(executors.end, 'execute');
    const { version } = await publish(BRANCH);
    const { run } = await repo.createRun(projectA.id, {
      workflowVersionId: version.id,
      idempotencyKey: crypto.randomUUID(),
      context: { task: { priority: 'HIGH' } },
    });
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'RUNNING', startedAt: new Date() } });
    const check = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'check', status: 'RUNNING' });
    await repo.updateStepRun(projectA.id, check.stepRun.id, { status: 'SUCCEEDED', outputSummary: { handle: 'true' } });
    await repo.recordStepRun(projectA.id, run.id, { nodeId: 'done', status: 'RUNNING', startedAt: new Date() });

    await expect(engine.processRun({ projectId: projectA.id, runId: run.id })).rejects.toThrow(/needs review/i);
    const failed = await getRun(run.id);
    expect(failed.status).toBe('FAILED');
    expect(steps(failed)).toEqual(['check#1:SUCCEEDED', 'done#1:NEEDS_REVIEW']);
    expect(end).not.toHaveBeenCalled();
  });

  it('marks a throwing external side effect NEEDS_REVIEW instead of retrying it', async () => {
    jest.replaceProperty(executors.end, 'sideEffect', 'external');
    const end = jest.spyOn(executors.end, 'execute').mockRejectedValue(new Error('socket hang up'));
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    const failed = await waitForRun(run.id, ['FAILED', 'SUCCEEDED']);
    expect(failed.status).toBe('FAILED');
    expect(failed.errorSummary).toMatch(/needs review/i);
    expect(steps(failed)).toEqual(['check#1:SUCCEEDED', 'done#1:NEEDS_REVIEW']);
    expect(end).toHaveBeenCalledTimes(1);
  });

  it('cancels a run whose cancel arrives while a delay step is parking it', async () => {
    const real = executors['flow.delay'].execute;
    let release;
    const gate = new Promise((r) => (release = r));
    jest.spyOn(executors['flow.delay'], 'execute').mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    const { version } = await publish(DELAY);
    const { run } = await start(version);
    await waitForRun(run.id, ['RUNNING']);
    expect(await engine.requestCancel(projectA.id, run.id)).toBe(true);
    release();
    const cancelled = await waitForRun(run.id, ['CANCELLED', 'WAITING', 'SUCCEEDED']);
    expect(cancelled.status).toBe('CANCELLED');
    expect(cancelled.resumeAt).toBeNull();
  });

  it('rejects a run whose trigger data is over the size cap instead of storing a preview', async () => {
    const { version } = await publish(BRANCH);
    const result = await engine.startRun({
      projectId: projectA.id,
      workflowVersionId: version.id,
      idempotencyKey: crypto.randomUUID(),
      context: { task: { priority: 'HIGH', description: 'x'.repeat(9000) } },
    });
    expect(result.rejected).toMatch(/over the 8192 byte limit/);
    const run = await getRun(result.run.id);
    expect(run.status).toBe('FAILED');
    expect(run.context).toBeNull();
  });

  it('cancels between steps: the running step finishes, the rest never run', async () => {
    const real = executors.condition.execute;
    let release;
    const gate = new Promise((r) => (release = r));
    jest.spyOn(executors.condition, 'execute').mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    const end = jest.spyOn(executors.end, 'execute');
    const { version } = await publish(BRANCH);
    const { run } = await start(version);
    await waitForRun(run.id, ['RUNNING']);
    expect(await engine.requestCancel(projectA.id, run.id)).toBe(true);
    release();
    const cancelled = await waitForRun(run.id, ['CANCELLED', 'SUCCEEDED']);
    expect(cancelled.status).toBe('CANCELLED');
    expect(steps(cancelled)).toEqual(['check#1:SUCCEEDED']);
    expect(end).not.toHaveBeenCalled();
    expect(await engine.requestCancel(projectA.id, run.id)).toBe(false); // already finished
  });

  it('cancels a waiting run at once', async () => {
    const { version } = await publish(DELAY);
    const { run } = await start(version);
    await waitForRun(run.id, ['WAITING']);
    expect(await engine.requestCancel(projectA.id, run.id)).toBe(true);
    expect((await getRun(run.id)).status).toBe('CANCELLED');
    await sleep(1500); // the delayed job fires and finds a finished run
    const after = await getRun(run.id);
    expect(after.status).toBe('CANCELLED');
    expect(steps(after)).toEqual(['wait#1:WAITING']);
  });

  it('parks a delay without a sleeping worker and resumes after a restart', async () => {
    const { version } = await publish(DELAY);
    const { run } = await start(version);
    const waiting = await waitForRun(run.id, ['WAITING']);
    expect(waiting.resumeAt.getTime()).toBeGreaterThan(Date.now());
    await worker.close(); // restart: no worker while the delay elapses
    await sleep(1300);
    expect((await getRun(run.id)).status).toBe('WAITING');
    startWorker();
    const done = await waitForRun(run.id, ['SUCCEEDED', 'FAILED']);
    expect(done.status).toBe('SUCCEEDED');
    expect(steps(done)).toEqual(['done#1:SUCCEEDED', 'wait#1:SUCCEEDED']);
    expect(done.resumeAt).toBeNull();
  });

  it('keeps running the pinned version when the workflow is republished mid-run', async () => {
    const { workflow, version } = await publish(DELAY);
    const { run } = await start(version);
    await waitForRun(run.id, ['WAITING']);
    await repo.publishVersion(projectA.id, workflow.id, { definition: BRANCH, publishedById: owner.id });
    const done = await waitForRun(run.id, ['SUCCEEDED', 'FAILED']);
    expect(done.workflowVersionId).toBe(version.id);
    expect(steps(done)).toEqual(['done#1:SUCCEEDED', 'wait#1:SUCCEEDED']);
  });

  it('fails a run whose pinned definition no longer validates', async () => {
    const broken = def([{ id: 'x', type: 'no.such.node', config: {} }], [{ source: 'trigger', target: 'x' }]);
    const { version } = await publish(broken);
    const { run } = await start(version);
    const failed = await waitForRun(run.id, ['FAILED']);
    expect(failed.errorSummary).toMatch(/no longer valid/);
    expect(failed.steps).toHaveLength(0);
  });

  it('never touches a run through another project', async () => {
    const { version } = await publish(BRANCH);
    const { run } = await repo.createRun(projectA.id, { workflowVersionId: version.id, idempotencyKey: crypto.randomUUID() });
    await prisma.workflowRun.update({ where: { id: run.id }, data: { status: 'QUEUED' } });
    await engine.processRun({ projectId: projectB.id, runId: run.id });
    expect(await engine.requestCancel(projectB.id, run.id)).toBe(false);
    const untouched = await getRun(run.id);
    expect(untouched.status).toBe('QUEUED');
    expect(untouched.cancelRequested).toBe(false);
    expect(untouched.steps).toHaveLength(0);
    expect(await start(version, { projectId: projectB.id })).toBeNull(); // B cannot start A's version
  });

  it('leaves the run for the recovery sweep when Redis is down, then finishes it', async () => {
    const { version } = await publish(BRANCH);
    jest.spyOn(queues, 'enqueue').mockRejectedValueOnce(new queues.QueueUnavailableError('Redis down'));
    const { run } = await start(version);
    expect((await getRun(run.id)).status).toBe('QUEUED'); // saved, not lost
    await prisma.workflowRun.update({ where: { id: run.id }, data: { updatedAt: new Date(Date.now() - 60 * 60_000) } });
    expect(await engine.recoverRuns()).toBeGreaterThanOrEqual(1);
    expect((await waitForRun(run.id, ['SUCCEEDED'])).status).toBe('SUCCEEDED');
  });

  it('redacts secrets from stored summaries, errors and logs', async () => {
    const FAKE = 'xoxb-9999-8888-fakesecretvalue';
    const logged = [];
    for (const level of ['info', 'warn', 'error']) {
      jest.spyOn(logger, level).mockImplementation((...args) => logged.push(JSON.stringify(args, (k, v) => (v instanceof Error ? v.message : v))));
    }
    jest.spyOn(executors.condition, 'execute').mockResolvedValue({
      status: 'succeeded',
      handle: 'true',
      output: { botToken: FAKE, note: `ping bob@example.com with ${FAKE}`, blob: 'y'.repeat(20_000) },
    });
    jest.spyOn(executors.end, 'execute').mockRejectedValue(new Error(`Slack said no to ${FAKE}`));
    const { version } = await publish(BRANCH);
    const { run } = await start(version, { payload: { token: FAKE, text: `mail bob@example.com ${FAKE}` } });
    const failed = await waitForRun(run.id, ['FAILED']);
    const stored = JSON.stringify(failed);
    expect(stored).not.toContain(FAKE);
    expect(stored).not.toContain('bob@example.com');
    expect(stored).not.toContain('y'.repeat(1000));
    expect(failed.errorSummary).toContain('Slack said no');
    expect(logged.join('\n')).not.toContain(FAKE);
  });

  describe('limits', () => {
    let limits;
    beforeEach(() => {
      limits = { ...engine.EXECUTION_LIMITS };
    });
    afterEach(() => Object.assign(engine.EXECUTION_LIMITS, limits));

    it('fails a run that reaches the step limit', async () => {
      engine.EXECUTION_LIMITS.maxStepsPerRun = 1;
      const { version } = await publish(BRANCH);
      const { run } = await start(version);
      const failed = await waitForRun(run.id, ['FAILED', 'SUCCEEDED']);
      expect(failed.status).toBe('FAILED');
      expect(failed.errorSummary).toMatch(/limit of 1 steps/);
      expect(steps(failed)).toEqual(['check#1:SUCCEEDED']);
    });

    it('fails a run that outlives the maximum duration', async () => {
      engine.EXECUTION_LIMITS.maxRunDurationMs = 1;
      const { version } = await publish(BRANCH);
      const { run } = await start(version);
      const failed = await waitForRun(run.id, ['FAILED', 'SUCCEEDED']);
      expect(failed.errorSummary).toMatch(/maximum duration/);
    });

    it('rejects a run over the concurrent limit for the project', async () => {
      const { workflow, version } = await publish(BRANCH, projectB.id);
      const parked = await repo.createRun(projectB.id, { workflowVersionId: version.id, idempotencyKey: crypto.randomUUID() });
      await prisma.workflowRun.update({ where: { id: parked.run.id }, data: { status: 'RUNNING' } });
      engine.EXECUTION_LIMITS.maxConcurrentRunsPerProject = 1;
      const result = await start(version, { projectId: projectB.id });
      expect(result.rejected).toMatch(/concurrent runs/);
      const rejected = await getRun(result.run.id);
      expect(rejected.status).toBe('FAILED');
      expect(rejected.errorSummary).toMatch(/concurrent runs/);
      await prisma.workflowRun.deleteMany({ where: { workflowId: workflow.id } });
    });

    it('rejects a run over the hourly limit for the project', async () => {
      const { workflow, version } = await publish(BRANCH, projectB.id);
      await repo.createRun(projectB.id, { workflowVersionId: version.id, idempotencyKey: crypto.randomUUID() });
      engine.EXECUTION_LIMITS.maxRunsPerProjectPerHour = 1;
      const result = await start(version, { projectId: projectB.id });
      expect(result.rejected).toMatch(/runs per hour/);
      expect((await getRun(result.run.id)).status).toBe('FAILED');
      await prisma.workflowRun.deleteMany({ where: { workflowId: workflow.id } });
    });
  });
});
