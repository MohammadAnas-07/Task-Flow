// Node type registry: every node type a workflow may use, its config schema and its output handles.
// Executors arrive with the engine (later chunks); only their signature is declared here.
import { z } from 'zod';
import { conditionSchema } from './conditions.ts';
import { templateString } from './template.ts';

export const MAX_DELAY_SECONDS = 7 * 24 * 60 * 60;

const id = z.string().min(1).max(64);
const TASK_STATUSES = ['TODO', 'IN_PROGRESS', 'DONE'] as const;
const TASK_PRIORITIES = ['LOW', 'MEDIUM', 'HIGH'] as const;
// Task fields a task.updated trigger may filter on. `order` is left out on purpose: kanban drags only reorder.
export const TASK_CHANGE_FIELDS = ['title', 'description', 'status', 'priority', 'assigneeId', 'dueDate', 'tags'] as const;

export type NodeKind = 'trigger' | 'condition' | 'action' | 'end';

// BLUEPRINT 6.4. Implementations come with the execution engine. validate() returns issues instead of throwing.
export type WorkflowContext = Readonly<Record<string, unknown>>;
export type NodeResult =
  | { status: 'succeeded'; output?: Record<string, unknown>; handle?: string }
  // needsReview: a person must look before this runs again (e.g. the workflow's creator lost access); never retried.
  | { status: 'failed'; error: string; retryable: boolean; needsReview?: boolean }
  | { status: 'waiting'; resumeAt?: string };
export type ValidationResult = { success: true; config: unknown } | { success: false; issues: z.core.$ZodIssue[] };
export interface WorkflowNodeExecutor {
  type: string;
  validate(config: unknown): ValidationResult;
  execute(context: WorkflowContext, config: unknown): Promise<NodeResult>;
}

export type NodeDefinition = {
  type: string;
  kind: NodeKind;
  // Allowed sourceHandle values on outgoing edges; empty = edges carry no handle.
  handles: readonly string[];
  // false = no outgoing edges at all (end node).
  hasOutputs: boolean;
  configSchema: z.ZodType;
  validate(config: unknown): ValidationResult;
};

const define = (def: Omit<NodeDefinition, 'validate'>): NodeDefinition => ({
  ...def,
  validate(config) {
    const result = def.configSchema.safeParse(config);
    return result.success ? { success: true, config: result.data } : { success: false, issues: result.error.issues };
  },
});

const node = (type: string, kind: NodeKind, configSchema: z.ZodType, handles: readonly string[] = []) =>
  define({ type, kind, handles, hasOutputs: kind !== 'end', configSchema });

const DEFINITIONS: readonly NodeDefinition[] = [
  node('task.created', 'trigger', z.strictObject({})),
  // changedFields: start only when one of these fields actually changed (the outbox event lists them).
  node('task.updated', 'trigger', z.strictObject({ changedFields: z.array(z.enum(TASK_CHANGE_FIELDS)).min(1).max(TASK_CHANGE_FIELDS.length).optional() })),
  // The webhook secret lives server-side with the endpoint, never in the definition.
  node('webhook.received', 'trigger', z.strictObject({})),
  node('condition', 'condition', conditionSchema, ['true', 'false']),
  node(
    'action.task.create',
    'action',
    z.strictObject({
      title: templateString(1, 200),
      description: templateString(0, 1000).optional(),
      status: z.enum(TASK_STATUSES).optional(),
      priority: z.enum(TASK_PRIORITIES).optional(),
      assigneeId: id.optional(),
      dueInDays: z.int().min(0).max(365).optional(),
    }),
  ),
  node(
    'action.task.update',
    'action',
    z
      .strictObject({
        // Template path to the task id, e.g. "task.id"; the engine checks it belongs to the run's project.
        taskId: templateString(1, 200),
        title: templateString(1, 200).optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.enum(TASK_PRIORITIES).optional(),
        assigneeId: id.nullable().optional(),
      })
      .refine((c) => Object.keys(c).length > 1, { message: 'Set at least one field to update' }),
  ),
  // References a stored Slack integration; webhook URLs and tokens never go in a definition.
  node('action.slack.send_message', 'action', z.strictObject({ integrationId: id, message: templateString(1, 3000) })),
  node('flow.delay', 'action', z.strictObject({ seconds: z.int().min(1).max(MAX_DELAY_SECONDS) })),
  node('end', 'end', z.strictObject({})),
];

const REGISTRY: ReadonlyMap<string, NodeDefinition> = new Map(DEFINITIONS.map((d) => [d.type, d]));

export const getNodeDefinition = (type: string): NodeDefinition | undefined => REGISTRY.get(type);
export const NODE_TYPES: readonly string[] = DEFINITIONS.map((d) => d.type);
export const TRIGGER_TYPES: readonly string[] = DEFINITIONS.filter((d) => d.kind === 'trigger').map((d) => d.type);
