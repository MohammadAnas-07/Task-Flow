// Workflow data access. Every function takes projectId and scopes its query by it, so an id from another
// project reads as "not found" (null / false / []). No HTTP or engine logic here.
// Published versions have no update or delete: they are immutable (DB trigger in 1_workflow_model) and
// leave only through the Workflow cascade.
import type { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';

// Same budget as events/outbox.ts TX_OPTIONS (Neon cold starts); not imported, to keep the event handlers' deps out.
const TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 };

export const WORKFLOW_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
export const RUN_STATUSES = ['PENDING', 'QUEUED', 'RUNNING', 'WAITING', 'SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
export const TERMINAL_RUN_STATUSES = ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const;
// NEEDS_REVIEW: an external side effect may or may not have happened (crash or timeout mid-call); never retried blindly.
export const STEP_STATUSES = ['PENDING', 'RUNNING', 'WAITING', 'SUCCEEDED', 'FAILED', 'SKIPPED', 'NEEDS_REVIEW'] as const;
export const APPROVAL_DECISIONS = ['APPROVED', 'REJECTED'] as const;

export type WorkflowStatus = (typeof WORKFLOW_STATUSES)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export type StepStatus = (typeof STEP_STATUSES)[number];
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

export const SUMMARY_MAX_BYTES = 8192;
export const ERROR_MAX_CHARS = 2000;
export const RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const check = <T extends string>(allowed: readonly T[], value: string | undefined, what: string): T | undefined => {
  if (value !== undefined && !allowed.includes(value as T)) throw new RangeError(`Invalid ${what}: ${value}`);
  return value as T | undefined;
};

const isPrismaCode = (err: unknown, code: string): boolean => (err as { code?: string })?.code === code;

// P2025 = the scoped where matched nothing (missing, or another project's row).
const orNull = async <T>(query: Promise<T>): Promise<T | null> => {
  try {
    return await query;
  } catch (err) {
    if (isPrismaCode(err, 'P2025')) return null;
    throw err;
  }
};

// Stores at most SUMMARY_MAX_BYTES of JSON. Bigger values keep a byte count and a preview; the preview
// is half the cap because re-encoding JSON as a string can double it (every " and \ gets escaped).
export const summarize = (value: unknown): Prisma.InputJsonValue | undefined => {
  if (value === undefined || value === null) return undefined;
  const json = JSON.stringify(value);
  if (json === undefined) return undefined;
  const bytes = Buffer.byteLength(json);
  if (bytes <= SUMMARY_MAX_BYTES) return JSON.parse(json);
  return { truncated: true, bytes, preview: Buffer.from(json).subarray(0, SUMMARY_MAX_BYTES / 2 - 128).toString() };
};

const capError = (message: string | null | undefined) => (message == null ? message : message.slice(0, ERROR_MAX_CHARS));

// Workflows

export const createWorkflow = (
  projectId: string,
  data: { name: string; description?: string; createdById?: string; draft?: Prisma.InputJsonValue }
) =>
  prisma.workflow.create({ data: { ...data, projectId } });

export const getWorkflow = (projectId: string, workflowId: string) =>
  prisma.workflow.findFirst({ where: { id: workflowId, projectId } });

export const listWorkflows = (projectId: string, filter: { status?: WorkflowStatus } = {}) =>
  prisma.workflow.findMany({
    where: { projectId, status: check(WORKFLOW_STATUSES, filter.status, 'workflow status') },
    orderBy: { createdAt: 'desc' },
  });

export const updateWorkflow = async (
  projectId: string,
  workflowId: string,
  data: { name?: string; description?: string | null; status?: WorkflowStatus; draft?: Prisma.InputJsonValue }
) => {
  check(WORKFLOW_STATUSES, data.status, 'workflow status');
  return orNull(prisma.workflow.update({ where: { id: workflowId, projectId }, data }));
};

export const deleteWorkflow = async (projectId: string, workflowId: string): Promise<boolean> =>
  (await prisma.workflow.deleteMany({ where: { id: workflowId, projectId } })).count > 0;

// Versions

// The counter UPDATE takes the workflow row lock, so concurrent publishes queue up and each gets the next
// number; @@unique([workflowId, versionNumber]) is the backstop.
export const publishVersion = (
  projectId: string,
  workflowId: string,
  data: { definition: Prisma.InputJsonValue; publishedById?: string }
) =>
  orNull(
    prisma.$transaction(async (tx) => {
      const { latestVersion } = await tx.workflow.update({
        where: { id: workflowId, projectId },
        data: { latestVersion: { increment: 1 } },
        select: { latestVersion: true },
      });
      return tx.workflowVersion.create({ data: { ...data, workflowId, versionNumber: latestVersion } });
    }, TX_OPTIONS)
  );

export const getVersion = (projectId: string, workflowId: string, versionNumber: number) =>
  prisma.workflowVersion.findFirst({ where: { workflowId, versionNumber, workflow: { projectId } } });

export const listVersions = (projectId: string, workflowId: string) =>
  prisma.workflowVersion.findMany({ where: { workflowId, workflow: { projectId } }, orderBy: { versionNumber: 'desc' } });

// Runs

// Idempotent on (workflowId, idempotencyKey): a repeat returns the existing run with created=false.
export const createRun = async (
  projectId: string,
  data: { workflowVersionId: string; idempotencyKey: string; triggerPayload?: unknown; context?: unknown; depth?: number; retryOfId?: string }
) => {
  const version = await prisma.workflowVersion.findFirst({
    where: { id: data.workflowVersionId, workflow: { projectId } },
    select: { workflowId: true },
  });
  if (!version) return null;
  const { workflowId } = version;
  try {
    const run = await prisma.workflowRun.create({
      data: {
        projectId,
        workflowId,
        workflowVersionId: data.workflowVersionId,
        idempotencyKey: data.idempotencyKey,
        triggerPayload: summarize(data.triggerPayload),
        context: summarize(data.context),
        depth: data.depth,
        retryOfId: data.retryOfId,
        expiresAt: new Date(Date.now() + RUN_RETENTION_MS),
      },
    });
    return { run, created: true };
  } catch (err) {
    if (!isPrismaCode(err, 'P2002')) throw err;
    const run = await prisma.workflowRun.findUniqueOrThrow({
      where: { workflowId_idempotencyKey: { workflowId, idempotencyKey: data.idempotencyKey } },
    });
    return { run, created: false };
  }
};

export const getRun = (projectId: string, runId: string) =>
  prisma.workflowRun.findFirst({
    where: { id: runId, projectId },
    include: { steps: { orderBy: [{ startedAt: 'asc' }, { attempt: 'asc' }] }, approvals: true },
  });

export const listRuns = (projectId: string, filter: { workflowId?: string; status?: RunStatus; take?: number } = {}) =>
  prisma.workflowRun.findMany({
    where: { projectId, workflowId: filter.workflowId, status: check(RUN_STATUSES, filter.status, 'run status') },
    orderBy: { createdAt: 'desc' },
    take: Math.min(filter.take ?? 50, 100),
  });

export const updateRun = async (
  projectId: string,
  runId: string,
  data: { status?: RunStatus; errorSummary?: string | null; startedAt?: Date; completedAt?: Date }
) => {
  check(RUN_STATUSES, data.status, 'run status');
  return orNull(
    prisma.workflowRun.update({ where: { id: runId, projectId }, data: { ...data, errorSummary: capError(data.errorSummary) } })
  );
};

// Step runs

// Idempotent on (runId, nodeId, attempt); a retry records attempt + 1.
export const recordStepRun = async (
  projectId: string,
  runId: string,
  data: { nodeId: string; attempt?: number; status?: StepStatus; inputSummary?: unknown; startedAt?: Date }
) => {
  check(STEP_STATUSES, data.status, 'step status');
  const attempt = data.attempt ?? 1;
  try {
    const stepRun = await prisma.workflowStepRun.create({
      data: {
        nodeId: data.nodeId,
        attempt,
        status: data.status,
        startedAt: data.startedAt,
        inputSummary: summarize(data.inputSummary),
        run: { connect: { id: runId, projectId } },
      },
    });
    return { stepRun, created: true };
  } catch (err) {
    if (isPrismaCode(err, 'P2025')) return null;
    if (!isPrismaCode(err, 'P2002')) throw err;
    const stepRun = await prisma.workflowStepRun.findUniqueOrThrow({
      where: { runId_nodeId_attempt: { runId, nodeId: data.nodeId, attempt } },
    });
    return { stepRun, created: false };
  }
};

export const updateStepRun = async (
  projectId: string,
  stepRunId: string,
  data: { status?: StepStatus; outputSummary?: unknown; errorMessage?: string | null; startedAt?: Date; completedAt?: Date }
) => {
  check(STEP_STATUSES, data.status, 'step status');
  return orNull(
    prisma.workflowStepRun.update({
      where: { id: stepRunId, run: { projectId } },
      data: { ...data, outputSummary: summarize(data.outputSummary), errorMessage: capError(data.errorMessage) },
    })
  );
};

// Finishes a RUNNING step, and only a RUNNING one: two writers racing on the same attempt (a timed-out
// executor still committing, a re-delivered job) cannot both settle it. False when it was no longer RUNNING.
// Pass the transaction client to commit the step result with the executor's own writes.
export const settleStepRun = async (
  projectId: string,
  stepRunId: string,
  data: { status: StepStatus; outputSummary?: unknown; errorMessage?: string | null },
  client: Prisma.TransactionClient = prisma
): Promise<boolean> => {
  check(STEP_STATUSES, data.status, 'step status');
  const { count } = await client.workflowStepRun.updateMany({
    where: { id: stepRunId, status: 'RUNNING', run: { projectId } },
    data: { ...data, outputSummary: summarize(data.outputSummary), errorMessage: capError(data.errorMessage), completedAt: new Date() },
  });
  return count === 1;
};

// Schedules

export const createSchedule = (
  projectId: string,
  workflowId: string,
  data: { scheduleExpression: string; timezone?: string; nextExecutionAt?: Date }
) => orNull(prisma.scheduledWorkflow.create({ data: { ...data, workflow: { connect: { id: workflowId, projectId } } } }));

export const listSchedules = (projectId: string, workflowId?: string) =>
  prisma.scheduledWorkflow.findMany({ where: { workflowId, workflow: { projectId } } });

export const updateSchedule = (
  projectId: string,
  scheduleId: string,
  data: { scheduleExpression?: string; timezone?: string; nextExecutionAt?: Date | null; isActive?: boolean }
) => orNull(prisma.scheduledWorkflow.update({ where: { id: scheduleId, workflow: { projectId } }, data }));

// Approvals

// Idempotent on (runId, nodeId).
export const requestApproval = async (projectId: string, runId: string, data: { nodeId: string; requestedById?: string }) => {
  try {
    const approval = await prisma.workflowApproval.create({
      data: { ...data, run: { connect: { id: runId, projectId } } },
    });
    return { approval, created: true };
  } catch (err) {
    if (isPrismaCode(err, 'P2025')) return null;
    if (!isPrismaCode(err, 'P2002')) throw err;
    const approval = await prisma.workflowApproval.findUniqueOrThrow({ where: { runId_nodeId: { runId, nodeId: data.nodeId } } });
    return { approval, created: false };
  }
};

export const getApproval = (projectId: string, approvalId: string) =>
  prisma.workflowApproval.findFirst({ where: { id: approvalId, run: { projectId } } });

// Only a PENDING approval can be decided, so two concurrent decisions cannot both win.
export const decideApproval = async (
  projectId: string,
  approvalId: string,
  data: { decision: ApprovalDecision; decidedById: string; comment?: string }
) => {
  check(APPROVAL_DECISIONS, data.decision, 'approval decision');
  const { count } = await prisma.workflowApproval.updateMany({
    where: { id: approvalId, decision: 'PENDING', run: { projectId } },
    data: { ...data, decidedAt: new Date() },
  });
  return count ? getApproval(projectId, approvalId) : null;
};

// Cursor pages: newest first, ties broken by id, so a page boundary never skips or repeats a row.
// The cursor is opaque to clients (base64url of "<createdAt ISO>|<id>"); a malformed one reads as null.
export const PAGE_LIMITS = { default: 20, max: 100 } as const;
type Cursor = { createdAt: Date; id: string };

export const encodeCursor = (row: Cursor): string => Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
export const decodeCursor = (cursor: string): Cursor | null => {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const createdAt = new Date(iso);
  return id && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !Number.isNaN(createdAt.getTime()) ? { createdAt, id } : null;
};
const afterCursor = (c: Cursor | null) =>
  c ? { OR: [{ createdAt: { lt: c.createdAt } }, { createdAt: c.createdAt, id: { lt: c.id } }] } : {};
const page = <T extends Cursor>(rows: T[], take: number) => ({
  items: rows.slice(0, take),
  nextCursor: rows.length > take ? encodeCursor(rows[take - 1]) : null,
});

export const listWorkflowsPage = async (projectId: string, q: { status?: WorkflowStatus; cursor: Cursor | null; take: number }) =>
  page(
    await prisma.workflow.findMany({
      where: { projectId, status: check(WORKFLOW_STATUSES, q.status, 'workflow status'), ...afterCursor(q.cursor) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.take + 1,
    }),
    q.take
  );

export const listRunsPage = async (
  projectId: string,
  q: { workflowId?: string; status?: RunStatus; from?: Date; to?: Date; cursor: Cursor | null; take: number }
) =>
  page(
    await prisma.workflowRun.findMany({
      where: {
        projectId,
        workflowId: q.workflowId,
        status: check(RUN_STATUSES, q.status, 'run status'),
        createdAt: q.from || q.to ? { gte: q.from, lt: q.to } : undefined,
        ...afterCursor(q.cursor),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: q.take + 1,
      include: { version: { select: { versionNumber: true } } },
    }),
    q.take
  );
