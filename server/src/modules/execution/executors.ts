// Executors for node types in the registry (workflows/nodes.ts). The engine validates the definition
// before any executor runs, so `config` is already the parsed, valid config for that type.
import type { Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import access from '../../lib/access.js';
import taskService from '../../services/task.service.js';
import slack from '../../services/slack.service.js';
import type { NodeResult, WorkflowContext } from '../workflows/nodes.ts';
import { evaluateCondition, type Condition } from '../workflows/conditions.ts';
import { TX_OPTIONS, publish } from '../events/outbox.ts';

// none: pure, safe to re-run. transactional: its write commits with the step result, so re-running an
// unfinished attempt is safe. external: a call we cannot roll back; an unfinished attempt needs review.
export type SideEffect = 'none' | 'transactional' | 'external';

export type ExecutionRuntime = {
  projectId: string;
  workflowId: string;
  runId: string;
  stepRunId: string;
  depth: number;
  // Transactional executors call this inside their transaction: it marks the step SUCCEEDED, or throws
  // StepNotRunningError (rolling the write back) when another worker already settled this attempt.
  completeStep(tx: Prisma.TransactionClient, output?: Record<string, unknown>): Promise<void>;
};

export class StepNotRunningError extends Error {
  constructor() {
    super('The step was settled by another worker; this write was rolled back');
  }
}

// BLUEPRINT 6.4 execute(context, config), plus the runtime ids side effects need (idempotency keys, scoping).
export type NodeExecutor = {
  sideEffect: SideEffect;
  timeoutMs?: number;
  maxAttempts?: number;
  escape?: 'slack'; // how the engine escapes template values substituted into this node's config
  execute(context: WorkflowContext, config: unknown, runtime: ExecutionRuntime): Promise<NodeResult>;
};

type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';
type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH';
type TaskCreateConfig = { title: string; description?: string; status?: TaskStatus; priority?: TaskPriority; assigneeId?: string; dueInDays?: number };
type TaskUpdateConfig = { taskId: string; title?: string; status?: TaskStatus; priority?: TaskPriority; assigneeId?: string | null };

const failed = (error: string, extra: { needsReview?: boolean } = {}): NodeResult => ({ status: 'failed', error, retryable: false, ...extra });

// Task actions act as the workflow's creator, checked at run time: someone removed from the project since
// publishing must not keep writing to it through their workflow. No system user.
const workflowActor = async (runtime: ExecutionRuntime) => {
  const workflow = await prisma.workflow.findFirst({
    where: { id: runtime.workflowId, projectId: runtime.projectId },
    select: { name: true, createdById: true },
  });
  if (!workflow?.createdById || !(await access.isProjectMember(workflow.createdById, runtime.projectId))) return null;
  return { actorId: workflow.createdById, name: workflow.name };
};

const NOT_A_MEMBER = 'The workflow creator is no longer a project member';
const ASSIGNEE_NOT_A_MEMBER = 'The assignee is not a project member';

const origin = (runtime: ExecutionRuntime) => ({ runId: runtime.runId, workflowId: runtime.workflowId, depth: runtime.depth });

const logActivity = (tx: Prisma.TransactionClient, projectId: string, userId: string, action: 'TASK_CREATED' | 'TASK_UPDATED' | 'TASK_COMPLETED', details: string) =>
  tx.activity.create({ data: { projectId, userId, action, details } });

const createTask: NodeExecutor = {
  sideEffect: 'transactional',
  async execute(_context, config, runtime) {
    const c = config as TaskCreateConfig;
    const actor = await workflowActor(runtime);
    if (!actor) return failed(NOT_A_MEMBER, { needsReview: true });
    if (c.assigneeId && !(await access.isProjectMember(c.assigneeId, runtime.projectId))) return failed(ASSIGNEE_NOT_A_MEMBER);
    const { task, eventId } = await prisma.$transaction(async (tx) => {
      const written = await taskService.createTaskInTx(tx, {
        projectId: runtime.projectId,
        actorId: actor.actorId,
        origin: origin(runtime),
        data: {
          title: c.title,
          description: c.description,
          status: c.status ?? 'TODO',
          priority: c.priority ?? 'MEDIUM',
          assigneeId: c.assigneeId ?? null,
          dueDate: c.dueInDays === undefined ? null : new Date(Date.now() + c.dueInDays * 86_400_000),
        },
      });
      await logActivity(tx, runtime.projectId, actor.actorId, 'TASK_CREATED', `Created task "${written.task.title}" via workflow "${actor.name}"`);
      await runtime.completeStep(tx, { taskId: written.task.id });
      return written;
    }, TX_OPTIONS);
    publish(eventId);
    return { status: 'succeeded', output: { taskId: task.id } };
  },
};

const updateTask: NodeExecutor = {
  sideEffect: 'transactional',
  async execute(_context, config, runtime) {
    const { taskId, ...fields } = config as TaskUpdateConfig;
    const actor = await workflowActor(runtime);
    if (!actor) return failed(NOT_A_MEMBER, { needsReview: true });
    if (fields.assigneeId && !(await access.isProjectMember(fields.assigneeId, runtime.projectId))) return failed(ASSIGNEE_NOT_A_MEMBER);
    const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    const written = await prisma.$transaction(async (tx) => {
      // Scoped by project: a task id from another project reads as not found.
      const previous = await tx.task.findFirst({ where: { id: taskId, projectId: runtime.projectId } });
      if (!previous) return null;
      const result = await taskService.updateTaskInTx(tx, { projectId: runtime.projectId, actorId: actor.actorId, previous, data, origin: origin(runtime) });
      const action = result.statusChanged && data.status === 'DONE' ? 'TASK_COMPLETED' : 'TASK_UPDATED';
      await logActivity(tx, runtime.projectId, actor.actorId, action, `Updated task "${result.task.title}" via workflow "${actor.name}"`);
      await runtime.completeStep(tx, { taskId: result.task.id });
      return result;
    }, TX_OPTIONS);
    if (!written) return failed('Task not found in this project');
    publish(written.eventId);
    return { status: 'succeeded', output: { taskId: written.task.id } };
  },
};

const sendSlackMessage: NodeExecutor = {
  sideEffect: 'external',
  escape: 'slack',
  async execute(_context, config, runtime) {
    const { integrationId, message } = config as { integrationId: string; message: string };
    // Scoped by project: another project's integration reads as not found, so its credentials are never used.
    const integration = await prisma.integration.findFirst({ where: { id: integrationId, projectId: runtime.projectId, type: 'SLACK' } });
    if (!integration) return failed('Slack integration not found in this project');
    const sent: { ok: boolean; error?: string; retryable?: boolean; needsReview?: boolean } = await slack.sendSlackMessage(integration, message);
    if (!sent.ok) {
      return { status: 'failed', error: sent.error ?? 'Slack rejected the message', retryable: sent.retryable === true, needsReview: sent.needsReview === true };
    }
    return { status: 'succeeded', output: { sent: true } };
  },
};

// A project's connected Slack integration, decided without loading or decrypting the token: a webhook, or a
// stored token plus a channel (what slack.service sendSlackMessage needs to post).
export const connectedSlackInProject = (projectId: string): Prisma.IntegrationWhereInput => ({
  projectId,
  type: 'SLACK',
  OR: [{ webhookUrl: { not: null } }, { channelId: { not: null }, encryptedAccessToken: { not: '' } }],
});
export const connectedSlackWhere = (projectId: string, integrationId: string): Prisma.IntegrationWhereInput => ({
  ...connectedSlackInProject(projectId),
  id: integrationId,
});

// Dry-run (test endpoint) stand-ins for executors with side effects: read-only checks, then describe what
// WOULD happen. No task write, no Slack call, no credential decryption. Pure executors run as they are.
export const simulators: Record<string, (config: unknown, projectId: string) => Promise<NodeResult>> = {
  async 'action.task.create'(config) {
    const c = config as { title: string; status?: string; priority?: string; assigneeId?: string };
    return { status: 'succeeded', output: { simulated: true, wouldCreateTask: { title: c.title, status: c.status, priority: c.priority, assigneeId: c.assigneeId } } };
  },
  async 'action.task.update'(config, projectId) {
    const { taskId, ...fields } = config as { taskId: string } & Record<string, unknown>;
    const task = await prisma.task.findFirst({ where: { id: taskId, projectId }, select: { id: true } });
    if (!task) return failed('Task not found in this project');
    return { status: 'succeeded', output: { simulated: true, wouldUpdateTask: taskId, fields: Object.keys(fields) } };
  },
  async 'action.slack.send_message'(config, projectId) {
    const { integrationId, message } = config as { integrationId: string; message: string };
    const integration = await prisma.integration.findFirst({ where: connectedSlackWhere(projectId, integrationId), select: { channelName: true } });
    if (!integration) return failed('No connected Slack integration with this id in the project');
    return { status: 'succeeded', output: { simulated: true, wouldPostTo: integration.channelName ?? 'Slack', message } };
  },
  async 'flow.delay'(config) {
    return { status: 'succeeded', output: { simulated: true, wouldWaitSeconds: (config as { seconds: number }).seconds } };
  },
};

export const executors: Record<string, NodeExecutor> = {
  'action.task.create': createTask,
  'action.task.update': updateTask,
  'action.slack.send_message': sendSlackMessage,
  condition: {
    sideEffect: 'none',
    maxAttempts: 1,
    async execute(context, config) {
      const result = evaluateCondition(config as Condition, context);
      return { status: 'succeeded', output: { result }, handle: result ? 'true' : 'false' };
    },
  },
  // Parks the run; a delayed queue job resumes it, so no worker sleeps.
  'flow.delay': {
    sideEffect: 'none',
    maxAttempts: 1,
    async execute(_context, config) {
      const { seconds } = config as { seconds: number };
      return { status: 'waiting', resumeAt: new Date(Date.now() + seconds * 1000).toISOString() };
    },
  },
  end: {
    sideEffect: 'none',
    async execute() {
      return { status: 'succeeded' };
    },
  },
};
