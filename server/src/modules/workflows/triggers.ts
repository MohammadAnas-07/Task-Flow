// Trigger registry: which outbox event starts which trigger type, the payload schema per trigger, and the
// template context built from it. The context holds whitelisted fields only (Zod strips the rest): no emails,
// no tokens, no comments, no editor state.
import { z } from 'zod';
import { checkInput } from './safeInput.ts';

export const WEBHOOK_BODY_LIMITS = { maxDepth: 10, maxEntries: 500, maxStringLength: 5000, maxKeyLength: 100 } as const;

const id = z.string().max(64);
const date = z.string().max(40).nullable(); // payloads are JSON round-tripped, so dates are ISO strings

const task = z.object({
  id,
  title: z.string().max(200),
  description: z.string().max(1000).nullable().optional(),
  status: z.string().max(32),
  priority: z.string().max(32),
  dueDate: date.optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  projectId: id,
  assigneeId: id.nullable().optional(),
  creatorId: id.optional(),
  createdAt: date.optional(),
  updatedAt: date.optional(),
  assignee: z.object({ id, name: z.string().max(200) }).nullable().optional(),
});

const taskEvent = z.object({
  projectId: id,
  actorId: id,
  task,
  statusChangedTo: z.string().max(32).nullable().optional(),
  changedFields: z.array(z.string().max(32)).max(20).optional(),
});

const webhookEvent = z.object({
  projectId: id,
  body: z.unknown().superRefine((body, ctx) => {
    const problem = checkInput(body, WEBHOOK_BODY_LIMITS);
    if (problem) ctx.addIssue({ code: 'custom', message: problem.message });
  }),
});

export type TriggerDefinition = {
  type: string;
  // Outbox event type that fires it; null when it is not fed by the outbox.
  eventType: string | null;
  payloadSchema: z.ZodType;
  buildContext(payload: unknown): Record<string, unknown>;
  // Template paths the context offers, for the builder's {{variable}} helper (a test keeps it in sync).
  variables: readonly string[];
};

const taskContext = (payload: z.infer<typeof taskEvent>) => {
  const { assignee, ...fields } = payload.task;
  return {
    task: fields,
    assignee: assignee ?? null,
    actor: { id: payload.actorId },
    project: { id: payload.projectId },
    change: { statusChangedTo: payload.statusChangedTo ?? null, changedFields: payload.changedFields ?? [] },
  };
};

const TASK_VARIABLES = [
  ...['id', 'title', 'description', 'status', 'priority', 'dueDate', 'tags', 'projectId', 'assigneeId', 'creatorId', 'createdAt', 'updatedAt'].map((f) => `task.${f}`),
  'assignee.id',
  'assignee.name',
  'actor.id',
  'project.id',
  'change.statusChangedTo',
  'change.changedFields',
];

const TRIGGERS: readonly TriggerDefinition[] = [
  { type: 'task.created', eventType: 'TASK_CREATED', payloadSchema: taskEvent, buildContext: (p) => taskContext(taskEvent.parse(p)), variables: TASK_VARIABLES },
  { type: 'task.updated', eventType: 'TASK_UPDATED', payloadSchema: taskEvent, buildContext: (p) => taskContext(taskEvent.parse(p)), variables: TASK_VARIABLES },
  // No outbox event yet: the webhook endpoint (later chunk) validates the body with this schema.
  {
    type: 'webhook.received',
    eventType: null,
    payloadSchema: webhookEvent,
    buildContext: (p) => {
      const parsed = webhookEvent.parse(p);
      return { webhook: { body: parsed.body }, project: { id: parsed.projectId } };
    },
    variables: ['webhook.body', 'project.id'],
  },
];

export const getTrigger = (type: string): TriggerDefinition | undefined => TRIGGERS.find((t) => t.type === type);
export const triggersForEvent = (eventType: string): TriggerDefinition[] => TRIGGERS.filter((t) => t.eventType === eventType);

// Parses the payload (throws ZodError on bad input) and returns the template context for that trigger.
export const buildTriggerContext = (triggerType: string, payload: unknown): Record<string, unknown> => {
  const trigger = getTrigger(triggerType);
  if (!trigger) throw new Error(`Unknown trigger type: ${triggerType}`);
  return trigger.buildContext(payload);
};
