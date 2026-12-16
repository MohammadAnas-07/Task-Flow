import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canEditWorkflows, connectionProblem, createEditorStore, fromDefinition, problemsByNode, toDefinition } from './workflowEditor.js';

// Trimmed copy of GET /workflow-catalog: only the fields the editor logic reads.
const catalog = {
  triggerId: 'trigger',
  limits: { maxNodes: 3, maxEdges: 100, maxFanOut: 2 },
  nodes: [
    { type: 'task.created', category: 'trigger', handles: [], hasOutputs: true, defaultConfig: {} },
    { type: 'condition', category: 'condition', handles: ['true', 'false'], hasOutputs: true, defaultConfig: { field: 'task.priority', operator: 'equals', value: 'HIGH' } },
    { type: 'action.slack.send_message', category: 'action', handles: [], hasOutputs: true, defaultConfig: {} },
    { type: 'end', category: 'flow', handles: [], hasOutputs: false, defaultConfig: {} },
  ],
};

const def = {
  schemaVersion: 1,
  trigger: { type: 'task.created', config: {}, position: { x: 0, y: 0 } },
  nodes: [
    { id: 'check', type: 'condition', config: { field: 'task.priority', operator: 'equals', value: 'HIGH' }, position: { x: 0, y: 150 } },
    { id: 'msg', type: 'action.slack.send_message', config: { integrationId: 'i1', message: 'Hi {{task.title}}' }, position: { x: 0, y: 300 } },
  ],
  edges: [
    { id: 'e1', source: 'trigger', target: 'check' },
    { id: 'e2', source: 'check', target: 'msg', sourceHandle: 'true' },
  ],
};

const loaded = (definition = def, readOnly = false) => {
  const store = createEditorStore();
  store.getState().load({ definition, catalog, readOnly });
  return store;
};

test('definition round-trips through the canvas model unchanged', () => {
  const { nodes, edges } = fromDefinition(def, catalog);
  assert.equal(nodes[0].type, 'trigger');
  assert.equal(nodes[1].type, 'condition');
  assert.deepEqual(toDefinition(nodes, edges), def);
});

test('React Flow runtime fields never reach the saved definition', () => {
  const { nodes, edges } = fromDefinition(def, catalog);
  const noisy = nodes.map((n) => ({ ...n, selected: true, dragging: false, measured: { width: 1, height: 2 }, position: { x: 10.6, y: -3.2 } }));
  const noisyEdges = edges.map((e) => ({ ...e, selected: true, targetHandle: null, sourceHandle: e.sourceHandle ?? null, animated: true }));
  const out = toDefinition(noisy, noisyEdges);
  assert.deepEqual(Object.keys(out.nodes[0]).sort(), ['config', 'id', 'position', 'type']);
  assert.deepEqual(out.nodes[0].position, { x: 11, y: -3 });
  assert.deepEqual(out.edges[0], { id: 'e1', source: 'trigger', target: 'check' });
  assert.deepEqual(Object.keys(out.edges[1]).sort(), ['id', 'source', 'sourceHandle', 'target']);
});

test('broken or unknown input loads without throwing', () => {
  for (const bad of [null, undefined, 'x', 42, [], { nodes: 'no' }, { nodes: [null, 1, { id: 'a', type: 'mystery' }], edges: [null, { source: 'a' }] }]) {
    const { nodes, edges } = fromDefinition(bad, catalog);
    assert.ok(Array.isArray(nodes) && Array.isArray(edges));
  }
  const { nodes } = fromDefinition({ nodes: [{ id: 'a', type: 'mystery', position: { x: 'NaN' } }] }, catalog);
  assert.equal(nodes[0].type, 'action');
  assert.deepEqual(nodes[0].position, { x: 0, y: 140 });
  // no trigger: the definition is written without one (drafts allow it)
  assert.equal('trigger' in toDefinition(nodes, []), false);
});

test('connection rules', () => {
  const { nodes, edges } = fromDefinition(def, catalog);
  const withEnd = [...nodes, { id: 'stop', type: 'flow', position: { x: 0, y: 0 }, data: { nodeType: 'end', config: {} } }];
  const problem = (c) => connectionProblem(catalog, withEnd, edges, c);
  assert.equal(problem({ source: 'msg', target: 'msg' }), 'A node cannot connect to itself');
  assert.equal(problem({ source: 'msg', target: 'trigger' }), 'Nothing can connect into the trigger');
  assert.equal(problem({ source: 'stop', target: 'msg' }), 'This node has no outputs');
  assert.equal(problem({ source: 'check', target: 'stop' }), 'Pick a branch: true or false');
  assert.equal(problem({ source: 'check', target: 'msg', sourceHandle: 'true' }), 'Already connected');
  assert.equal(problem({ source: 'check', target: 'stop', sourceHandle: 'false' }), null);
  assert.equal(problem({ source: 'msg', target: 'stop' }), null);
  assert.equal(problem({ source: 'ghost', target: 'stop' }), 'Unknown node');
  const fanned = [...edges, { id: 'x', source: 'check', target: 'stop', sourceHandle: 'false' }];
  assert.equal(connectionProblem(catalog, withEnd, fanned, { source: 'check', target: 'msg', sourceHandle: 'false' }), 'At most 2 outgoing connections');
});

test('store: add nodes with one trigger and the node cap, short ids, default config copied', () => {
  const store = loaded({ schemaVersion: 1, nodes: [], edges: [] });
  const s = () => store.getState();
  assert.equal(s().addNode('task.created', { x: 0, y: 0 }), 'trigger');
  assert.equal(s().addNode('task.created', { x: 0, y: 0 }), null);
  assert.equal(s().notice, 'A workflow has exactly one trigger');
  const ids = [s().addNode('condition', { x: 0, y: 1 }), s().addNode('end', { x: 0, y: 2 }), s().addNode('end', { x: 0, y: 3 })];
  assert.ok(ids.every((id) => /^n_[a-z0-9]{8}$/.test(id)));
  assert.equal(s().addNode('end', { x: 0, y: 4 }), null);
  assert.equal(s().notice, 'At most 3 nodes');
  const cond = s().nodes.find((n) => n.id === ids[0]);
  cond.data.config.value = 'changed';
  assert.equal(catalog.nodes[1].defaultConfig.value, 'HIGH');
  assert.equal(s().selectedId, ids[2]);
  assert.equal(s().addNode('no.such.type', { x: 0, y: 0 }), null);
});

test('store: connect creates short edge ids and refuses bad edges', () => {
  const store = loaded();
  const s = () => store.getState();
  const endId = s().addNode('end', { x: 0, y: 0 });
  assert.equal(s().connect({ source: 'check', target: endId, sourceHandle: 'false' }), true);
  const edge = s().edges.at(-1);
  assert.match(edge.id, /^e_[a-z0-9]{8}$/);
  assert.equal(edge.sourceHandle, 'false');
  assert.equal(s().connect({ source: endId, target: 'msg' }), false);
  assert.equal(s().notice, 'This node has no outputs');
});

test('store: dirty tracks edits, and a save only clears edits made before it was sent', () => {
  const store = loaded();
  const s = () => store.getState();
  assert.equal(s().isDirty(), false);
  s().setNodes(s().nodes.map((n) => ({ ...n, selected: true })), false);
  assert.equal(s().isDirty(), false);
  s().updateConfig('msg', { integrationId: 'i1', message: 'changed' });
  assert.equal(s().isDirty(), true);
  const sent = s().revision;
  s().setNodes(s().nodes.map((n) => (n.id === 'msg' ? { ...n, position: { x: 5, y: 5 } } : n)), true);
  s().saved(sent, { validation: [{ code: 'X', nodeId: 'msg', message: 'bad' }] });
  assert.equal(s().isDirty(), true, 'the move after the save started is still unsaved');
  assert.deepEqual(s().validation, [{ code: 'X', nodeId: 'msg', message: 'bad' }]);
  s().saved(s().revision);
  assert.equal(s().isDirty(), false);
  assert.equal(s().definition().nodes.find((n) => n.id === 'msg').config.message, 'changed');
});

test('store: removeSelected drops the node and its edges', () => {
  const store = loaded();
  const s = () => store.getState();
  s().select('check');
  s().removeSelected();
  assert.deepEqual(s().nodes.map((n) => n.id), ['trigger', 'msg']);
  assert.deepEqual(s().edges, []);
  assert.equal(s().isDirty(), true);
});

test('store: read-only refuses every edit', () => {
  const store = loaded(def, true);
  const s = () => store.getState();
  const before = s().definition();
  assert.equal(s().addNode('end', { x: 0, y: 0 }), null);
  assert.equal(s().connect({ source: 'msg', target: 'check' }), false);
  s().updateConfig('msg', {});
  s().select('msg');
  s().removeSelected();
  assert.deepEqual(s().definition(), before);
  s().setNodes(s().nodes.map((n) => ({ ...n, selected: true })), true); // selection still works
  assert.equal(s().isDirty(), false);
});

test('problemsByNode maps node ids and edge indexes', () => {
  const edges = [{ id: 'e1', source: 'a', target: 'b' }];
  const map = problemsByNode([
    { code: 'A', nodeId: 'x', message: 'one' },
    { code: 'B', nodeId: 'x', message: 'two' },
    { code: 'C', edgeIndex: 0, message: 'edge' },
    { code: 'D', message: 'global' },
  ], edges);
  assert.deepEqual([...map], [['x', ['one', 'two']], ['a', ['edge']]]);
});

test('canEditWorkflows: owner or ADMIN only', () => {
  const project = { ownerId: 'o', members: [{ user: { id: 'a' }, role: 'ADMIN' }, { user: { id: 'm' }, role: 'MEMBER' }] };
  assert.equal(canEditWorkflows(project, 'o'), true);
  assert.equal(canEditWorkflows(project, 'a'), true);
  assert.equal(canEditWorkflows(project, 'm'), false);
  assert.equal(canEditWorkflows(project, 'x'), false);
  assert.equal(canEditWorkflows(undefined, 'o'), false);
});
