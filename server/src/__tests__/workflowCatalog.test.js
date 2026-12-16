// Chunk 14: lenient draft validation (safety checks only, the rest as warnings) and the builder node catalog.
const { validateDraft, validateDefinition, DEFINITION_LIMITS } = require('../modules/workflows/definition.ts');
const { getCatalog } = require('../modules/workflows/catalog.ts');
const { NODE_TYPES, TRIGGER_TYPES, getNodeDefinition } = require('../modules/workflows/nodes.ts');
const { buildTriggerContext, getTrigger } = require('../modules/workflows/triggers.ts');

const draft = (overrides = {}) => ({ schemaVersion: 1, nodes: [], edges: [], ...overrides });
const codes = (list) => list.map((e) => e.code);

describe('validateDraft (lenient save)', () => {
  test('accepts an empty draft with no trigger and reports the missing trigger as validation', () => {
    const result = validateDraft(draft());
    expect(result.ok).toBe(true);
    expect(codes(result.validation)).toEqual(['MISSING_TRIGGER']);
  });

  test('accepts incomplete configs, unknown types and unreachable nodes, listing each as validation', () => {
    const result = validateDraft(draft({
      trigger: { type: 'task.created', position: { x: 0, y: 0 } },
      nodes: [
        { id: 'slack', type: 'action.slack.send_message', config: {}, position: { x: 10, y: 20 } },
        { id: 'odd', type: 'not.a.node' },
        { id: 'alone', type: 'end' },
      ],
      edges: [{ source: 'trigger', target: 'slack' }],
    }));
    expect(result.ok).toBe(true);
    expect(result.draft.nodes[0].position).toEqual({ x: 10, y: 20 });
    expect(result.validation).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'INVALID_CONFIG', nodeId: 'slack' }),
      expect.objectContaining({ code: 'UNKNOWN_NODE_TYPE', nodeId: 'odd' }),
      expect.objectContaining({ code: 'UNREACHABLE_NODE', nodeId: 'alone' }),
    ]));
    expect(result.warnings).toEqual([]);
  });

  test('reports node config errors even without a trigger', () => {
    const result = validateDraft(draft({ nodes: [{ id: 'd', type: 'flow.delay', config: { seconds: 0 } }] }));
    expect(result.ok).toBe(true);
    expect(codes(result.validation)).toEqual(expect.arrayContaining(['MISSING_TRIGGER', 'INVALID_CONFIG']));
    expect(codes(result.validation)).not.toContain('UNREACHABLE_NODE');
  });

  test('a complete draft has no validation errors and keeps the save warnings', () => {
    const result = validateDraft(draft({
      trigger: { type: 'task.updated' },
      nodes: [{ id: 'e', type: 'end' }],
      edges: [{ source: 'trigger', target: 'e' }],
    }));
    expect(result).toEqual(expect.objectContaining({ ok: true, validation: [] }));
    expect(codes(result.warnings)).toEqual(['TASK_UPDATED_WITHOUT_FILTER']);
  });

  test.each([
    ['prototype key', JSON.parse('{"schemaVersion":1,"nodes":[],"edges":[],"__proto__":{"x":1}}'), 'FORBIDDEN_KEY'],
    ['too deep', draft({ nodes: [{ id: 'a', type: 'end', config: JSON.parse(`${'{"a":'.repeat(30)}1${'}'.repeat(30)}`) }] }), 'NESTING_TOO_DEEP'],
    ['long string', draft({ nodes: [{ id: 'a', type: 'end', config: { s: 'x'.repeat(DEFINITION_LIMITS.input.maxStringLength + 1) } }] }), 'STRING_TOO_LONG'],
    ['wrong schemaVersion', draft({ schemaVersion: 2 }), 'INVALID_SHAPE'],
    ['unknown top-level key', draft({ extra: true }), 'INVALID_SHAPE'],
    ['bad node id', draft({ nodes: [{ id: 'has space', type: 'end' }] }), 'INVALID_SHAPE'],
    ['too many nodes', draft({ nodes: Array.from({ length: DEFINITION_LIMITS.maxNodes + 1 }, (_, i) => ({ id: `n${i}`, type: 'end' })) }), 'TOO_MANY_NODES'],
    ['too many edges', draft({ edges: Array.from({ length: DEFINITION_LIMITS.maxEdges + 1 }, (_, i) => ({ source: 'a', target: `b${i}` })) }), 'TOO_MANY_EDGES'],
    ['duplicate node id', draft({ nodes: [{ id: 'a', type: 'end' }, { id: 'a', type: 'end' }] }), 'DUPLICATE_NODE_ID'],
    ['reserved trigger id', draft({ nodes: [{ id: 'trigger', type: 'end' }] }), 'RESERVED_NODE_ID'],
  ])('rejects %s', (_, input, code) => {
    const result = validateDraft(input);
    expect(result.ok).toBe(false);
    expect(codes(result.errors)).toContain(code);
  });

  test('publish stays strict: a lenient-valid draft still fails validateDefinition', () => {
    const lenient = draft({ trigger: { type: 'task.created' }, nodes: [{ id: 's', type: 'action.slack.send_message', config: {} }], edges: [{ source: 'trigger', target: 's' }] });
    expect(validateDraft(lenient).ok).toBe(true);
    expect(validateDefinition(lenient).ok).toBe(false);
    expect(validateDefinition(draft()).ok).toBe(false);
  });
});

describe('node catalog', () => {
  const catalog = getCatalog();

  test('lists every registered node with label, category, handles and a JSON Schema config', () => {
    expect(catalog.nodes.map((n) => n.type)).toEqual([...NODE_TYPES]);
    for (const n of catalog.nodes) {
      expect(n).toEqual(expect.objectContaining({ label: expect.any(String), category: expect.stringMatching(/^(trigger|condition|action|flow)$/) }));
      expect(n.handles).toEqual([...getNodeDefinition(n.type).handles]);
      expect(n.configSchema).toEqual(expect.objectContaining({ $schema: expect.any(String) }));
    }
    expect(catalog.nodes.find((n) => n.type === 'condition').handles).toEqual(['true', 'false']);
    expect(catalog.nodes.find((n) => n.type === 'end').hasOutputs).toBe(false);
  });

  test('generates config schemas from the Zod registry (required fields, enums, template marks)', () => {
    const slack = catalog.nodes.find((n) => n.type === 'action.slack.send_message').configSchema;
    expect(slack.required).toEqual(['integrationId', 'message']);
    expect(slack.properties.message['x-template']).toBe(true);
    expect(slack.properties.integrationId['x-template']).toBeUndefined();
    const create = catalog.nodes.find((n) => n.type === 'action.task.create').configSchema;
    expect(create.properties.priority.enum).toEqual(['LOW', 'MEDIUM', 'HIGH']);
  });

  test('every default config passes the lenient draft check', () => {
    for (const n of catalog.nodes) {
      if (n.category === 'trigger') continue;
      expect(validateDraft(draft({ nodes: [{ id: 'x', type: n.type, config: n.defaultConfig }] })).ok).toBe(true);
    }
    const condition = catalog.nodes.find((n) => n.type === 'condition');
    expect(getNodeDefinition('condition').validate(condition.defaultConfig).success).toBe(true);
  });

  test('lists triggers with their template variables, which match the real trigger context', () => {
    expect(catalog.triggers.map((t) => t.type)).toEqual([...TRIGGER_TYPES]);
    const flatten = (value, prefix = '') =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.entries(value).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k))
        : [prefix];
    const task = { id: 't', title: 'T', description: 'd', status: 'TODO', priority: 'LOW', dueDate: null, tags: [], projectId: 'p', assigneeId: null, creatorId: 'u', createdAt: null, updatedAt: null, assignee: { id: 'u', name: 'N' } };
    for (const type of ['task.created', 'task.updated']) {
      const context = buildTriggerContext(type, { projectId: 'p', actorId: 'u', task, statusChangedTo: null, changedFields: [] });
      expect(catalog.triggers.find((t) => t.type === type).variables.slice().sort()).toEqual(flatten(context).sort());
    }
    expect(catalog.triggers.find((t) => t.type === 'webhook.received').variables).toEqual(getTrigger('webhook.received').variables);
  });

  test('contains no secrets or credentials', () => {
    expect(JSON.stringify(catalog)).not.toMatch(/token|secret|webhookUrl|password|encrypted/i);
  });
});
