// Workflow definition (schemaVersion 1): Zod shape, per-node config checks and graph rules.
// validateDefinition collects every error it can find, each with a code, node id and readable message,
// so a builder UI can list them. Order: raw-input precheck, shape, node configs, graph.
import { z } from 'zod';
import { getNodeDefinition } from './nodes.ts';
import { checkInput, type InputProblemCode } from './safeInput.ts';

export const DEFINITION_LIMITS = {
  maxNodes: 50,
  maxEdges: 100,
  maxDepth: 25, // longest trigger-to-node path, in edges
  maxFanOut: 10,
  // Raw input caps, checked before parsing.
  input: { maxDepth: 20, maxEntries: 5000, maxStringLength: 3000, maxKeyLength: 64 },
} as const;

export const TRIGGER_ID = 'trigger';

const nodeId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'Ids use letters, digits, _ and - (max 64)');
const position = z.strictObject({ x: z.number().min(-1e6).max(1e6), y: z.number().min(-1e6).max(1e6) });
const type = z.string().min(1).max(64);

const triggerShape = z.strictObject({ type, config: z.unknown().optional(), position: position.optional() });

export const definitionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  trigger: triggerShape,
  nodes: z.array(z.strictObject({ id: nodeId, type, config: z.unknown().optional(), position: position.optional() })),
  edges: z.array(z.strictObject({ id: z.string().max(64).optional(), source: nodeId, target: nodeId, sourceHandle: z.string().max(32).optional() })),
});

export type WorkflowDefinition = z.infer<typeof definitionSchema>;

// A saved draft may be unfinished: same shape, but the trigger is optional (the builder adds it later).
const draftSchema = definitionSchema.extend({ trigger: triggerShape.optional() });
export type WorkflowDraft = z.infer<typeof draftSchema>;

export type DefinitionErrorCode =
  | InputProblemCode
  | 'INVALID_SHAPE'
  | 'UNKNOWN_NODE_TYPE'
  | 'INVALID_TRIGGER'
  | 'MISSING_TRIGGER'
  | 'MULTIPLE_TRIGGERS'
  | 'INVALID_CONFIG'
  | 'RESERVED_NODE_ID'
  | 'DUPLICATE_NODE_ID'
  | 'TOO_MANY_NODES'
  | 'TOO_MANY_EDGES'
  | 'UNKNOWN_EDGE_SOURCE'
  | 'UNKNOWN_EDGE_TARGET'
  | 'EDGE_INTO_TRIGGER'
  | 'DUPLICATE_EDGE'
  | 'INVALID_HANDLE'
  | 'MISSING_HANDLE'
  | 'END_HAS_OUTPUTS'
  | 'TOO_MANY_OUTGOING'
  | 'UNREACHABLE_NODE'
  | 'CYCLE'
  | 'TOO_DEEP';

export type DefinitionError = { code: DefinitionErrorCode; message: string; nodeId?: string; edgeIndex?: number; path?: string };

// Warnings never block publishing; they flag a workflow that is valid but cannot finish as built.
export type DefinitionWarning = { code: 'DELAY_EXCEEDS_RUN_DURATION' | 'TASK_UPDATED_WITHOUT_FILTER'; message: string };

export type ValidateResult =
  | { ok: true; definition: WorkflowDefinition; warnings: DefinitionWarning[] }
  | { ok: false; errors: DefinitionError[] };

// maxRunDurationMs: the execution engine's run limit, passed in so this module stays free of engine imports.
export type ValidateOptions = { maxRunDurationMs?: number };

// validation: what publish would still reject (shown in the builder); errors: what makes the draft unsafe to store.
export type DraftResult =
  | { ok: true; draft: WorkflowDraft; validation: DefinitionError[]; warnings: DefinitionWarning[] }
  | { ok: false; errors: DefinitionError[] };

const issuePath = (prefix: (string | number)[], issue: z.core.$ZodIssue) =>
  [...prefix, ...issue.path].map(String).join('.');

const checkConfigs = (def: WorkflowDraft, errors: DefinitionError[]) => {
  const trigger = def.trigger && getNodeDefinition(def.trigger.type);
  if (!def.trigger) {
    errors.push({ code: 'MISSING_TRIGGER', message: 'Add a trigger to start the workflow' });
  } else if (!trigger || trigger.kind !== 'trigger') {
    errors.push({ code: 'INVALID_TRIGGER', nodeId: TRIGGER_ID, message: `"${def.trigger.type}" is not a trigger type` });
  } else {
    const result = trigger.validate(def.trigger.config ?? {});
    if (!result.success) {
      for (const issue of result.issues) {
        errors.push({ code: 'INVALID_CONFIG', nodeId: TRIGGER_ID, path: issuePath(['config'], issue), message: issue.message });
      }
    }
  }
  for (const n of def.nodes) {
    const nodeDef = getNodeDefinition(n.type);
    if (!nodeDef) {
      errors.push({ code: 'UNKNOWN_NODE_TYPE', nodeId: n.id, message: `Unknown node type "${n.type}"` });
      continue;
    }
    if (nodeDef.kind === 'trigger') {
      errors.push({ code: 'MULTIPLE_TRIGGERS', nodeId: n.id, message: 'A workflow has exactly one trigger' });
      continue;
    }
    const result = nodeDef.validate(n.config ?? {});
    if (!result.success) {
      for (const issue of result.issues) {
        errors.push({ code: 'INVALID_CONFIG', nodeId: n.id, path: issuePath(['config'], issue), message: issue.message });
      }
    }
  }
};

// Returns the longest total delay (seconds) along any path from the trigger, or undefined when the graph is broken.
const checkGraph = (def: WorkflowDraft, errors: DefinitionError[]): number | undefined => {
  // Node id -> type; the trigger takes the reserved id.
  const types = new Map<string, string>(def.trigger ? [[TRIGGER_ID, def.trigger.type]] : []);
  for (const n of def.nodes) {
    if (n.id === TRIGGER_ID) {
      errors.push({ code: 'RESERVED_NODE_ID', nodeId: n.id, message: `"${TRIGGER_ID}" is reserved for the trigger` });
    } else if (types.has(n.id)) {
      errors.push({ code: 'DUPLICATE_NODE_ID', nodeId: n.id, message: `Node id "${n.id}" is used more than once` });
    } else {
      types.set(n.id, n.type);
    }
  }

  const outgoing = new Map<string, string[]>([...types.keys()].map((k) => [k, []]));
  const seen = new Set<string>();
  def.edges.forEach((edge, edgeIndex) => {
    const sourceType = types.get(edge.source);
    if (sourceType === undefined) {
      errors.push({ code: 'UNKNOWN_EDGE_SOURCE', edgeIndex, nodeId: edge.source, message: `Edge starts at unknown node "${edge.source}"` });
      return;
    }
    if (!types.has(edge.target)) {
      errors.push({ code: 'UNKNOWN_EDGE_TARGET', edgeIndex, nodeId: edge.target, message: `Edge ends at unknown node "${edge.target}"` });
      return;
    }
    if (edge.target === TRIGGER_ID) {
      errors.push({ code: 'EDGE_INTO_TRIGGER', edgeIndex, nodeId: edge.source, message: 'Nothing can connect into the trigger' });
      return;
    }
    const nodeDef = getNodeDefinition(sourceType);
    if (!nodeDef) return; // already reported as UNKNOWN_NODE_TYPE
    if (!nodeDef.hasOutputs) {
      errors.push({ code: 'END_HAS_OUTPUTS', edgeIndex, nodeId: edge.source, message: 'An end node has no outgoing connections' });
      return;
    }
    if (nodeDef.handles.length > 0 && edge.sourceHandle === undefined) {
      errors.push({ code: 'MISSING_HANDLE', edgeIndex, nodeId: edge.source, message: `Pick a branch: ${nodeDef.handles.join(' or ')}` });
      return;
    }
    if (edge.sourceHandle !== undefined && !nodeDef.handles.includes(edge.sourceHandle)) {
      errors.push({ code: 'INVALID_HANDLE', edgeIndex, nodeId: edge.source, message: `"${edge.sourceHandle}" is not an output of this node` });
      return;
    }
    const key = `${edge.source}\u0000${edge.sourceHandle ?? ''}\u0000${edge.target}`;
    if (seen.has(key)) {
      errors.push({ code: 'DUPLICATE_EDGE', edgeIndex, nodeId: edge.source, message: 'The same connection appears twice' });
      return;
    }
    seen.add(key);
    (outgoing.get(edge.source) as string[]).push(edge.target);
  });

  for (const [id, targets] of outgoing) {
    if (targets.length > DEFINITION_LIMITS.maxFanOut) {
      errors.push({ code: 'TOO_MANY_OUTGOING', nodeId: id, message: `More than ${DEFINITION_LIMITS.maxFanOut} outgoing connections` });
    }
  }

  // Reachability from the trigger. Without one (drafts only) MISSING_TRIGGER already says it all.
  if (def.trigger) {
    const reached = new Set<string>([TRIGGER_ID]);
    const queue = [TRIGGER_ID];
    while (queue.length > 0) {
      for (const next of outgoing.get(queue.shift() as string) as string[]) {
        if (!reached.has(next)) {
          reached.add(next);
          queue.push(next);
        }
      }
    }
    for (const id of types.keys()) {
      if (!reached.has(id)) errors.push({ code: 'UNREACHABLE_NODE', nodeId: id, message: 'Not connected to the trigger' });
    }
  }

  // Kahn's algorithm: nodes left with incoming edges sit on (or behind) a cycle. Loops are not supported in the MVP.
  const indegree = new Map<string, number>([...types.keys()].map((k) => [k, 0]));
  for (const targets of outgoing.values()) for (const t of targets) indegree.set(t, (indegree.get(t) as number) + 1);
  const ready = [...indegree].filter(([, d]) => d === 0).map(([k]) => k);
  const order: string[] = [];
  while (ready.length > 0) {
    const id = ready.pop() as string;
    order.push(id);
    for (const t of outgoing.get(id) as string[]) {
      indegree.set(t, (indegree.get(t) as number) - 1);
      if (indegree.get(t) === 0) ready.push(t);
    }
  }
  if (order.length < types.size) {
    for (const [id, d] of indegree) {
      if (d > 0) errors.push({ code: 'CYCLE', nodeId: id, message: 'Part of a loop; loops are not supported' });
    }
    return undefined;
  }

  // Longest path from the trigger, along the topological order.
  const depth = new Map<string, number>([[TRIGGER_ID, 0]]);
  for (const id of order) {
    const d = depth.get(id);
    if (d === undefined) continue; // unreachable
    for (const t of outgoing.get(id) as string[]) depth.set(t, Math.max(depth.get(t) ?? 0, d + 1));
  }
  const tooDeep = [...depth].find(([, d]) => d > DEFINITION_LIMITS.maxDepth);
  if (tooDeep) {
    errors.push({ code: 'TOO_DEEP', nodeId: tooDeep[0], message: `More than ${DEFINITION_LIMITS.maxDepth} steps in a row` });
  }

  // Longest total delay, same walk: delay before a node plus its own flow.delay seconds.
  const delaySeconds = new Map(def.nodes.map((n) => [n.id, n.type === 'flow.delay' ? Number((n.config as { seconds?: number })?.seconds) || 0 : 0]));
  const delayBefore = new Map<string, number>([[TRIGGER_ID, 0]]);
  let maxDelay = 0;
  for (const id of order) {
    const before = delayBefore.get(id);
    if (before === undefined) continue; // unreachable
    const total = before + (delaySeconds.get(id) ?? 0);
    maxDelay = Math.max(maxDelay, total);
    for (const t of outgoing.get(id) as string[]) delayBefore.set(t, Math.max(delayBefore.get(t) ?? 0, total));
  }
  return maxDelay;
};

// Safety checks shared by publish and draft save: raw-input caps, shape, node/edge counts.
const parseSafely = <T extends WorkflowDraft>(schema: z.ZodType<T>, input: unknown): { def: T } | { errors: DefinitionError[] } => {
  const problem = checkInput(input, DEFINITION_LIMITS.input);
  if (problem) return { errors: [{ code: problem.code, path: problem.path, message: problem.message }] };

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { errors: parsed.error.issues.map((issue) => ({ code: 'INVALID_SHAPE', path: issuePath([], issue), message: issue.message })) };
  }
  const def = parsed.data;
  if (def.nodes.length > DEFINITION_LIMITS.maxNodes) {
    return { errors: [{ code: 'TOO_MANY_NODES', message: `At most ${DEFINITION_LIMITS.maxNodes} nodes` }] };
  }
  if (def.edges.length > DEFINITION_LIMITS.maxEdges) {
    return { errors: [{ code: 'TOO_MANY_EDGES', message: `At most ${DEFINITION_LIMITS.maxEdges} connections` }] };
  }
  return { def };
};

const warningsFor = (def: WorkflowDraft, maxDelaySeconds: number | undefined, options: ValidateOptions): DefinitionWarning[] => {
  const warnings: DefinitionWarning[] = [];
  if (def.trigger?.type === 'task.updated' && !(def.trigger.config as { changedFields?: unknown } | undefined)?.changedFields) {
    warnings.push({
      code: 'TASK_UPDATED_WITHOUT_FILTER',
      message: 'Runs on every task edit, including kanban drags; set changedFields so only real changes start it',
    });
  }
  const limitMs = options.maxRunDurationMs;
  if (limitMs !== undefined && maxDelaySeconds !== undefined && maxDelaySeconds * 1000 >= limitMs) {
    warnings.push({
      code: 'DELAY_EXCEEDS_RUN_DURATION',
      message: `Delays add up to ${Math.round(maxDelaySeconds / 3600)} h on one path, but a run may last at most ${Math.round(limitMs / 3_600_000)} h, so it will fail`,
    });
  }
  return warnings;
};

export const validateDefinition = (input: unknown, options: ValidateOptions = {}): ValidateResult => {
  const parsed = parseSafely(definitionSchema, input);
  if ('errors' in parsed) return { ok: false, errors: parsed.errors };
  const { def } = parsed;

  const errors: DefinitionError[] = [];
  checkConfigs(def, errors);
  const maxDelaySeconds = checkGraph(def, errors);
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, definition: def, warnings: warningsFor(def, maxDelaySeconds, options) };
};

// Draft save: only the safety checks (plus unique node ids, which the builder relies on) can refuse it.
// Everything publish would reject comes back as `validation` for the builder to show.
export const validateDraft = (input: unknown, options: ValidateOptions = {}): DraftResult => {
  const parsed = parseSafely(draftSchema, input);
  if ('errors' in parsed) return { ok: false, errors: parsed.errors };
  const { def } = parsed;

  const ids = new Set<string>();
  const idErrors: DefinitionError[] = [];
  for (const n of def.nodes) {
    if (n.id === TRIGGER_ID) idErrors.push({ code: 'RESERVED_NODE_ID', nodeId: n.id, message: `"${TRIGGER_ID}" is reserved for the trigger` });
    else if (ids.has(n.id)) idErrors.push({ code: 'DUPLICATE_NODE_ID', nodeId: n.id, message: `Node id "${n.id}" is used more than once` });
    ids.add(n.id);
  }
  if (idErrors.length > 0) return { ok: false, errors: idErrors };

  const validation: DefinitionError[] = [];
  checkConfigs(def, validation);
  const maxDelaySeconds = checkGraph(def, validation);
  return { ok: true, draft: def, validation, warnings: validation.length > 0 ? [] : warningsFor(def, maxDelaySeconds, options) };
};
