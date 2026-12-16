// Chunk 10: pure workflow logic (definition schema, graph rules, node/trigger registries, conditions, templates).
const fs = require('fs');
const path = require('path');
const { validateDefinition, DEFINITION_LIMITS } = require('../modules/workflows/definition.ts');
const { getNodeDefinition, NODE_TYPES, MAX_DELAY_SECONDS } = require('../modules/workflows/nodes.ts');
const { buildTriggerContext, triggersForEvent } = require('../modules/workflows/triggers.ts');
const { evaluateCondition, conditionSchema } = require('../modules/workflows/conditions.ts');
const { renderTemplate, TEMPLATE_LIMITS } = require('../modules/workflows/template.ts');

const def = (overrides = {}) => ({
  schemaVersion: 1,
  trigger: { type: 'task.created' },
  nodes: [
    { id: 'check', type: 'condition', config: { field: 'task.priority', operator: 'equals', value: 'HIGH' } },
    { id: 'notify', type: 'action.slack.send_message', config: { integrationId: 'int1', message: 'New: {{task.title}}' } },
    { id: 'done', type: 'end' },
  ],
  edges: [
    { source: 'trigger', target: 'check' },
    { source: 'check', target: 'notify', sourceHandle: 'true' },
    { source: 'check', target: 'done', sourceHandle: 'false' },
    { source: 'notify', target: 'done' },
  ],
  ...overrides,
});

const codes = (result) => (result.ok ? [] : result.errors.map((e) => e.code));

const chain = (length) => {
  const nodes = Array.from({ length }, (_, i) => ({ id: `n${i}`, type: 'flow.delay', config: { seconds: 1 } }));
  const edges = nodes.map((n, i) => ({ source: i === 0 ? 'trigger' : `n${i - 1}`, target: n.id }));
  return def({ nodes, edges });
};

const deepJson = (levels) => {
  let s = '1';
  for (let i = 0; i < levels; i++) s = `{"a":${s}}`;
  return JSON.parse(s);
};

describe('workflow definition validation', () => {
  test('accepts a valid if/else workflow', () => {
    const result = validateDefinition(def());
    expect(result).toEqual({ ok: true, definition: expect.objectContaining({ schemaVersion: 1 }), warnings: [] });
  });

  test('accepts the BLUEPRINT 6.3 example (versioned, Slack via integrationId, React Flow edge ids)', () => {
    const result = validateDefinition({
      schemaVersion: 1,
      trigger: { type: 'task.created' },
      nodes: [
        { id: 'condition_1', type: 'condition', config: { field: 'task.priority', operator: 'equals', value: 'HIGH' } },
        {
          id: 'slack_1',
          type: 'action.slack.send_message',
          config: { integrationId: 'int_1', message: 'High priority task created: {{task.title}}' },
        },
      ],
      edges: [
        { id: 'e1', source: 'trigger', target: 'condition_1' },
        { id: 'e2', source: 'condition_1', sourceHandle: 'true', target: 'slack_1' },
      ],
    });
    expect(result.ok).toBe(true);
  });

  test('accepts positions and every MVP node type', () => {
    const nodes = [
      { id: 'a', type: 'action.task.create', config: { title: 'Follow up {{task.title}}', priority: 'HIGH' }, position: { x: 1, y: 2 } },
      { id: 'b', type: 'action.task.update', config: { taskId: '{{task.id}}', status: 'DONE' } },
      { id: 'c', type: 'flow.delay', config: { seconds: 60 } },
      { id: 'd', type: 'end' },
    ];
    const edges = [
      { source: 'trigger', target: 'a' },
      { source: 'a', target: 'b' },
      { source: 'b', target: 'c' },
      { source: 'c', target: 'd' },
    ];
    expect(validateDefinition(def({ trigger: { type: 'webhook.received' }, nodes, edges })).ok).toBe(true);
  });

  test('rejects a wrong schema version and unknown keys', () => {
    expect(codes(validateDefinition(def({ schemaVersion: 2 })))).toEqual(['INVALID_SHAPE']);
    expect(codes(validateDefinition({ ...def(), extra: true }))).toEqual(['INVALID_SHAPE']);
    const nodes = def().nodes.map((n) => (n.id === 'done' ? { ...n, script: 'x' } : n));
    expect(codes(validateDefinition(def({ nodes })))).toContain('INVALID_SHAPE');
  });

  test('rejects a cycle', () => {
    const edges = [...def().edges.filter((e) => e.source !== 'notify'), { source: 'notify', target: 'check' }];
    const nodes = def().nodes;
    const result = validateDefinition(def({ nodes, edges }));
    expect(codes(result)).toContain('CYCLE');
    expect(result.errors.filter((e) => e.code === 'CYCLE').map((e) => e.nodeId).sort()).toEqual(['check', 'done', 'notify']);
  });

  test('rejects a self loop', () => {
    expect(codes(validateDefinition(def({ edges: [...def().edges, { source: 'notify', target: 'notify' }] })))).toContain('CYCLE');
  });

  test('rejects an orphan node with its id', () => {
    const result = validateDefinition(def({ nodes: [...def().nodes, { id: 'lonely', type: 'end' }] }));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'UNREACHABLE_NODE', nodeId: 'lonely' })]);
  });

  test('rejects two triggers', () => {
    const nodes = [...def().nodes, { id: 't2', type: 'task.updated' }];
    const edges = [...def().edges, { source: 't2', target: 'done' }];
    expect(codes(validateDefinition(def({ nodes, edges })))).toContain('MULTIPLE_TRIGGERS');
  });

  test('rejects a non-trigger as trigger and a node using the reserved id', () => {
    expect(codes(validateDefinition(def({ trigger: { type: 'end' } })))).toContain('INVALID_TRIGGER');
    expect(codes(validateDefinition(def({ nodes: [...def().nodes, { id: 'trigger', type: 'end' }] })))).toContain('RESERVED_NODE_ID');
  });

  test('rejects bad and missing handles', () => {
    const bad = def().edges.map((e) => (e.sourceHandle === 'true' ? { ...e, sourceHandle: 'maybe' } : e));
    expect(codes(validateDefinition(def({ edges: bad })))).toContain('INVALID_HANDLE');
    const missing = def().edges.map((e) => (e.sourceHandle === 'true' ? { source: e.source, target: e.target } : e));
    expect(codes(validateDefinition(def({ edges: missing })))).toContain('MISSING_HANDLE');
    const onAction = def().edges.map((e) => (e.source === 'notify' ? { ...e, sourceHandle: 'true' } : e));
    expect(codes(validateDefinition(def({ edges: onAction })))).toContain('INVALID_HANDLE');
  });

  test('rejects edges to unknown nodes, into the trigger, out of end, and duplicates', () => {
    const c = (edges) => codes(validateDefinition(def({ edges: [...def().edges, ...edges] })));
    expect(c([{ source: 'ghost', target: 'done' }])).toContain('UNKNOWN_EDGE_SOURCE');
    expect(c([{ source: 'notify', target: 'ghost' }])).toContain('UNKNOWN_EDGE_TARGET');
    expect(c([{ source: 'notify', target: 'trigger' }])).toContain('EDGE_INTO_TRIGGER');
    expect(c([{ source: 'done', target: 'notify' }])).toContain('END_HAS_OUTPUTS');
    expect(c([{ source: 'notify', target: 'done' }])).toContain('DUPLICATE_EDGE');
  });

  test('rejects duplicate node ids', () => {
    expect(codes(validateDefinition(def({ nodes: [...def().nodes, { id: 'done', type: 'end' }] })))).toContain('DUPLICATE_NODE_ID');
  });

  test('rejects unknown node types and bad configs', () => {
    const nodes = [...def().nodes, { id: 'x', type: 'action.shell.exec', config: {} }];
    const edges = [...def().edges, { source: 'notify', target: 'x' }];
    expect(validateDefinition(def({ nodes, edges })).errors).toContainEqual(expect.objectContaining({ code: 'UNKNOWN_NODE_TYPE', nodeId: 'x' }));

    const badDelay = def().nodes.map((n) => (n.id === 'notify' ? { id: 'notify', type: 'flow.delay', config: { seconds: MAX_DELAY_SECONDS + 1 } } : n));
    expect(validateDefinition(def({ nodes: badDelay })).errors).toEqual([
      expect.objectContaining({ code: 'INVALID_CONFIG', nodeId: 'notify', path: 'config.seconds' }),
    ]);
  });

  test('slack config refuses webhook urls / tokens and bad placeholders', () => {
    const slack = getNodeDefinition('action.slack.send_message');
    expect(slack.validate({ integrationId: 'i', message: 'hi', webhookUrl: 'https://hooks.slack.com/x' }).success).toBe(false);
    expect(slack.validate({ integrationId: 'i', message: "{{constructor.constructor('x')}}" }).success).toBe(false);
    expect(slack.validate({ integrationId: 'i', message: '{{process.env.SECRET}}' }).success).toBe(true); // valid path, resolves to nothing
  });

  test('enforces size limits', () => {
    expect(validateDefinition(chain(DEFINITION_LIMITS.maxDepth)).ok).toBe(true);
    expect(codes(validateDefinition(chain(DEFINITION_LIMITS.maxDepth + 1)))).toContain('TOO_DEEP');
    expect(codes(validateDefinition(chain(DEFINITION_LIMITS.maxNodes + 1)))).toEqual(['TOO_MANY_NODES']);

    const leaves = Array.from({ length: DEFINITION_LIMITS.maxFanOut + 1 }, (_, i) => ({ id: `e${i}`, type: 'end' }));
    const fan = def({ nodes: leaves, edges: leaves.map((n) => ({ source: 'trigger', target: n.id })) });
    expect(codes(validateDefinition(fan))).toEqual(['TOO_MANY_OUTGOING']);

    const edges = Array.from({ length: DEFINITION_LIMITS.maxEdges + 1 }, () => ({ source: 'trigger', target: 'check' }));
    expect(codes(validateDefinition(def({ edges })))).toEqual(['TOO_MANY_EDGES']);
  });
});

describe('delay warning', () => {
  const DAY = 24 * 60 * 60;
  const EIGHT_DAYS_MS = 8 * DAY * 1000;
  const delays = (...seconds) => {
    const nodes = seconds.map((s, i) => ({ id: `d${i}`, type: 'flow.delay', config: { seconds: s } }));
    const edges = nodes.map((n, i) => ({ source: i === 0 ? 'trigger' : nodes[i - 1].id, target: n.id }));
    return { schemaVersion: 1, trigger: { type: 'task.created', config: {} }, nodes, edges };
  };

  it('warns when delays on one path reach the max run duration, without blocking', () => {
    const result = validateDefinition(delays(7 * DAY, 7 * DAY), { maxRunDurationMs: EIGHT_DAYS_MS });
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([expect.objectContaining({ code: 'DELAY_EXCEEDS_RUN_DURATION' })]);
  });

  it('takes the longest branch, not the sum of all delays', () => {
    const def = delays(5 * DAY);
    def.nodes.push({ id: 'b', type: 'flow.delay', config: { seconds: 5 * DAY } });
    def.edges.push({ source: 'trigger', target: 'b' });
    expect(validateDefinition(def, { maxRunDurationMs: EIGHT_DAYS_MS }).warnings).toEqual([]);
  });

  it('does not warn under the limit or without one', () => {
    expect(validateDefinition(delays(7 * DAY), { maxRunDurationMs: EIGHT_DAYS_MS }).warnings).toEqual([]);
    expect(validateDefinition(delays(7 * DAY, 7 * DAY)).warnings).toEqual([]);
  });
});

describe('malicious definitions', () => {
  afterEach(() => expect({}.polluted).toBeUndefined());

  test.each([
    ['top level', '{"__proto__":{"polluted":1},"schemaVersion":1}'],
    ['inside config', '{"schemaVersion":1,"trigger":{"type":"task.created"},"nodes":[{"id":"a","type":"end","config":{"x":{"__proto__":{"polluted":1}}}}],"edges":[]}'],
    ['constructor', '{"schemaVersion":1,"trigger":{"type":"task.created","config":{"constructor":{"prototype":{"polluted":1}}}},"nodes":[],"edges":[]}'],
  ])('rejects prototype keys (%s)', (_label, json) => {
    expect(codes(validateDefinition(JSON.parse(json)))).toEqual(['FORBIDDEN_KEY']);
  });

  test('rejects huge strings and deep nesting without crashing', () => {
    const nodes = def().nodes.map((n) => (n.id === 'notify' ? { ...n, config: { integrationId: 'i', message: 'x'.repeat(1e6) } } : n));
    expect(codes(validateDefinition(def({ nodes })))).toEqual(['STRING_TOO_LONG']);
    expect(codes(validateDefinition({ ...def(), trigger: { type: 'task.created', config: deepJson(20_000) } }))).toEqual(['NESTING_TOO_DEEP']);
  });

  test('rejects oversized arrays before parsing them', () => {
    const start = Date.now();
    expect(codes(validateDefinition(def({ edges: new Array(1e6).fill({ source: 'a', target: 'b' }) })))).toEqual(['INPUT_TOO_LARGE']);
    expect(Date.now() - start).toBeLessThan(1000);
  });

  test('rejects non-JSON values', () => {
    expect(codes(validateDefinition(def({ nodes: [{ id: 'a', type: 'end', config: { f: () => 1 } }] })))).toEqual(['UNSUPPORTED_VALUE']);
    expect(codes(validateDefinition(def({ nodes: [{ id: 'a', type: 'end', config: { d: new Date() } }] })))).toEqual(['UNSUPPORTED_VALUE']);
    expect(validateDefinition(null).ok).toBe(false);
    expect(validateDefinition('x').ok).toBe(false);
  });

  test('deeply nested condition groups are rejected', () => {
    let cond = { field: 'task.id', operator: 'exists' };
    for (let i = 0; i < 6; i++) cond = { op: 'and', conditions: [cond] };
    const nodes = def().nodes.map((n) => (n.id === 'check' ? { ...n, config: cond } : n));
    expect(codes(validateDefinition(def({ nodes })))).toContain('INVALID_CONFIG');
  });

  test('registry covers the MVP set', () => {
    expect([...NODE_TYPES].sort()).toEqual(
      ['action.slack.send_message', 'action.task.create', 'action.task.update', 'condition', 'end', 'flow.delay', 'task.created', 'task.updated', 'webhook.received'].sort(),
    );
    expect(getNodeDefinition('nope')).toBeUndefined();
  });
});

describe('trigger registry', () => {
  const payload = {
    projectId: 'p1',
    actorId: 'u1',
    statusChangedTo: 'DONE',
    task: {
      id: 't1',
      title: 'Ship it',
      description: null,
      descriptionState: { type: 'Buffer', data: [1, 2] },
      status: 'DONE',
      priority: 'HIGH',
      tags: ['a'],
      projectId: 'p1',
      assigneeId: 'u2',
      creatorId: 'u1',
      googleCalendarEventId: 'gcal-secret-id',
      assignee: { id: 'u2', name: 'Sam', email: 'sam@example.com' },
      creator: { id: 'u1', name: 'Al', email: 'al@example.com' },
      comments: [{ content: 'private' }],
      token: 'xoxb-should-not-pass',
    },
  };

  test('maps outbox events to triggers', () => {
    expect(triggersForEvent('TASK_CREATED').map((t) => t.type)).toEqual(['task.created']);
    expect(triggersForEvent('TASK_UPDATED').map((t) => t.type)).toEqual(['task.updated']);
    expect(triggersForEvent('COMMENT_CREATED')).toEqual([]);
  });

  test('builds a whitelisted context only', () => {
    const ctx = buildTriggerContext('task.updated', payload);
    expect(ctx.task).toEqual({ id: 't1', title: 'Ship it', description: null, status: 'DONE', priority: 'HIGH', tags: ['a'], projectId: 'p1', assigneeId: 'u2', creatorId: 'u1' });
    expect(ctx.assignee).toEqual({ id: 'u2', name: 'Sam' });
    expect(ctx.change).toEqual({ statusChangedTo: 'DONE', changedFields: [] });
    const text = JSON.stringify(ctx);
    for (const leaked of ['email', 'gcal-secret-id', 'xoxb', 'private', 'descriptionState', 'creator"']) expect(text).not.toContain(leaked);
  });

  test('rejects bad payloads and unknown triggers', () => {
    expect(() => buildTriggerContext('task.created', { projectId: 'p1' })).toThrow();
    expect(() => buildTriggerContext('nope', payload)).toThrow('Unknown trigger type');
    expect(() => buildTriggerContext('webhook.received', { projectId: 'p', body: JSON.parse('{"__proto__":{"x":1}}') })).toThrow();
    expect(buildTriggerContext('webhook.received', { projectId: 'p', body: { a: [1] } })).toEqual({ webhook: { body: { a: [1] } }, project: { id: 'p' } });
  });
});

describe('condition evaluator', () => {
  const ctx = { task: { priority: 'HIGH', points: 5, tags: ['bug', 'ui'], title: 'Fix login', empty: '', none: null, list: [], zero: 0 } };
  const rule = (field, operator, value) => evaluateCondition({ field, operator, value }, ctx);

  test('operators', () => {
    expect(rule('task.priority', 'equals', 'HIGH')).toBe(true);
    expect(rule('task.priority', 'not_equals', 'LOW')).toBe(true);
    expect(rule('task.title', 'contains', 'login')).toBe(true);
    expect(rule('task.tags', 'contains', 'bug')).toBe(true);
    expect(rule('task.priority', 'in', ['HIGH', 'MEDIUM'])).toBe(true);
    expect(rule('task.points', 'gt', 4)).toBe(true);
    expect(rule('task.points', 'gte', 5)).toBe(true);
    expect(rule('task.points', 'lt', 5)).toBe(false);
    expect(rule('task.points', 'lte', 5)).toBe(true);
    expect(rule('task.priority', 'exists')).toBe(true);
    expect(rule('task.none', 'exists')).toBe(false);
    for (const f of ['task.empty', 'task.none', 'task.list']) expect(rule(f, 'is_empty')).toBe(true);
    expect(rule('task.zero', 'is_empty')).toBe(false);
  });

  test('no loose coercion', () => {
    expect(rule('task.points', 'equals', '5')).toBe(false);
    expect(rule('task.zero', 'equals', false)).toBe(false);
    expect(rule('task.priority', 'gt', 1)).toBe(false);
    expect(rule('task.points', 'gt', '4')).toBe(false);
    expect(rule('task.priority', 'in', 'HIGH')).toBe(false);
    expect(rule('task.tags', 'equals', 'bug')).toBe(false);
  });

  test('missing field is false for every operator and never throws', () => {
    for (const op of ['equals', 'not_equals', 'contains', 'in', 'gt', 'gte', 'lt', 'lte', 'exists', 'is_empty']) {
      expect(rule('task.nope.deeper', op, op === 'in' ? ['x'] : 'x')).toBe(false);
      expect(evaluateCondition({ field: 'task.nope', operator: op, value: 1 }, null)).toBe(false);
    }
    expect(rule('__proto__.x', 'exists')).toBe(false);
    expect(rule('task.constructor', 'exists')).toBe(false);
    expect(rule('task.tags.length', 'equals', 2)).toBe(false);
    expect(evaluateCondition(null, ctx)).toBe(false);
    expect(evaluateCondition({ op: 'xor', conditions: [] }, ctx)).toBe(false);
  });

  test('and/or groups', () => {
    const high = { field: 'task.priority', operator: 'equals', value: 'HIGH' };
    const low = { field: 'task.priority', operator: 'equals', value: 'LOW' };
    expect(evaluateCondition({ op: 'and', conditions: [high, { op: 'or', conditions: [low, high] }] }, ctx)).toBe(true);
    expect(evaluateCondition({ op: 'and', conditions: [high, low] }, ctx)).toBe(false);
    let deep = high;
    for (let i = 0; i < 10; i++) deep = { op: 'and', conditions: [deep] };
    expect(evaluateCondition(deep, ctx)).toBe(false); // past the depth cap
  });

  test('schema checks operator/value types', () => {
    expect(conditionSchema.safeParse({ field: 'task.points', operator: 'gt', value: '4' }).success).toBe(false);
    expect(conditionSchema.safeParse({ field: 'task.x', operator: 'exists', value: 1 }).success).toBe(false);
    expect(conditionSchema.safeParse({ field: 'task.x', operator: 'in', value: 'a' }).success).toBe(false);
    expect(conditionSchema.safeParse({ field: 'a..b', operator: 'exists' }).success).toBe(false);
    expect(conditionSchema.safeParse({ field: 'task.x', operator: 'matches', value: '.*' }).success).toBe(false);
  });

  test('large contains inputs finish fast (no regex)', () => {
    const big = { s: 'a'.repeat(1e6) };
    const start = Date.now();
    expect(evaluateCondition({ field: 's', operator: 'contains', value: `${'a'.repeat(999)}b` }, big)).toBe(false);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('templating', () => {
  const ctx = { task: { title: 'Fix <!channel> & stuff', tags: ['a', 'b'], n: 3, meta: { a: 1 } } };

  test('resolves dotted paths', () => {
    expect(renderTemplate('{{ task.title }} / {{task.tags}} / {{task.n}} / {{task.tags.1}}', ctx)).toEqual({
      text: 'Fix <!channel> & stuff / a, b / 3 / b',
      warnings: [],
    });
  });

  test('slack escape applies to values only', () => {
    expect(renderTemplate('*New:* {{task.title}} <https://x|link>', ctx, { escape: 'slack' }).text).toBe(
      '*New:* Fix &lt;!channel&gt; &amp; stuff <https://x|link>',
    );
  });

  test('missing values render empty with a warning', () => {
    expect(renderTemplate('a{{task.nope}}b', ctx)).toEqual({ text: 'ab', warnings: [{ code: 'MISSING_VALUE', expression: 'task.nope' }] });
    expect(renderTemplate('{{task.meta}}', ctx).warnings[0].code).toBe('NOT_SCALAR');
    expect(renderTemplate('unclosed {{task.title', ctx).text).toBe('unclosed {{task.title');
  });

  test.each([
    "{{constructor.constructor('return process')()}}",
    '{{constructor}}',
    '{{task.constructor}}',
    '{{task.title.constructor}}',
    '{{__proto__.x}}',
    '{{task.__proto__}}',
    '{{process.env.DATABASE_URL}}',
    '{{global.process}}',
    '{{this}}',
    '{{task.title.length}}',
    '{{task["title"]}}',
    '{{ task.title + 1 }}',
  ])('injection attempt %s renders nothing', (template) => {
    process.env.WORKFLOW_TEST_SECRET = 'top-secret';
    const { text, warnings } = renderTemplate(`${template}{{process.env.WORKFLOW_TEST_SECRET}}`, ctx);
    expect(text).toBe('');
    expect(warnings).toHaveLength(2);
    delete process.env.WORKFLOW_TEST_SECRET;
  });

  test('a context with a hostile shape still cannot run code', () => {
    const hostile = { fn: () => 'ran', date: new Date(0), getter: Object.defineProperty({}, 'x', { get: () => 'ran', enumerable: true }) };
    const out = renderTemplate('{{fn}}{{date}}{{date.toISOString}}{{getter.x}}', hostile);
    expect(out.text).toBe('');
  });

  test('caps output and placeholder counts; pathological input is fast', () => {
    const start = Date.now();
    expect(renderTemplate('{{'.repeat(1e5), ctx).text.length).toBeLessThanOrEqual(TEMPLATE_LIMITS.maxOutput);
    expect(renderTemplate('{{}}'.repeat(1e5), ctx).warnings).toContainEqual({ code: 'INPUT_TRUNCATED' });
    const many = renderTemplate('{{task.n}}'.repeat(500), ctx);
    expect(many.text).toBe('3'.repeat(TEMPLATE_LIMITS.maxPlaceholders));
    expect(many.warnings).toContainEqual({ code: 'TOO_MANY_PLACEHOLDERS' });
    const long = renderTemplate('{{v}}{{v}}{{v}}{{v}}{{v}}{{v}}', { v: 'x'.repeat(5000) });
    expect(long.text.length).toBe(TEMPLATE_LIMITS.maxOutput);
    expect(long.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['VALUE_TRUNCATED', 'OUTPUT_TRUNCATED']));
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

test('workflow module contains no dynamic code execution', () => {
  const dir = path.join(__dirname, '../modules/workflows');
  const banned = [/\beval\s*\(/, /\bnew\s+Function\b/, /\bFunction\s*\(/, /\brequire\s*\(/, /\bimport\s*\(/, /child_process/, /\bnode:vm\b/, /from\s+['"]vm['"]/];
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  expect(files.length).toBeGreaterThanOrEqual(7);
  for (const file of files) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    for (const pattern of banned) expect({ file, match: pattern.test(source) }).toEqual({ file, match: false });
  }
});
