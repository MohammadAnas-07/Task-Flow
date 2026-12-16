import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useStore } from 'zustand';
import { Background, Controls, ReactFlow, ReactFlowProvider, applyEdgeChanges, applyNodeChanges, useReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import '../components/workflow/builder.css';
import { AlertCircle, ArrowLeft, Eye, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  fetchProject,
  fetchWorkflow,
  fetchWorkflowCatalog,
  fetchWorkflowIntegrations,
  saveWorkflowDraft,
} from '../api/queries';
import { queryKeys } from '../lib/queryKeys';
import { canEditWorkflows, catalogEntry, connectionProblem, createEditorStore, problemsByNode } from '../lib/workflowEditor';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from '../components/LoadingSpinner';
import ConfigPanel from '../components/workflow/ConfigPanel';
import { BuilderContext, nodeTypes } from '../components/workflow/WorkflowNode';

const DRAG_TYPE = 'application/x-taskflow-node';
const CATEGORY_ORDER = [
  ['trigger', 'Triggers'],
  ['condition', 'Conditions'],
  ['action', 'Actions'],
  ['flow', 'Flow control'],
];
const errorText = (err, fallback) => err?.response?.data?.error || fallback;

function NodeSidebar({ catalog, readOnly, onAdd }) {
  return (
    <aside className="w-[200px] flex-shrink-0 overflow-y-auto border-r border-theme-border bg-white p-3" aria-label="Available nodes">
      {CATEGORY_ORDER.map(([category, title]) => (
        <section key={category} className="mb-4">
          <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-theme-text-secondary">{title}</h3>
          <ul className="space-y-1.5">
            {catalog.nodes
              .filter((n) => n.category === category)
              .map((n) => (
                <li key={n.type}>
                  <button
                    type="button"
                    draggable={!readOnly}
                    disabled={readOnly}
                    onDragStart={(e) => {
                      e.dataTransfer.setData(DRAG_TYPE, n.type);
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onClick={() => onAdd(n.type)}
                    className="w-full rounded-[10px] border border-theme-border bg-white px-3 py-2 text-left text-[13px] text-theme-text hover:border-theme-border-hover hover:bg-theme-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus disabled:cursor-not-allowed disabled:opacity-60"
                    title={readOnly ? 'View only' : 'Click or drag onto the canvas'}
                  >
                    {n.label}
                  </button>
                </li>
              ))}
          </ul>
        </section>
      ))}
    </aside>
  );
}

function Builder({ projectId, workflow, catalog, integrations, readOnly, initialValidation }) {
  // Loaded once per workflow (the parent keys this by id); later refetches never overwrite unsaved edits.
  const [store] = useState(() => {
    const s = createEditorStore();
    s.getState().load({ definition: workflow.draft, catalog, validation: initialValidation, readOnly });
    return s;
  });
  const queryClient = useQueryClient();
  const nodes = useStore(store, (s) => s.nodes);
  const edges = useStore(store, (s) => s.edges);
  const selectedId = useStore(store, (s) => s.selectedId);
  const validation = useStore(store, (s) => s.validation);
  const warnings = useStore(store, (s) => s.warnings);
  const notice = useStore(store, (s) => s.notice);
  const dirty = useStore(store, (s) => s.revision !== s.savedRevision);
  const { screenToFlowPosition, setCenter } = useReactFlow();
  const canvasRef = useRef(null);

  const problems = useMemo(() => problemsByNode(validation, edges), [validation, edges]);
  const context = useMemo(() => ({ catalog, problems }), [catalog, problems]);
  const selected = nodes.find((n) => n.id === selectedId);
  const trigger = nodes.find((n) => n.id === catalog.triggerId);
  const variables = catalog.triggers.find((t) => t.type === trigger?.data.nodeType)?.variables ?? [];
  const displayEdges = useMemo(() => edges.map((e) => (e.sourceHandle ? { ...e, label: e.sourceHandle } : e)), [edges]);

  // Leave warnings: browser close/reload, and in-app navigation.
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    if (window.confirm('You have unsaved changes. Leave without saving?')) blocker.proceed();
    else blocker.reset();
  }, [blocker]);

  const save = useMutation({
    mutationFn: ({ definition }) => saveWorkflowDraft(projectId, workflow.id, definition),
    onSuccess: (data, { revision }) => {
      store.getState().saved(revision, data);
      // Keep the cache in step, so reopening the builder shows this draft, not the one fetched earlier.
      queryClient.setQueryData(queryKeys.workflow(projectId, workflow.id), { workflow: data.workflow, validation: data.validation ?? [] });
      queryClient.invalidateQueries({ queryKey: queryKeys.workflows(projectId), exact: true });
      toast.success(data.validation?.length ? 'Draft saved; fix the listed problems before publishing' : 'Draft saved');
    },
    onError: (err) => {
      const errors = err?.response?.data?.errors;
      if (Array.isArray(errors)) store.setState({ validation: errors, warnings: [] });
      toast.error(errorText(err, 'Could not save the draft'));
    },
  });
  const onSave = useCallback(() => {
    const s = store.getState();
    if (s.readOnly || save.isPending) return;
    save.mutate({ definition: s.definition(), revision: s.revision });
  }, [store, save]);

  // Ctrl/Cmd+S saves.
  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSave]);

  const onNodesChange = useCallback(
    (changes) => {
      const edited = changes.some((c) => c.type === 'position' || c.type === 'remove' || c.type === 'add');
      const s = store.getState();
      s.setNodes(applyNodeChanges(s.readOnly ? changes.filter((c) => c.type === 'select' || c.type === 'dimensions') : changes, s.nodes), edited);
    },
    [store]
  );
  const onEdgesChange = useCallback(
    (changes) => {
      const s = store.getState();
      s.setEdges(applyEdgeChanges(s.readOnly ? changes.filter((c) => c.type === 'select') : changes, s.edges), changes.some((c) => c.type === 'remove'));
    },
    [store]
  );
  const isValidConnection = useCallback((c) => {
    const s = store.getState();
    return !s.readOnly && connectionProblem(s.catalog, s.nodes, s.edges, c) === null;
  }, [store]);

  const addAt = (nodeType, position) => store.getState().addNode(nodeType, position);
  const addFromSidebar = (nodeType) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const center = rect ? screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 3 }) : { x: 0, y: 0 };
    const jitter = (store.getState().nodes.length % 5) * 24; // keep repeated clicks from stacking exactly
    addAt(nodeType, { x: Math.round(center.x - 110 + jitter), y: Math.round(center.y + jitter) });
  };
  const onDrop = (e) => {
    const nodeType = e.dataTransfer.getData(DRAG_TYPE);
    if (!nodeType) return;
    e.preventDefault();
    const p = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    addAt(nodeType, { x: Math.round(p.x - 110), y: Math.round(p.y - 20) });
  };

  useEffect(() => {
    if (!notice) return;
    toast.error(notice, { id: 'builder-notice' });
    store.getState().clearNotice();
  }, [notice, store]);

  const focusNode = (id) => {
    const node = store.getState().nodes.find((n) => n.id === id);
    if (!node) return;
    store.getState().setNodes(store.getState().nodes.map((n) => ({ ...n, selected: n.id === id })), false);
    store.getState().select(id);
    setCenter(node.position.x + 110, node.position.y + 30, { zoom: 1, duration: 300 });
  };

  const placeholder = 'Coming in the next chunk';

  return (
    <BuilderContext.Provider value={context}>
      <div className="flex h-[calc(100vh-112px)] min-h-[560px] flex-col overflow-hidden rounded-[16px] border border-theme-border bg-theme-secondary lg:h-[calc(100vh-144px)]">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-3 border-b border-theme-border bg-white px-4 py-2.5">
          <Link to={`/workflows?project=${projectId}`} className="rounded-md p-1.5 text-theme-text-secondary hover:bg-theme-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus" aria-label="Back to workflows">
            <ArrowLeft className="h-5 w-5" aria-hidden="true" />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[17px] font-semibold text-theme-text">{workflow.name}</h1>
            <p className="text-[12px] text-theme-text-secondary" aria-live="polite">
              {workflow.status}
              {workflow.latestVersion ? ` · v${workflow.latestVersion} published` : ''}
              {readOnly ? '' : dirty ? ' · Unsaved changes' : ' · All changes saved'}
            </p>
          </div>
          {readOnly && (
            <span className="flex items-center gap-1.5 rounded-md bg-theme-tertiary px-2 py-1 text-[12px] font-medium text-theme-text-secondary">
              <Eye className="h-4 w-4" aria-hidden="true" /> View only
            </span>
          )}
          {!readOnly && (
            <button type="button" onClick={onSave} disabled={!dirty || save.isPending} className="btn-primary !px-4 !py-2 !text-[14px]">
              <Save className="h-4 w-4" aria-hidden="true" />
              {save.isPending ? 'Saving…' : 'Save'}
            </button>
          )}
          {['Test', 'Publish', 'Activate'].map((label) => (
            <button key={label} type="button" disabled title={placeholder} className="btn-secondary !px-4 !py-2 !text-[14px]">
              {label}
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1">
          <NodeSidebar catalog={catalog} readOnly={readOnly} onAdd={addFromSidebar} />

          <div ref={canvasRef} className="min-w-0 flex-1" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
            <ReactFlow
              nodes={nodes}
              edges={displayEdges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={(c) => store.getState().connect(c)}
              isValidConnection={isValidConnection}
              onSelectionChange={({ nodes: picked }) => store.getState().select(picked[0]?.id ?? null)}
              nodesDraggable={!readOnly}
              nodesConnectable={!readOnly}
              edgesFocusable={!readOnly}
              elementsSelectable
              deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
              fitView
              fitViewOptions={{ maxZoom: 1 }}
              aria-label="Workflow canvas"
            >
              <Background gap={16} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </div>

          <aside className="w-[300px] flex-shrink-0 overflow-y-auto border-l border-theme-border bg-white" aria-label="Node configuration">
            <ConfigPanel
              key={selected?.id ?? 'none'}
              node={selected}
              entry={selected ? catalogEntry(catalog, selected.data.nodeType) : undefined}
              readOnly={readOnly}
              variables={variables}
              integrations={integrations}
              problems={selected ? problems.get(selected.id) ?? [] : []}
              onChange={(config) => store.getState().updateConfig(selected.id, config)}
              onDelete={() => store.getState().removeSelected()}
            />
          </aside>
        </div>

        {/* Validation panel */}
        <section className="max-h-[160px] flex-shrink-0 overflow-y-auto border-t border-theme-border bg-white px-4 py-2" aria-label="Validation">
          <h2 className="mb-1 text-[12px] font-semibold uppercase tracking-wide text-theme-text-secondary">
            Validation {validation.length ? `(${validation.length})` : ''}
            {dirty && <span className="ml-2 font-normal normal-case">(as of the last save)</span>}
          </h2>
          {validation.length === 0 && warnings.length === 0 ? (
            <p className="text-[13px] text-theme-text-secondary">No problems found.</p>
          ) : (
            <ul className="space-y-1 text-[13px]">
              {validation.map((p, i) => {
                const nodeId = p.nodeId ?? (Number.isInteger(p.edgeIndex) ? edges[p.edgeIndex]?.source : undefined);
                return (
                  <li key={`e${i}`} className="flex items-start gap-2 text-red-700">
                    <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                    {nodeId && nodes.some((n) => n.id === nodeId) ? (
                      <button type="button" className="text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus" onClick={() => focusNode(nodeId)}>
                        <span className="font-mono text-[12px]">{nodeId}</span>: {p.message}
                      </button>
                    ) : (
                      <span>{p.message}</span>
                    )}
                  </li>
                );
              })}
              {warnings.map((w, i) => (
                <li key={`w${i}`} className="flex items-start gap-2 text-amber-700">
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" aria-hidden="true" />
                  <span>{w.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </BuilderContext.Provider>
  );
}

export default function WorkflowBuilder() {
  const { projectId, workflowId } = useParams();
  const { user } = useAuth();
  const project = useQuery({ queryKey: queryKeys.project(projectId), queryFn: () => fetchProject(projectId) });
  const workflow = useQuery({ queryKey: queryKeys.workflow(projectId, workflowId), queryFn: () => fetchWorkflow(projectId, workflowId) });
  const catalog = useQuery({ queryKey: queryKeys.workflowCatalog(projectId), queryFn: () => fetchWorkflowCatalog(projectId), staleTime: Infinity });
  const integrations = useQuery({ queryKey: queryKeys.workflowIntegrations(projectId), queryFn: () => fetchWorkflowIntegrations(projectId) });

  const failed = project.error || workflow.error || catalog.error;
  if (failed) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3" role="alert">
        <AlertCircle className="h-12 w-12 text-red-400" />
        <p className="font-semibold text-red-500">{errorText(failed, 'Failed to load the workflow')}</p>
        <Link to="/workflows" className="btn-secondary">Back to workflows</Link>
      </div>
    );
  }
  if (project.isPending || workflow.isPending || catalog.isPending) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  return (
    <ReactFlowProvider>
      <Builder
        key={workflowId}
        projectId={projectId}
        workflow={workflow.data.workflow}
        initialValidation={workflow.data.validation ?? []}
        catalog={catalog.data}
        integrations={integrations.data ?? []}
        readOnly={!canEditWorkflows(project.data, user?.id)}
      />
    </ReactFlowProvider>
  );
}
