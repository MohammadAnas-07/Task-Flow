// Workflow data model against a real Postgres built by `prisma migrate deploy` (RUN_DB_TESTS=1):
// the immutability trigger and CHECK constraints live only in the migration SQL, not in `db push`.
const describeDb = process.env.RUN_DB_TESTS === '1' ? describe : describe.skip;

const tag = `wf-${Date.now()}`;
let prisma;
let repo;
let cleanup;
let owner;
let projectA;
let projectB;

if (process.env.RUN_DB_TESTS === '1') {
  beforeAll(async () => {
    prisma = require('../lib/prisma');
    repo = require('../modules/workflows/repository.ts');
    cleanup = require('../modules/workflows/index.ts');
    owner = await prisma.user.create({ data: { name: 'owner', email: `owner-${tag}@example.test` } });
    [projectA, projectB] = await Promise.all(
      ['A', 'B'].map((n) => prisma.project.create({ data: { name: `${tag}-${n}`, ownerId: owner.id } }))
    );
  });

  afterAll(async () => {
    await prisma.project.deleteMany({ where: { name: { startsWith: tag } } }); // cascades workflows and runs
    await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.test` } } });
    await prisma.$disconnect();
  });
}

const definition = { nodes: [{ id: 'n1', type: 'trigger' }], edges: [] };

// Workflow with one published version and one run.
const seed = async (projectId = projectA.id) => {
  const workflow = await repo.createWorkflow(projectId, { name: 'flow', createdById: owner.id });
  const version = await repo.publishVersion(projectId, workflow.id, { definition, publishedById: owner.id });
  const { run } = await repo.createRun(projectId, { workflowVersionId: version.id, idempotencyKey: crypto.randomUUID() });
  return { workflow, version, run };
};

describeDb('WorkflowVersion immutability', () => {
  test('repository exposes no update or delete for versions', () => {
    const names = Object.keys(repo).filter((k) => /version/i.test(k));
    expect(names.sort()).toEqual(['getVersion', 'listVersions', 'publishVersion']);
  });

  test('trigger rejects UPDATE and direct DELETE of a published version', async () => {
    const { version } = await seed();
    await expect(prisma.workflowVersion.update({ where: { id: version.id }, data: { definition: {} } })).rejects.toThrow(/immutable/);
    await expect(prisma.workflowVersion.update({ where: { id: version.id }, data: { publishedById: null } })).rejects.toThrow(/immutable/);
    await expect(prisma.workflowVersion.delete({ where: { id: version.id } })).rejects.toThrow(/immutable/);
    expect(await repo.getVersion(projectA.id, version.workflowId, 1)).toMatchObject({ id: version.id, definition });
  });

  test('versions are deleted with their workflow (cascade passes the trigger)', async () => {
    const { workflow, run } = await seed();
    await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1' });
    await repo.requestApproval(projectA.id, run.id, { nodeId: 'n1' });
    await repo.createSchedule(projectA.id, workflow.id, { scheduleExpression: '0 9 * * *' });

    expect(await repo.deleteWorkflow(projectA.id, workflow.id)).toBe(true);
    const where = { workflowId: workflow.id };
    expect(await prisma.workflowVersion.count({ where })).toBe(0);
    expect(await prisma.workflowRun.count({ where })).toBe(0);
    expect(await prisma.scheduledWorkflow.count({ where })).toBe(0);
    expect(await prisma.workflowStepRun.count({ where: { runId: run.id } })).toBe(0);
    expect(await prisma.workflowApproval.count({ where: { runId: run.id } })).toBe(0);
  });

  test('deleting a project cascades through workflows and versions', async () => {
    const temp = await prisma.project.create({ data: { name: `${tag}-temp`, ownerId: owner.id } });
    const { workflow } = await seed(temp.id);
    await prisma.project.delete({ where: { id: temp.id } });
    expect(await prisma.workflow.count({ where: { id: workflow.id } })).toBe(0);
    expect(await prisma.workflowVersion.count({ where: { workflowId: workflow.id } })).toBe(0);
  });
});

describeDb('version numbering', () => {
  test('concurrent publishes get distinct, consecutive numbers', async () => {
    const workflow = await repo.createWorkflow(projectA.id, { name: 'race' });
    const versions = await Promise.all(
      Array.from({ length: 6 }, (_, i) => repo.publishVersion(projectA.id, workflow.id, { definition: { i } }))
    );
    expect(versions.map((v) => v.versionNumber).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await repo.getWorkflow(projectA.id, workflow.id)).latestVersion).toBe(6);
  });

  test('unique (workflowId, versionNumber) backstops the counter', async () => {
    const { version } = await seed();
    await expect(
      prisma.workflowVersion.create({ data: { workflowId: version.workflowId, versionNumber: 1, definition } })
    ).rejects.toMatchObject({ code: 'P2002' });
  });
});

describeDb('tenant scoping', () => {
  test('project B cannot read or change project A rows by id', async () => {
    const { workflow, version, run } = await seed();
    const step = (await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1' })).stepRun;
    const approval = (await repo.requestApproval(projectA.id, run.id, { nodeId: 'gate' })).approval;
    const schedule = await repo.createSchedule(projectA.id, workflow.id, { scheduleExpression: '0 9 * * *' });
    const B = projectB.id;

    expect(await repo.getWorkflow(B, workflow.id)).toBeNull();
    expect(await repo.listWorkflows(B)).toEqual([]);
    expect(await repo.updateWorkflow(B, workflow.id, { name: 'pwned' })).toBeNull();
    expect(await repo.deleteWorkflow(B, workflow.id)).toBe(false);
    expect(await repo.publishVersion(B, workflow.id, { definition })).toBeNull();
    expect(await repo.getVersion(B, workflow.id, 1)).toBeNull();
    expect(await repo.listVersions(B, workflow.id)).toEqual([]);
    expect(await repo.createRun(B, { workflowVersionId: version.id, idempotencyKey: 'x' })).toBeNull();
    expect(await repo.getRun(B, run.id)).toBeNull();
    expect(await repo.listRuns(B)).toEqual([]);
    expect(await repo.updateRun(B, run.id, { status: 'CANCELLED' })).toBeNull();
    expect(await repo.recordStepRun(B, run.id, { nodeId: 'n2' })).toBeNull();
    expect(await repo.updateStepRun(B, step.id, { status: 'FAILED' })).toBeNull();
    expect(await repo.createSchedule(B, workflow.id, { scheduleExpression: '* * * * *' })).toBeNull();
    expect(await repo.listSchedules(B)).toEqual([]);
    expect(await repo.updateSchedule(B, schedule.id, { isActive: false })).toBeNull();
    expect(await repo.requestApproval(B, run.id, { nodeId: 'x' })).toBeNull();
    expect(await repo.getApproval(B, approval.id)).toBeNull();
    expect(await repo.decideApproval(B, approval.id, { decision: 'APPROVED', decidedById: owner.id })).toBeNull();

    // Nothing changed in A.
    expect(await repo.getWorkflow(projectA.id, workflow.id)).toMatchObject({ name: 'flow', latestVersion: 1 });
    expect(await repo.getRun(projectA.id, run.id)).toMatchObject({ status: 'PENDING' });
    expect((await repo.getApproval(projectA.id, approval.id)).decision).toBe('PENDING');
    expect((await repo.listSchedules(projectA.id, workflow.id))[0].isActive).toBe(true);
  });

  test('a run is filed under the version owner project', async () => {
    const { run, workflow } = await seed();
    expect(run).toMatchObject({ projectId: projectA.id, workflowId: workflow.id, status: 'PENDING' });
    expect(run.expiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  });
});

describeDb('idempotency', () => {
  test('same (workflowId, idempotencyKey) returns the existing run', async () => {
    const { version } = await seed();
    const args = { workflowVersionId: version.id, idempotencyKey: 'evt-1' };
    const results = await Promise.all([repo.createRun(projectA.id, args), repo.createRun(projectA.id, args)]);
    expect(results[0].run.id).toBe(results[1].run.id);
    expect(results.map((r) => r.created).sort()).toEqual([false, true]);
    expect(await prisma.workflowRun.count({ where: { workflowId: version.workflowId, idempotencyKey: 'evt-1' } })).toBe(1);
  });

  test('same (runId, nodeId, attempt) returns the existing step run; next attempt is new', async () => {
    const { run } = await seed();
    const first = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1', attempt: 1 });
    const again = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1', attempt: 1 });
    const retry = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1', attempt: 2 });
    expect(first.created).toBe(true);
    expect(again).toMatchObject({ created: false, stepRun: { id: first.stepRun.id } });
    expect(retry.created).toBe(true);
    await expect(
      prisma.workflowStepRun.create({ data: { runId: run.id, nodeId: 'n1', attempt: 1 } })
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  test('an approval is decided once', async () => {
    const { run } = await seed();
    const { approval } = await repo.requestApproval(projectA.id, run.id, { nodeId: 'gate', requestedById: owner.id });
    expect((await repo.requestApproval(projectA.id, run.id, { nodeId: 'gate' })).created).toBe(false);
    const decisions = await Promise.all([
      repo.decideApproval(projectA.id, approval.id, { decision: 'APPROVED', decidedById: owner.id }),
      repo.decideApproval(projectA.id, approval.id, { decision: 'REJECTED', decidedById: owner.id }),
    ]);
    expect(decisions.filter(Boolean)).toHaveLength(1);
  });
});

describeDb('validation and size caps', () => {
  test('rejects unknown statuses before touching the DB', async () => {
    const { workflow, run } = await seed();
    await expect(repo.updateWorkflow(projectA.id, workflow.id, { status: 'BOGUS' })).rejects.toThrow(/Invalid workflow status/);
    await expect(repo.updateRun(projectA.id, run.id, { status: 'DONE' })).rejects.toThrow(/Invalid run status/);
    await expect(
      repo.decideApproval(projectA.id, 'x', { decision: 'PENDING', decidedById: owner.id })
    ).rejects.toThrow(/Invalid approval decision/);
  });

  test('large payloads and errors are stored as capped summaries', async () => {
    const { version } = await seed();
    const big = { rows: Array.from({ length: 5000 }, (_, i) => ({ i, text: 'quote " and backslash \\ ü' })) };
    const { run } = await repo.createRun(projectA.id, { workflowVersionId: version.id, idempotencyKey: 'big', triggerPayload: big });
    const stored = (await repo.getRun(projectA.id, run.id)).triggerPayload;
    expect(stored).toMatchObject({ truncated: true, bytes: Buffer.byteLength(JSON.stringify(big)) });
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(repo.SUMMARY_MAX_BYTES);

    const { stepRun } = await repo.recordStepRun(projectA.id, run.id, { nodeId: 'n1', inputSummary: { ok: 1 } });
    const updated = await repo.updateStepRun(projectA.id, stepRun.id, { outputSummary: big, errorMessage: 'e'.repeat(10_000) });
    expect(updated.inputSummary).toEqual({ ok: 1 });
    expect(updated.outputSummary.truncated).toBe(true);
    expect(updated.errorMessage).toHaveLength(repo.ERROR_MAX_CHARS);
  });

  test('DB CHECK constraints stop writers that bypass the repository', async () => {
    const { run } = await seed();
    const huge = { blob: 'x'.repeat(70_000) };
    await expect(prisma.workflowRun.update({ where: { id: run.id }, data: { triggerPayload: huge } })).rejects.toThrow(/triggerPayload_size/);
    await expect(prisma.workflowRun.update({ where: { id: run.id }, data: { errorSummary: 'e'.repeat(5000) } })).rejects.toThrow(/errorSummary_size/);
    await expect(
      prisma.workflowStepRun.create({ data: { runId: run.id, nodeId: 'n9', outputSummary: huge } })
    ).rejects.toThrow(/outputSummary_size/);
  });
});

describeDb('retention cleanup', () => {
  test('deletes only finished runs past expiresAt, with their steps', async () => {
    const { run: done } = await seed();
    const { run: waiting } = await seed();
    const { run: fresh } = await seed();
    await repo.recordStepRun(projectA.id, done.id, { nodeId: 'n1' });
    const past = new Date(Date.now() - 1000);
    await prisma.workflowRun.update({ where: { id: done.id }, data: { status: 'SUCCEEDED', expiresAt: past } });
    await prisma.workflowRun.update({ where: { id: waiting.id }, data: { status: 'WAITING', expiresAt: past } });
    await prisma.workflowRun.update({ where: { id: fresh.id }, data: { status: 'FAILED' } });

    expect(await cleanup.deleteExpiredRuns()).toBeGreaterThanOrEqual(1);
    expect(await prisma.workflowRun.count({ where: { id: done.id } })).toBe(0);
    expect(await prisma.workflowStepRun.count({ where: { runId: done.id } })).toBe(0);
    expect(await prisma.workflowRun.count({ where: { id: { in: [waiting.id, fresh.id] } } })).toBe(2);
  });
});
