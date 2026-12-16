// Workflow and run HTTP API (BLUEPRINT 9.1 / 9.2), nested under /api/projects/:projectId so every lookup is
// scoped by the caller's membership of that project (requireRole) and by projectId in the query: another
// project's workflow or run id reads as 404. Any member reads; only OWNER/ADMIN change anything, because
// workflow actions run with the creator's authority and a MEMBER must not widen their access through one.
// Responses go through the serializers below: never a raw row, the run context, or integration fields.
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Prisma, Workflow, WorkflowRun, WorkflowStepRun } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import access from '../../lib/access.js';
import authMiddleware from '../../middleware/auth.middleware.js';
import roles from '../../middleware/role.middleware.js';
import security from '../../middleware/security.middleware.js';
import { TX_OPTIONS } from '../events/outbox.ts';
import { validateDefinition, validateDraft, type WorkflowDefinition } from '../workflows/definition.ts';
import { getCatalog } from '../workflows/catalog.ts';
import { buildTriggerContext } from '../workflows/triggers.ts';
import {
  PAGE_LIMITS, RUN_STATUSES, WORKFLOW_STATUSES, decodeCursor, listRunsPage, listWorkflowsPage, publishVersion, updateWorkflow,
} from '../workflows/repository.ts';
import { EXECUTION_LIMITS, requestCancel, simulateRun, startRun } from '../execution/engine.ts';
import { connectedSlackInProject, connectedSlackWhere } from '../execution/executors.ts';
import { changedFieldMatches } from '../execution/triggered.ts';

export const WORKFLOW_API_LIMITS = {
  maxWorkflowsPerProject: 20, // not counting ARCHIVED
  maxActiveWorkflowsPerProject: 10,
  maxDraftBytes: 64 * 1024,
  maxTestPayloadBytes: 16 * 1024,
};

type AuthedRequest = Request & { user: { userId: string } };
type Handler = (req: AuthedRequest, res: Response) => Promise<unknown>;
const handle = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
  fn(req as AuthedRequest, res).catch(next);
};

// --- Validation -----------------------------------------------------------------------------------

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const params = z.object({ projectId: id, workflowId: id.optional(), runId: id.optional() });
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value ?? null));
const capped = (max: number) => z.unknown().refine((v) => bytes(v) <= max, `At most ${max} bytes`);

const pageQuery = {
  limit: z.coerce.number().int().min(1).max(PAGE_LIMITS.max).default(PAGE_LIMITS.default),
  cursor: z.string().max(200).optional(),
};
const workflowListQuery = z.strictObject({ ...pageQuery, status: z.enum(WORKFLOW_STATUSES).optional() });
const runListQuery = z.strictObject({
  ...pageQuery,
  status: z.enum(RUN_STATUSES).optional(),
  workflowId: id.optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});
const name = z.string().trim().min(1).max(100);
const description = z.string().max(1000);
const createBody = z.strictObject({ name, description: description.optional(), definition: capped(WORKFLOW_API_LIMITS.maxDraftBytes).optional() });
const updateBody = z.strictObject({ name: name.optional(), description: description.nullable().optional(), definition: capped(WORKFLOW_API_LIMITS.maxDraftBytes).optional() });
const emptyBody = z.strictObject({});
const testBody = z.strictObject({ payload: capped(WORKFLOW_API_LIMITS.maxTestPayloadBytes), source: z.enum(['draft', 'published']).default('draft') });
const retryBody = z.strictObject({ confirm: z.boolean().optional() });

const parse = <T extends z.ZodType>(schema: T, value: unknown, res: Response): z.infer<T> | undefined => {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  res.status(400).json({ error: 'Invalid request', issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  return undefined;
};

const ids = (req: Request) => params.parse(req.params) as { projectId: string; workflowId: string; runId: string };
const notFound = (res: Response, what: 'Workflow' | 'Run') => res.status(404).json({ error: `${what} not found` });

// Draft and publish both go through validateDefinition; the run-duration option adds the delay warning.
const runLimits = { maxRunDurationMs: EXECUTION_LIMITS.maxRunDurationMs };
const validate = (definition: unknown) => validateDefinition(definition, runLimits);

// Create and draft save store unfinished work: only safety checks refuse it; the rest returns as `validation`.
const checkDraft = (definition: unknown, res: Response): { warnings: unknown[]; validation: unknown[] } | null => {
  if (definition === undefined) return { warnings: [], validation: [] };
  const result = validateDraft(definition, runLimits);
  if (result.ok) return { warnings: result.warnings, validation: result.validation };
  res.status(400).json({ error: 'Invalid workflow definition', errors: result.errors });
  return null;
};

// --- Serializers ----------------------------------------------------------------------------------

const workflowOut = (w: Workflow, withDraft = false) => ({
  id: w.id,
  projectId: w.projectId,
  name: w.name,
  description: w.description,
  status: w.status,
  latestVersion: w.latestVersion,
  createdById: w.createdById,
  createdAt: w.createdAt,
  updatedAt: w.updatedAt,
  ...(withDraft ? { draft: w.draft ?? null } : {}),
});

// triggerPayload is already a redacted, size-capped summary (engine startRun); context is never returned.
const runOut = (r: WorkflowRun & { version?: { versionNumber: number } }) => ({
  id: r.id,
  workflowId: r.workflowId,
  versionNumber: r.version?.versionNumber,
  status: r.status,
  depth: r.depth,
  retryOfId: r.retryOfId,
  cancelRequested: r.cancelRequested,
  errorSummary: r.errorSummary,
  triggerSummary: r.triggerPayload,
  resumeAt: r.resumeAt,
  createdAt: r.createdAt,
  startedAt: r.startedAt,
  completedAt: r.completedAt,
});

const stepOut = (s: WorkflowStepRun) => ({
  id: s.id,
  nodeId: s.nodeId,
  attempt: s.attempt,
  status: s.status,
  inputSummary: s.inputSummary,
  outputSummary: s.outputSummary,
  errorMessage: s.errorMessage,
  startedAt: s.startedAt,
  completedAt: s.completedAt,
});

// --- Helpers --------------------------------------------------------------------------------------

const getWorkflow = (projectId: string, workflowId: string) => prisma.workflow.findFirst({ where: { id: workflowId, projectId } });

// Quota checks are count-then-write, so they run SERIALIZABLE: when two creates or activations race for the
// last free slot, Postgres aborts one (P2034) and it is re-run against the committed count.
const serializable = async <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(fn, { ...TX_OPTIONS, isolationLevel: 'Serializable' });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2034' || attempt >= 5) throw err;
    }
  }
};

const logActivity = (projectId: string, userId: string, action: 'WORKFLOW_PUBLISHED' | 'WORKFLOW_ACTIVATED' | 'WORKFLOW_DEACTIVATED', details: string) =>
  prisma.activity.create({ data: { projectId, userId, action, details } });

// Integrations the definition uses that are not a connected Slack integration of this project.
const brokenIntegrations = async (projectId: string, def: WorkflowDefinition): Promise<string[]> => {
  const used = def.nodes
    .filter((n) => n.type === 'action.slack.send_message')
    .map((n) => (n.config as { integrationId: string }).integrationId);
  const broken: string[] = [];
  for (const integrationId of new Set(used)) {
    if (!(await prisma.integration.findFirst({ where: connectedSlackWhere(projectId, integrationId), select: { id: true } }))) {
      broken.push(integrationId);
    }
  }
  return broken;
};

// Checks the version that will run: valid, its integrations connected, and its creator still a member.
const activationProblem = async (w: Workflow, definition: unknown): Promise<{ error: string; integrations?: string[] } | null> => {
  const parsed = validateDefinition(definition);
  if (!parsed.ok) return { error: 'The published version is no longer valid; publish a new one' };
  const integrations = await brokenIntegrations(w.projectId, parsed.definition);
  if (integrations.length) return { error: 'A Slack integration this workflow uses is missing or disconnected', integrations };
  if (!w.createdById || !(await access.isProjectMember(w.createdById, w.projectId))) {
    return { error: 'The workflow creator is no longer a project member' };
  }
  return null;
};

const pageCursor = (cursor: string | undefined, res: Response) => {
  if (cursor === undefined) return { ok: true as const, value: null };
  const value = decodeCursor(cursor);
  if (!value) res.status(400).json({ error: 'Invalid cursor' });
  return value ? { ok: true as const, value } : { ok: false as const };
};

// --- Routes ---------------------------------------------------------------------------------------

const router = express.Router({ mergeParams: true });
const { limits } = security;
const read = [authMiddleware, roles.requireRole('ADMIN', 'MEMBER')];
// Owner maps to ADMIN in requireRole. The limiter runs after auth so it can key by user.
const write = [authMiddleware, roles.requireRole('ADMIN'), limits.workflowWrite];

// Builder lookups: any member reads; a non-member and an unknown project get the same 404 (no existence oracle).
const memberOrNotFound = (req: Request, res: Response, next: NextFunction) => {
  const parsed = params.safeParse(req.params);
  const allowed = parsed.success ? access.isProjectMember((req as AuthedRequest).user.userId, parsed.data.projectId) : Promise.resolve(false);
  allowed.then((ok: boolean) => (ok ? next() : res.status(404).json({ error: 'Project not found' })), next);
};
const builderRead = [authMiddleware, memberOrNotFound];

router.get('/workflow-catalog', ...builderRead, (_req, res) => {
  res.json(getCatalog());
});

// Connected Slack integrations for the Slack node picker: id and display name only, never credentials.
router.get('/workflow-integrations', ...builderRead, handle(async (req, res) => {
  const { projectId } = ids(req);
  const rows = await prisma.integration.findMany({
    where: connectedSlackInProject(projectId),
    select: { id: true, name: true, channelName: true },
    orderBy: { createdAt: 'asc' },
  });
  res.json({ items: rows.map((r) => ({ id: r.id, provider: 'SLACK', displayName: r.channelName ? `#${r.channelName}` : r.name ?? 'Slack' })) });
}));

router.get('/workflows', ...read, handle(async (req, res) => {
  const { projectId } = ids(req);
  const q = parse(workflowListQuery, req.query, res);
  if (!q) return;
  const cursor = pageCursor(q.cursor, res);
  if (!cursor.ok) return;
  const page = await listWorkflowsPage(projectId, { status: q.status, cursor: cursor.value, take: q.limit });
  res.json({ items: page.items.map((w) => workflowOut(w)), nextCursor: page.nextCursor });
}));

router.post('/workflows', ...write, handle(async (req, res) => {
  const { projectId } = ids(req);
  const body = parse(createBody, req.body, res);
  if (!body) return;
  const checked = checkDraft(body.definition, res);
  if (!checked) return;
  const created = await serializable(async (tx) => {
    const count = await tx.workflow.count({ where: { projectId, status: { not: 'ARCHIVED' } } });
    if (count >= WORKFLOW_API_LIMITS.maxWorkflowsPerProject) return null;
    return tx.workflow.create({
      data: { projectId, name: body.name, description: body.description, createdById: req.user.userId, draft: body.definition as Prisma.InputJsonValue },
    });
  });
  if (!created) return res.status(409).json({ error: `A project can have at most ${WORKFLOW_API_LIMITS.maxWorkflowsPerProject} workflows` });
  res.status(201).json({ workflow: workflowOut(created, true), ...checked });
}));

router.get('/workflows/:workflowId', ...read, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  const w = await getWorkflow(projectId, workflowId);
  if (!w) return notFound(res, 'Workflow');
  // The builder shows what publish would reject as soon as it opens the draft.
  const checked = w.draft === null ? null : validateDraft(w.draft, runLimits);
  const validation = checked ? (checked.ok ? checked.validation : checked.errors) : [];
  res.json({ workflow: workflowOut(w, true), validation });
}));

// Saves the draft only; running versions are immutable and change only on publish.
router.put('/workflows/:workflowId', ...write, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  const body = parse(updateBody, req.body, res);
  if (!body) return;
  const checked = checkDraft(body.definition, res);
  if (!checked) return;
  const { definition, ...fields } = body;
  const w = await updateWorkflow(projectId, workflowId, { ...fields, draft: definition as Prisma.InputJsonValue | undefined });
  if (!w) return notFound(res, 'Workflow');
  res.json({ workflow: workflowOut(w, true), ...checked });
}));

router.post('/workflows/:workflowId/publish', ...write, limits.workflowPublish, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  if (!parse(emptyBody, req.body, res)) return;
  const w = await getWorkflow(projectId, workflowId);
  if (!w) return notFound(res, 'Workflow');
  if (w.draft === null) return res.status(409).json({ error: 'Save a draft before publishing' });
  const result = validate(w.draft);
  if (!result.ok) return res.status(400).json({ error: 'Invalid workflow definition', errors: result.errors });
  // An ACTIVE workflow runs its latest version, so publishing must not slip in a broken integration.
  if (w.status === 'ACTIVE') {
    const integrations = await brokenIntegrations(projectId, result.definition);
    if (integrations.length) return res.status(409).json({ error: 'A Slack integration this workflow uses is missing or disconnected', integrations });
  }
  const version = await publishVersion(projectId, workflowId, { definition: result.definition as Prisma.InputJsonValue, publishedById: req.user.userId });
  if (!version) return notFound(res, 'Workflow');
  await logActivity(projectId, req.user.userId, 'WORKFLOW_PUBLISHED', `Published workflow "${w.name}" version ${version.versionNumber}`);
  res.status(201).json({ version: { versionNumber: version.versionNumber, publishedAt: version.publishedAt }, warnings: result.warnings });
}));

router.post('/workflows/:workflowId/activate', ...write, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  if (!parse(emptyBody, req.body, res)) return;
  const w = await getWorkflow(projectId, workflowId);
  if (!w) return notFound(res, 'Workflow');
  const latest = await prisma.workflowVersion.findFirst({ where: { workflowId, workflow: { projectId } }, orderBy: { versionNumber: 'desc' } });
  if (!latest) return res.status(409).json({ error: 'Publish a version before activating' });
  const problem = await activationProblem(w, latest.definition);
  if (problem) return res.status(409).json(problem);
  const activated = await serializable(async (tx) => {
    const active = await tx.workflow.count({ where: { projectId, status: 'ACTIVE', id: { not: workflowId } } });
    if (active >= WORKFLOW_API_LIMITS.maxActiveWorkflowsPerProject) return null;
    return tx.workflow.update({ where: { id: workflowId, projectId }, data: { status: 'ACTIVE' } });
  });
  if (!activated) return res.status(409).json({ error: `A project can have at most ${WORKFLOW_API_LIMITS.maxActiveWorkflowsPerProject} active workflows` });
  if (w.status !== 'ACTIVE') await logActivity(projectId, req.user.userId, 'WORKFLOW_ACTIVATED', `Activated workflow "${w.name}"`);
  res.json({ workflow: workflowOut(activated) });
}));

router.post('/workflows/:workflowId/deactivate', ...write, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  if (!parse(emptyBody, req.body, res)) return;
  const { count } = await prisma.workflow.updateMany({ where: { id: workflowId, projectId, status: 'ACTIVE' }, data: { status: 'INACTIVE' } });
  const w = await getWorkflow(projectId, workflowId);
  if (!w) return notFound(res, 'Workflow');
  if (!count) return res.status(409).json({ error: 'The workflow is not active' });
  await logActivity(projectId, req.user.userId, 'WORKFLOW_DEACTIVATED', `Deactivated workflow "${w.name}"`);
  res.json({ workflow: workflowOut(w) });
}));

// Dry run on a caller-supplied sample: simulateRun writes nothing, calls no integration, decrypts nothing
// and creates no run row (so it never counts toward run limits).
router.post('/workflows/:workflowId/test', ...write, limits.workflowTest, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  const body = parse(testBody, req.body, res);
  if (!body) return;
  const w = await getWorkflow(projectId, workflowId);
  if (!w) return notFound(res, 'Workflow');
  const source = body.source === 'draft'
    ? w.draft
    : (await prisma.workflowVersion.findFirst({ where: { workflowId, workflow: { projectId } }, orderBy: { versionNumber: 'desc' } }))?.definition;
  if (source === null || source === undefined) return res.status(409).json({ error: `No ${body.source} definition to test` });
  const result = validate(source);
  if (!result.ok) return res.status(400).json({ error: 'Invalid workflow definition', errors: result.errors });
  // The sample is pinned to this project, whatever projectId it claims.
  const payload = { ...(body.payload as Record<string, unknown>), projectId };
  let context: Record<string, unknown>;
  try {
    context = buildTriggerContext(result.definition.trigger.type, payload);
  } catch {
    return res.status(400).json({ error: `The sample payload does not match the "${result.definition.trigger.type}" trigger` });
  }
  if (!changedFieldMatches(result.definition, payload)) {
    return res.json({ triggered: false, reason: 'None of the trigger changedFields changed in the sample', steps: [], warnings: result.warnings });
  }
  const steps = await simulateRun(projectId, result.definition, context);
  res.json({ triggered: true, steps, warnings: result.warnings });
}));

router.get('/workflows/:workflowId/runs', ...read, handle(async (req, res) => {
  const { projectId, workflowId } = ids(req);
  const q = parse(runListQuery.omit({ workflowId: true }), req.query, res);
  if (!q) return;
  if (!(await getWorkflow(projectId, workflowId))) return notFound(res, 'Workflow');
  const cursor = pageCursor(q.cursor, res);
  if (!cursor.ok) return;
  const page = await listRunsPage(projectId, {
    workflowId, status: q.status, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, cursor: cursor.value, take: q.limit,
  });
  res.json({ items: page.items.map(runOut), nextCursor: page.nextCursor });
}));

router.get('/runs', ...read, handle(async (req, res) => {
  const { projectId } = ids(req);
  const q = parse(runListQuery, req.query, res);
  if (!q) return;
  const cursor = pageCursor(q.cursor, res);
  if (!cursor.ok) return;
  const page = await listRunsPage(projectId, {
    workflowId: q.workflowId, status: q.status, from: q.from ? new Date(q.from) : undefined, to: q.to ? new Date(q.to) : undefined, cursor: cursor.value, take: q.limit,
  });
  res.json({ items: page.items.map(runOut), nextCursor: page.nextCursor });
}));

const getRun = (projectId: string, runId: string) =>
  prisma.workflowRun.findFirst({ where: { id: runId, projectId }, include: { version: { select: { versionNumber: true } } } });

router.get('/runs/:runId', ...read, handle(async (req, res) => {
  const { projectId, runId } = ids(req);
  const run = await getRun(projectId, runId);
  if (!run) return notFound(res, 'Run');
  res.json({ run: runOut(run) });
}));

router.get('/runs/:runId/steps', ...read, handle(async (req, res) => {
  const { projectId, runId } = ids(req);
  if (!(await getRun(projectId, runId))) return notFound(res, 'Run');
  const steps = await prisma.workflowStepRun.findMany({ where: { runId, run: { projectId } }, orderBy: [{ startedAt: 'asc' }, { attempt: 'asc' }] });
  res.json({ steps: steps.map(stepOut) });
}));

// A new run on the same pinned version and stored context. Key `retry:<runId>` makes a run retryable once
// (the unique (workflowId, idempotencyKey) index settles concurrent retries); retry the retry after that.
router.post('/runs/:runId/retry', ...write, limits.workflowPublish, handle(async (req, res) => {
  const { projectId, runId } = ids(req);
  const body = parse(retryBody, req.body, res);
  if (!body) return;
  const run = await prisma.workflowRun.findFirst({
    where: { id: runId, projectId },
    include: { steps: { where: { status: 'NEEDS_REVIEW' }, select: { nodeId: true } } },
  });
  if (!run) return notFound(res, 'Run');
  if (run.status !== 'FAILED') return res.status(409).json({ error: 'Only failed runs can be retried' });
  if (!run.context) return res.status(409).json({ error: 'This run has no stored trigger data to retry with' });
  if (run.steps.length && body.confirm !== true) {
    return res.status(409).json({
      error: 'Steps need review: they may already have had an effect. Retry with confirm: true to run them again',
      code: 'NEEDS_REVIEW_CONFIRM',
      nodeIds: run.steps.map((s) => s.nodeId),
    });
  }
  const started = await startRun({
    projectId,
    workflowVersionId: run.workflowVersionId,
    idempotencyKey: `retry:${run.id}`,
    context: run.context as Record<string, unknown>,
    triggerPayload: run.triggerPayload,
    depth: run.depth,
    retryOfId: run.id,
  });
  if (!started) return notFound(res, 'Run');
  if (!started.created) return res.status(409).json({ error: 'This run was already retried', retryRunId: started.run.id });
  if (started.rejected) return res.status(429).json({ error: started.rejected, retryRunId: started.run.id });
  const fresh = await getRun(projectId, started.run.id);
  res.status(201).json({ run: fresh && runOut(fresh) });
}));

router.post('/runs/:runId/cancel', ...write, handle(async (req, res) => {
  const { projectId, runId } = ids(req);
  if (!parse(emptyBody, req.body, res)) return;
  if (await requestCancel(projectId, runId)) {
    const run = await getRun(projectId, runId);
    return res.status(202).json({ run: run && runOut(run) });
  }
  if (!(await getRun(projectId, runId))) return notFound(res, 'Run');
  res.status(409).json({ error: 'The run has already finished' });
}));

export default router;
