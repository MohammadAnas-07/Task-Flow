// Builder node catalog: what the visual editor may place, generated from the node and trigger registries so
// the client never keeps its own copy of the config schemas. Static and secret-free; built once per process.
import { z } from 'zod';
import { DEFINITION_LIMITS, TRIGGER_ID } from './definition.ts';
import { NODE_TYPES, getNodeDefinition, type NodeDefinition } from './nodes.ts';
import { getTrigger } from './triggers.ts';

export type NodeCategory = 'trigger' | 'condition' | 'action' | 'flow';

const LABELS: Record<string, string> = {
  'task.created': 'Task created',
  'task.updated': 'Task updated',
  'webhook.received': 'Webhook received',
  condition: 'If / else',
  'action.task.create': 'Create task',
  'action.task.update': 'Update task',
  'action.slack.send_message': 'Send Slack message',
  'flow.delay': 'Delay',
  end: 'End workflow',
};

// Starting config when a node is added; empty means the user fills the required fields (drafts allow it).
const DEFAULT_CONFIGS: Record<string, unknown> = {
  condition: { field: 'task.priority', operator: 'equals', value: 'HIGH' },
  'flow.delay': { seconds: 60 },
};

const categoryOf = (d: NodeDefinition): NodeCategory => {
  if (d.kind === 'trigger' || d.kind === 'condition') return d.kind;
  return d.kind === 'end' || d.type.startsWith('flow.') ? 'flow' : 'action';
};

const build = () => ({
  schemaVersion: 1,
  triggerId: TRIGGER_ID,
  limits: { maxNodes: DEFINITION_LIMITS.maxNodes, maxEdges: DEFINITION_LIMITS.maxEdges, maxFanOut: DEFINITION_LIMITS.maxFanOut },
  nodes: NODE_TYPES.map((type) => {
    const d = getNodeDefinition(type) as NodeDefinition;
    return {
      type,
      label: LABELS[type] ?? type,
      category: categoryOf(d),
      handles: [...d.handles],
      hasOutputs: d.hasOutputs,
      // Refinements (placeholder rules, cross-field checks) are not representable; the server still enforces them.
      configSchema: z.toJSONSchema(d.configSchema, { unrepresentable: 'any' }),
      defaultConfig: DEFAULT_CONFIGS[type] ?? {},
    };
  }),
  triggers: NODE_TYPES.filter((t) => getNodeDefinition(t)?.kind === 'trigger').map((type) => ({
    type,
    label: LABELS[type] ?? type,
    variables: [...(getTrigger(type)?.variables ?? [])],
  })),
});

let cached: ReturnType<typeof build> | undefined;
export const getCatalog = () => (cached ??= build());
