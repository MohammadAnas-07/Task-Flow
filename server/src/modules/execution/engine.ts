// Workflow execution engine. A run executes one node per queue job; everything the next job needs is in
// Postgres (the run, its pinned version, its step rows), so a job that is delivered twice or after a
// worker crash picks up from the stored state and never re-runs a finished step.
//
// Job ids are deterministic per step outcome (`<stepRunId>-next|retry|resume`), so a duplicate enqueue
// is ignored by BullMQ while the first copy is queued; the database checks cover the rest.
import { UnrecoverableError } from 'bullmq';
import type { WorkflowRun, WorkflowStepRun, WorkflowVersion } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import logger from '../../lib/logger.js';
import { enqueue, isQueueConfigured } from '../queues/index.ts';
import { TRIGGER_ID, validateDefinition, type WorkflowDefinition } from '../workflows/definition.ts';
import { getNodeDefinition, type NodeResult } from '../workflows/nodes.ts';
import { renderTemplate } from '../workflows/template.ts';
import { SUMMARY_MAX_BYTES, createRun, recordStepRun, settleStepRun, updateStepRun } from '../workflows/repository.ts';
import { StepNotRunningError, executors, simulators, type ExecutionRuntime } from './executors.ts';
import { redact, redactText } from './redact.ts';
import { cancelIfRequested, isTerminal, transition } from './runState.ts';

export const EXECUTION_QUEUE = 'workflow-execution';

const envInt = (name: string, fallback: number): number => {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

// Defaults, overridable by env. Mutable so tests can tighten them.
export const EXECUTION_LIMITS = {
  maxStepsPerRun: envInt('WORKFLOW_MAX_STEPS_PER_RUN', 100), // step attempts, retries included
  maxRunDurationMs: envInt('WORKFLOW_MAX_RUN_DURATION_MS', 8 * 24 * 60 * 60 * 1000), // above the 7-day max delay
  maxConcurrentRunsPerProject: envInt('WORKFLOW_MAX_CONCURRENT_RUNS', 10), // QUEUED + RUNNING
  maxRunsPerProjectPerHour: envInt('WORKFLOW_MAX_RUNS_PER_HOUR', 200),
  stepTimeoutMs: 30_000, // under the 60 s queue job timeout
  maxAttempts: 3,
  retryBaseMs: 5_000, // backoff: base * 2^(attempt-1)
  staleAfterMs: 15 * 60 * 1000, // recovery sweep re-queues unfinished runs idle this long
};

export type RunJob = { projectId: string; runId: string };

type LoadedRun = WorkflowRun & { version: WorkflowVersion; steps: WorkflowStepRun[] };

// Queue the job, or without Redis (local dev) run it in-process; delays then do not survive a restart.
const schedule = async (job: RunJob, jobId: string, delayMs = 0): Promise<void> => {
  if (!isQueueConfigured()) {
    setTimeout(() => {
      processRun(job).catch((err: unknown) => logger.warn({ err, runId: job.runId }, 'Inline workflow step failed'));
    }, delayMs).unref();
    return;
  }
  await enqueue(EXECUTION_QUEUE, job, { jobId, delay: Math.max(0, delayMs) });
};

// QUEUED first, then enqueue: if Redis is down the run waits as QUEUED and the recovery sweep queues it.
const queueRun = async (projectId: string, runId: string, jobId: string): Promise<void> => {
  if (!(await transition(projectId, runId, 'QUEUED'))) return;
  try {
    await schedule({ projectId, runId }, jobId);
  } catch (err) {
    logger.warn({ err, runId }, 'Workflow run not queued, left for the recovery sweep');
  }
};

const admissionProblem = async (projectId: string, runId: string): Promise<string | null> => {
  const [active, lastHour] = await Promise.all([
    prisma.workflowRun.count({ where: { projectId, id: { not: runId }, status: { in: ['QUEUED', 'RUNNING'] } } }),
    prisma.workflowRun.count({ where: { projectId, id: { not: runId }, createdAt: { gte: new Date(Date.now() - 3_600_000) } } }),
  ]);
  if (active >= EXECUTION_LIMITS.maxConcurrentRunsPerProject) {
    return `Rejected: the project already has ${EXECUTION_LIMITS.maxConcurrentRunsPerProject} concurrent runs`;
  }
  if (lastHour >= EXECUTION_LIMITS.maxRunsPerProjectPerHour) {
    return `Rejected: the project reached ${EXECUTION_LIMITS.maxRunsPerProjectPerHour} runs per hour`;
  }
  return null;
};

export type StartRunInput = {
  projectId: string;
  workflowVersionId: string;
  idempotencyKey: string; // eventId + workflowId: a duplicate event finds the existing run
  // Whitelisted trigger context (workflows/triggers.ts: no emails or tokens), stored as is so templates see
  // real values. Never stored as a truncated preview: over the cap the run is rejected instead.
  context: Record<string, unknown>;
  triggerPayload?: unknown;
  depth?: number;
  retryOfId?: string;
};

// Creates the run (idempotent) and queues it, or rejects it over a limit. Null when the version is not in the project.
export const startRun = async (input: StartRunInput) => {
  const { projectId, workflowVersionId, idempotencyKey, context, triggerPayload, depth, retryOfId } = input;
  const contextBytes = Buffer.byteLength(JSON.stringify(context));
  const fits = contextBytes <= SUMMARY_MAX_BYTES;
  const result = await createRun(projectId, {
    workflowVersionId,
    idempotencyKey,
    context: fits ? context : undefined,
    depth,
    retryOfId,
    triggerPayload: redact(triggerPayload),
  });
  if (!result?.created) return result && { ...result, rejected: null };
  const rejected = fits
    ? await admissionProblem(projectId, result.run.id)
    : `Rejected: the trigger data is ${contextBytes} bytes, over the ${SUMMARY_MAX_BYTES} byte limit`;
  if (rejected) await transition(projectId, result.run.id, 'FAILED', { errorSummary: rejected });
  else await queueRun(projectId, result.run.id, `${result.run.id}-start`);
  return { ...result, rejected };
};

// Cancel now if nothing is executing; otherwise flag it and the worker stops before the next step.
// True when the run was unfinished (the cancel will happen), false when it is finished or not in the project.
export const requestCancel = async (projectId: string, runId: string): Promise<boolean> => {
  const { count } = await prisma.workflowRun.updateMany({
    where: { id: runId, projectId, status: { in: ['PENDING', 'QUEUED', 'RUNNING', 'WAITING'] } },
    data: { cancelRequested: true },
  });
  if (count === 0) return false;
  await transition(projectId, runId, 'CANCELLED', {}, ['PENDING', 'QUEUED', 'WAITING']);
  return true;
};

const failRun = async (run: RunJob, reason: string, deadLetter: boolean): Promise<void> => {
  await transition(run.projectId, run.runId, 'FAILED', { errorSummary: reason });
  logger.warn({ runId: run.runId, reason: redactText(reason) }, 'Workflow run failed');
  // The job ends in BullMQ's failed set (kept 7 days): that is the dead-letter record next to the FAILED run.
  if (deadLetter) throw new UnrecoverableError(redactText(reason));
};

// Topological order of the node ids (Kahn; the definition is already validated as acyclic).
const topoOrder = (def: WorkflowDefinition): string[] => {
  const indegree = new Map(def.nodes.map((n) => [n.id, 0]));
  for (const e of def.edges) if (e.source !== TRIGGER_ID) indegree.set(e.target, (indegree.get(e.target) ?? 0) + 1);
  const ready = def.nodes.filter((n) => indegree.get(n.id) === 0).map((n) => n.id);
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift() as string;
    order.push(id);
    for (const e of def.edges) {
      if (e.source !== id) continue;
      const left = (indegree.get(e.target) as number) - 1;
      indegree.set(e.target, left);
      if (left === 0) ready.push(e.target);
    }
  }
  return order;
};

const latestByNode = (steps: WorkflowStepRun[]): Map<string, WorkflowStepRun> => {
  const latest = new Map<string, WorkflowStepRun>();
  for (const s of steps) if ((latest.get(s.nodeId)?.attempt ?? 0) < s.attempt) latest.set(s.nodeId, s);
  return latest;
};

// The first node, in topological order, that has not succeeded and has an active incoming edge (its
// source succeeded and, for a condition, took that handle). Every earlier node is then finished or
// unreachable for good, because its own sources come earlier still.
// shortcut: one node at a time, branches run one after another; add parallel steps with a join if runs get slow.
const nextNode = (def: WorkflowDefinition, latest: Map<string, WorkflowStepRun>): string | null => {
  const succeeded = (id: string) => id === TRIGGER_ID || latest.get(id)?.status === 'SUCCEEDED';
  const handleOf = (id: string) => (latest.get(id)?.outputSummary as { handle?: string } | null)?.handle;
  for (const id of topoOrder(def)) {
    if (succeeded(id)) continue;
    const active = def.edges.some(
      (e) => e.target === id && succeeded(e.source) && (e.sourceHandle === undefined || e.sourceHandle === handleOf(e.source))
    );
    if (active) return id;
  }
  return null;
};

// Template context: the stored trigger context plus each finished step's (redacted) output summary.
const buildContext = (run: LoadedRun, latest: Map<string, WorkflowStepRun>): Record<string, unknown> => {
  const steps: Record<string, unknown> = {};
  for (const [id, s] of latest) if (s.status === 'SUCCEEDED') steps[id] = s.outputSummary ?? {};
  return { ...((run.context as Record<string, unknown> | null) ?? {}), steps };
};

// Action configs may hold {{templates}} in their top-level strings; conditions read the context directly.
// Substituted values are escaped for the executor's target format (Slack), the author's own text is not.
const renderConfig = (type: string, config: unknown, context: Record<string, unknown>, escape?: 'slack'): unknown => {
  if (getNodeDefinition(type)?.kind !== 'action' || !config || typeof config !== 'object') return config;
  return Object.fromEntries(
    Object.entries(config).map(([k, v]) => [k, typeof v === 'string' ? renderTemplate(v, context, { escape }).text : v])
  );
};

// uncertain: the executor threw or timed out instead of returning, so an external call may have gone through.
type Outcome = NodeResult | { status: 'failed'; error: string; retryable: boolean; uncertain: true };

const withTimeout = async (work: Promise<NodeResult>, ms: number): Promise<Outcome> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'failed', error: `Timed out after ${ms} ms`, retryable: true, uncertain: true }), ms);
  });
  try {
    const thrown = work.catch((err: Error) => ({ status: 'failed' as const, error: String(err?.message ?? err), retryable: true, uncertain: true as const }));
    return await Promise.race([thrown, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const backoffMs = (attempt: number) => EXECUTION_LIMITS.retryBaseMs * 2 ** (attempt - 1);

// Called when settleStepRun lost the race: someone else finished the step. If that was a success (a
// transactional executor committing after its timeout fired), move on; the job id dedupes the winner's own copy.
const lostSettle = async (job: RunJob, stepRunId: string): Promise<void> => {
  const step = await prisma.workflowStepRun.findUnique({ where: { id: stepRunId }, select: { status: true } });
  if (step?.status === 'SUCCEEDED') await schedule(job, `${stepRunId}-next`);
};

const runNode = async (run: LoadedRun, def: WorkflowDefinition, nodeId: string, prev: WorkflowStepRun | undefined) => {
  const job = { projectId: run.projectId, runId: run.id };
  const node = def.nodes.find((n) => n.id === nodeId)!;
  const executor = executors[node.type];
  if (!executor) return failRun(job, `Node "${nodeId}": no executor for type "${node.type}"`, true);
  const maxAttempts = executor.maxAttempts ?? EXECUTION_LIMITS.maxAttempts;

  let attempt = 1;
  if (prev) {
    if (prev.status === 'RUNNING') {
      // A worker stopped mid-step (or is still in it: a re-delivered job): the attempt has no recorded result.
      if (executor.sideEffect === 'external') {
        const settled = await settleStepRun(run.projectId, prev.id, {
          status: 'NEEDS_REVIEW',
          errorMessage: 'Interrupted during an external call; it may or may not have happened',
        });
        if (!settled) return lostSettle(job, prev.id);
        return failRun(job, `Step "${nodeId}" needs review: interrupted during an external call, not retried`, true);
      }
      // Conditional: a transactional executor still running then fails its own step write and rolls back.
      const settled = await settleStepRun(run.projectId, prev.id, { status: 'FAILED', errorMessage: 'Interrupted: the worker stopped mid-step' });
      if (!settled) return lostSettle(job, prev.id);
    }
    attempt = prev.attempt + 1;
    if (attempt > maxAttempts) return failRun(job, `Step "${nodeId}" failed after ${prev.attempt} attempts`, true);
  }

  const context = buildContext(run, latestByNode(run.steps));
  const config = renderConfig(node.type, node.config ?? {}, context, executor.escape);
  const recorded = await recordStepRun(run.projectId, run.id, { nodeId, attempt, status: 'RUNNING', startedAt: new Date(), inputSummary: redact(config) });
  if (!recorded?.created) return; // another delivery of this job already owns this attempt
  const step = recorded.stepRun;

  const runtime: ExecutionRuntime = {
    projectId: run.projectId,
    workflowId: run.workflowId,
    runId: run.id,
    stepRunId: step.id,
    depth: run.depth,
    completeStep: async (tx, output) => {
      if (!(await settleStepRun(run.projectId, step.id, { status: 'SUCCEEDED', outputSummary: redact(output) }, tx))) {
        throw new StepNotRunningError();
      }
    },
  };
  const result = await withTimeout(executor.execute(context, config, runtime), executor.timeoutMs ?? EXECUTION_LIMITS.stepTimeoutMs);

  if (result.status === 'succeeded') {
    // A transactional executor already settled the step inside its own transaction (runtime.completeStep).
    if (executor.sideEffect !== 'transactional') {
      const output = result.handle === undefined ? result.output : { ...result.output, handle: result.handle };
      if (!(await settleStepRun(run.projectId, step.id, { status: 'SUCCEEDED', outputSummary: redact(output) }))) return;
    }
    return schedule(job, `${step.id}-next`);
  }
  if (result.status === 'waiting') {
    const resumeAt = new Date(result.resumeAt ?? Date.now());
    await updateStepRun(run.projectId, step.id, { status: 'WAITING' });
    if (!(await transition(run.projectId, run.id, 'WAITING', { resumeAt }))) {
      await cancelIfRequested(run.projectId, run.id); // a cancel arrived while this step ran
      return;
    }
    return schedule(job, `${step.id}-resume`, resumeAt.getTime() - Date.now());
  }

  const error = redactText(result.error);
  const review = ('uncertain' in result && executor.sideEffect === 'external') || ('needsReview' in result && result.needsReview);
  if (review) {
    const message = 'uncertain' in result ? `${error}; outcome unknown` : error;
    if (!(await settleStepRun(run.projectId, step.id, { status: 'NEEDS_REVIEW', errorMessage: message }))) return lostSettle(job, step.id);
    return failRun(job, `Step "${nodeId}" needs review: ${message}, not retried`, true);
  }
  if (!(await settleStepRun(run.projectId, step.id, { status: 'FAILED', errorMessage: error }))) return lostSettle(job, step.id);
  if (result.retryable && attempt < maxAttempts) return schedule(job, `${step.id}-retry`, backoffMs(attempt));
  return failRun(job, `Step "${nodeId}" failed after ${attempt} attempt${attempt === 1 ? '' : 's'}: ${error}`, true);
};

// Queue processor: settles a due delay, then runs the next node. A no-op for finished, foreign or missing runs.
export const processRun = async ({ projectId, runId }: RunJob): Promise<void> => {
  const run = await prisma.workflowRun.findFirst({
    where: { id: runId, projectId },
    include: { version: true, steps: true },
  });
  if (!run || isTerminal(run.status) || run.status === 'PENDING') return;
  const job = { projectId, runId };
  if (run.cancelRequested) {
    await cancelIfRequested(projectId, runId);
    return;
  }
  if (Date.now() - run.createdAt.getTime() > EXECUTION_LIMITS.maxRunDurationMs) {
    return failRun(job, `Run exceeded the maximum duration of ${Math.round(EXECUTION_LIMITS.maxRunDurationMs / 3_600_000)} h`, false);
  }

  if (run.status === 'WAITING') {
    if (run.resumeAt && run.resumeAt.getTime() > Date.now()) return; // early copy; the delayed job comes later
    const waiting = run.steps.find((s) => s.status === 'WAITING');
    // Step first: a crash between the two leaves WAITING + finished step, which the next delivery resumes.
    if (waiting) {
      await updateStepRun(projectId, waiting.id, { status: 'SUCCEEDED', completedAt: new Date() });
      waiting.status = 'SUCCEEDED';
    }
  }
  const startedAt = run.status === 'QUEUED' ? new Date() : undefined;
  if (!(await transition(projectId, runId, 'RUNNING', { startedAt }))) {
    await cancelIfRequested(projectId, runId); // lost to a cancel; otherwise another worker owns it or it finished
    return;
  }

  // Re-validate the pinned version as a whole, never a single node's config.
  const parsed = validateDefinition(run.version.definition);
  if (!parsed.ok) return failRun(job, `The pinned workflow version is no longer valid: ${parsed.errors[0]?.message}`, false);

  if (run.steps.length >= EXECUTION_LIMITS.maxStepsPerRun) {
    return failRun(job, `Run reached the limit of ${EXECUTION_LIMITS.maxStepsPerRun} steps`, false);
  }
  const latest = latestByNode(run.steps);
  const nodeId = nextNode(parsed.definition, latest);
  if (!nodeId) {
    await transition(projectId, runId, 'SUCCEEDED');
    return;
  }
  return runNode(run, parsed.definition, nodeId, latest.get(nodeId));
};

// Hourly (inside the Neon DB wake): re-queue runs a lost job left behind. Unfinished runs idle past
// staleAfterMs (failed enqueue, job dead-lettered by infrastructure errors) and WAITING runs past resumeAt.
export const recoverRuns = async (): Promise<number> => {
  const now = Date.now();
  const runs = await prisma.workflowRun.findMany({
    where: {
      OR: [
        { status: { in: ['PENDING', 'QUEUED', 'RUNNING'] }, updatedAt: { lt: new Date(now - EXECUTION_LIMITS.staleAfterMs) } },
        { status: 'WAITING', resumeAt: { lt: new Date(now - 5 * 60_000) } },
      ],
    },
    select: { id: true, projectId: true, status: true },
    take: 500,
  });
  const slot = Math.floor(now / EXECUTION_LIMITS.staleAfterMs);
  let queued = 0;
  for (const run of runs) {
    try {
      if (run.status === 'PENDING') await queueRun(run.projectId, run.id, `${run.id}-sweep-${slot}`);
      else await schedule({ projectId: run.projectId, runId: run.id }, `${run.id}-sweep-${slot}`);
      queued += 1;
    } catch (err) {
      logger.warn({ err, runId: run.id }, 'Workflow recovery enqueue failed');
    }
  }
  if (runs.length) logger.info({ found: runs.length, queued }, 'Workflow run recovery sweep');
  return queued;
};

export type SimulatedStep = { nodeId: string; type: string; status: 'SUCCEEDED' | 'FAILED'; input: unknown; output?: unknown; error?: string };

// Dry run for the test endpoint: walks the graph in memory with the same ordering, templating and
// conditions as processRun, but side-effecting nodes go through `simulators`. Writes nothing, creates no
// run row (so it never counts toward run limits), enqueues nothing.
export const simulateRun = async (projectId: string, def: WorkflowDefinition, triggerContext: Record<string, unknown>): Promise<SimulatedStep[]> => {
  const latest = new Map<string, WorkflowStepRun>();
  const out: SimulatedStep[] = [];
  for (let nodeId = nextNode(def, latest); nodeId; nodeId = nextNode(def, latest)) {
    const node = def.nodes.find((n) => n.id === nodeId) as WorkflowDefinition['nodes'][number];
    const executor = executors[node.type];
    const steps: Record<string, unknown> = {};
    for (const [id, s] of latest) steps[id] = s.outputSummary ?? {};
    const context = { ...triggerContext, steps };
    const config = renderConfig(node.type, node.config ?? {}, context, executor?.escape);
    const simulate = simulators[node.type];
    let result: NodeResult;
    if (simulate) result = await simulate(config, projectId);
    else if (executor?.sideEffect === 'none') result = await executor.execute(context, config, {} as ExecutionRuntime);
    else result = { status: 'failed', error: `No dry run for "${node.type}"`, retryable: false };
    if (result.status !== 'succeeded') {
      out.push({ nodeId, type: node.type, status: 'FAILED', input: redact(config), error: redactText(result.status === 'failed' ? result.error : 'waits') });
      break;
    }
    const output = result.handle === undefined ? result.output : { ...result.output, handle: result.handle };
    out.push({ nodeId, type: node.type, status: 'SUCCEEDED', input: redact(config), output: redact(output) });
    latest.set(nodeId, { nodeId, attempt: 1, status: 'SUCCEEDED', outputSummary: (output ?? {}) as object } as WorkflowStepRun);
  }
  return out;
};
