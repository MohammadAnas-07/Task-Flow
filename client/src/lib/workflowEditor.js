// Workflow builder state, kept free of React and React Flow so node --test can cover it.
// Canvas node: { id, type: category, position, data: { nodeType, config } }; the trigger uses catalog.triggerId.
// Canvas edge: { id, source, target, sourceHandle? }. toDefinition writes only the keys the server's strict
// draft schema accepts, so React Flow's extra fields (selected, measured, ...) never reach a save.
import { createStore } from 'zustand/vanilla';

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
const shortId = (prefix, taken) => {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = prefix + Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join('');
    if (!taken.has(id)) return id;
  }
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const point = (p, fallback) =>
  isObject(p) && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : fallback;

export const catalogEntry = (catalog, nodeType) => catalog?.nodes?.find((n) => n.type === nodeType);

// Never throws: an unknown type or odd config still loads, and the validation panel explains it.
export const fromDefinition = (def, catalog) => {
  const triggerId = catalog?.triggerId ?? 'trigger';
  const d = isObject(def) ? def : {};
  const nodes = [];
  if (isObject(d.trigger)) {
    nodes.push({
      id: triggerId,
      type: 'trigger',
      position: point(d.trigger.position, { x: 0, y: 0 }),
      data: { nodeType: String(d.trigger.type ?? ''), config: d.trigger.config ?? {} },
    });
  }
  (Array.isArray(d.nodes) ? d.nodes : []).filter(isObject).forEach((n, i) => {
    nodes.push({
      id: String(n.id),
      type: catalogEntry(catalog, n.type)?.category ?? 'action',
      position: point(n.position, { x: 0, y: 140 * (i + 1) }),
      data: { nodeType: String(n.type ?? ''), config: n.config ?? {} },
    });
  });
  const edges = (Array.isArray(d.edges) ? d.edges : []).filter(isObject).map((e, i) => ({
    id: typeof e.id === 'string' && e.id ? e.id : `e${i}`,
    source: String(e.source),
    target: String(e.target),
    ...(typeof e.sourceHandle === 'string' && e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
  }));
  return { nodes, edges };
};

export const toDefinition = (nodes, edges, triggerId = 'trigger') => {
  const pos = (p) => ({ x: Math.round(p?.x ?? 0), y: Math.round(p?.y ?? 0) });
  const trigger = nodes.find((n) => n.id === triggerId);
  return {
    schemaVersion: 1,
    ...(trigger ? { trigger: { type: trigger.data.nodeType, config: trigger.data.config ?? {}, position: pos(trigger.position) } } : {}),
    nodes: nodes
      .filter((n) => n.id !== triggerId)
      .map((n) => ({ id: n.id, type: n.data.nodeType, config: n.data.config ?? {}, position: pos(n.position) })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(typeof e.sourceHandle === 'string' && e.sourceHandle ? { sourceHandle: e.sourceHandle } : {}),
    })),
  };
};

// Why a connection is refused, or null when it is allowed. The server re-checks everything on publish.
export const connectionProblem = (catalog, nodes, edges, { source, target, sourceHandle }) => {
  const triggerId = catalog?.triggerId ?? 'trigger';
  if (!source || !target) return 'Incomplete connection';
  if (source === target) return 'A node cannot connect to itself';
  if (target === triggerId) return 'Nothing can connect into the trigger';
  const sourceNode = nodes.find((n) => n.id === source);
  if (!sourceNode || !nodes.some((n) => n.id === target)) return 'Unknown node';
  const entry = catalogEntry(catalog, sourceNode.data.nodeType);
  if (entry && !entry.hasOutputs) return 'This node has no outputs';
  const handle = sourceHandle || undefined;
  if (entry?.handles.length && !entry.handles.includes(handle)) return `Pick a branch: ${entry.handles.join(' or ')}`;
  if (edges.some((e) => e.source === source && e.target === target && (e.sourceHandle || undefined) === handle)) {
    return 'Already connected';
  }
  if (edges.length >= (catalog?.limits?.maxEdges ?? Infinity)) return `At most ${catalog.limits.maxEdges} connections`;
  const maxFanOut = catalog?.limits?.maxFanOut ?? Infinity;
  if (edges.filter((e) => e.source === source).length >= maxFanOut) return `At most ${maxFanOut} outgoing connections`;
  return null;
};

// Node id -> messages, for highlighting. Edge errors fall back to the edge's source node.
export const problemsByNode = (validation, edges) => {
  const map = new Map();
  for (const problem of validation ?? []) {
    const id = problem.nodeId ?? (Number.isInteger(problem.edgeIndex) ? edges[problem.edgeIndex]?.source : undefined);
    if (!id) continue;
    map.set(id, [...(map.get(id) ?? []), problem.message]);
  }
  return map;
};

export const createEditorStore = () =>
  createStore((set, get) => {
    // Every edit bumps revision; a save records the revision it sent, so edits made meanwhile stay unsaved.
    const edit = (patch) => set((s) => ({ ...patch(s), revision: s.revision + 1 }));
    return {
      catalog: null,
      nodes: [],
      edges: [],
      selectedId: null,
      readOnly: true,
      validation: [],
      warnings: [],
      notice: null,
      revision: 0,
      savedRevision: 0,

      load: ({ definition, catalog, validation = [], readOnly }) =>
        set({ ...fromDefinition(definition, catalog), catalog, validation, warnings: [], readOnly, selectedId: null, notice: null, revision: 0, savedRevision: 0 }),

      definition: () => toDefinition(get().nodes, get().edges, get().catalog?.triggerId),
      isDirty: () => get().revision !== get().savedRevision,

      // React Flow hands back the next arrays; only real edits (move, delete) change the dirty flag.
      setNodes: (nodes, edited) => (edited && !get().readOnly ? edit(() => ({ nodes })) : set({ nodes })),
      setEdges: (edges, edited) => (edited && !get().readOnly ? edit(() => ({ edges })) : set({ edges })),
      select: (selectedId) => set({ selectedId }),
      clearNotice: () => set({ notice: null }),

      addNode: (nodeType, position) => {
        const { catalog, nodes, readOnly } = get();
        const entry = catalogEntry(catalog, nodeType);
        if (readOnly || !entry) return null;
        const triggerId = catalog.triggerId;
        let id;
        if (entry.category === 'trigger') {
          if (nodes.some((n) => n.id === triggerId)) {
            set({ notice: 'A workflow has exactly one trigger' });
            return null;
          }
          id = triggerId;
        } else {
          if (nodes.filter((n) => n.id !== triggerId).length >= catalog.limits.maxNodes) {
            set({ notice: `At most ${catalog.limits.maxNodes} nodes` });
            return null;
          }
          id = shortId('n_', new Set(nodes.map((n) => n.id)));
        }
        const node = { id, type: entry.category, position, data: { nodeType, config: structuredClone(entry.defaultConfig ?? {}) } };
        edit((s) => ({ nodes: [...s.nodes, node], selectedId: id, notice: null }));
        return id;
      },

      connect: (connection) => {
        const { catalog, nodes, edges, readOnly } = get();
        if (readOnly) return false;
        const problem = connectionProblem(catalog, nodes, edges, connection);
        if (problem) {
          set({ notice: problem });
          return false;
        }
        const edge = {
          id: shortId('e_', new Set(edges.map((e) => e.id))),
          source: connection.source,
          target: connection.target,
          ...(connection.sourceHandle ? { sourceHandle: connection.sourceHandle } : {}),
        };
        edit((s) => ({ edges: [...s.edges, edge], notice: null }));
        return true;
      },

      updateConfig: (id, config) => {
        if (get().readOnly) return;
        edit((s) => ({ nodes: s.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, config } } : n)) }));
      },

      removeSelected: () => {
        const { selectedId, readOnly } = get();
        if (readOnly || !selectedId) return;
        edit((s) => ({
          nodes: s.nodes.filter((n) => n.id !== selectedId),
          edges: s.edges.filter((e) => e.source !== selectedId && e.target !== selectedId),
          selectedId: null,
        }));
      },

      saved: (revisionSent, { validation = [], warnings = [] } = {}) => set({ savedRevision: revisionSent, validation, warnings }),
    };
  });

// Same rule as the server (requireRole('ADMIN')) and ProjectDetail: the owner or an ADMIN edits; a MEMBER views.
export const canEditWorkflows = (project, userId) =>
  Boolean(project && userId) &&
  (project.ownerId === userId || project.members?.some((m) => m.user?.id === userId && m.role === 'ADMIN') === true);
