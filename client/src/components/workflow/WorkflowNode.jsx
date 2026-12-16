import { createContext, memo, useContext } from 'react';
import { Handle, Position } from '@xyflow/react';
import { AlertTriangle, Flag, GitBranch, Timer, Zap, Play } from 'lucide-react';

// Shared by every node: the catalog (labels, handles) and server problems per node id.
export const BuilderContext = createContext({ catalog: null, problems: new Map() });

const STYLE = {
  trigger: { icon: Zap, tag: 'Trigger', accent: 'border-l-indigo-500' },
  condition: { icon: GitBranch, tag: 'Condition', accent: 'border-l-amber-500' },
  action: { icon: Play, tag: 'Action', accent: 'border-l-emerald-500' },
  flow: { icon: Timer, tag: 'Flow', accent: 'border-l-slate-500' },
};

function WorkflowNode({ id, type, data, selected }) {
  const { catalog, problems } = useContext(BuilderContext);
  const entry = catalog?.nodes?.find((n) => n.type === data.nodeType);
  const style = STYLE[type] ?? STYLE.action;
  const Icon = data.nodeType === 'end' ? Flag : style.icon;
  const issues = problems.get(id) ?? [];
  const label = entry?.label ?? `Unknown: ${data.nodeType || '(no type)'}`;
  const handles = entry?.handles ?? [];
  const hasOutputs = entry ? entry.hasOutputs : true;

  return (
    <div
      className={`w-[220px] rounded-[12px] border border-l-4 bg-white px-3 py-2 shadow-sm ${style.accent} ${
        issues.length ? 'border-red-500 ring-2 ring-red-200' : selected ? 'border-theme-text' : 'border-theme-border'
      }`}
      aria-label={`${style.tag}: ${label}${issues.length ? `, ${issues.length} problem${issues.length > 1 ? 's' : ''}` : ''}`}
    >
      {type !== 'trigger' && <Handle type="target" position={Position.Top} aria-label="Input" />}
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 flex-shrink-0 text-theme-text-secondary" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] uppercase tracking-wide text-theme-text-secondary">{style.tag}</p>
          <p className="truncate text-[14px] font-medium text-theme-text">{label}</p>
        </div>
        {issues.length > 0 && <AlertTriangle className="h-4 w-4 flex-shrink-0 text-red-500" aria-hidden="true" />}
      </div>
      {handles.length > 0 ? (
        <div className="mt-2 flex justify-around text-[11px] font-medium text-theme-text-secondary">
          {handles.map((h) => (
            <span key={h}>{h}</span>
          ))}
          {handles.map((h, i) => (
            <Handle
              key={h}
              id={h}
              type="source"
              position={Position.Bottom}
              style={{ left: `${((i + 1) * 100) / (handles.length + 1)}%` }}
              aria-label={`${h} branch`}
            />
          ))}
        </div>
      ) : (
        hasOutputs && <Handle type="source" position={Position.Bottom} aria-label="Output" />
      )}
    </div>
  );
}

const Memo = memo(WorkflowNode);
export const nodeTypes = { trigger: Memo, condition: Memo, action: Memo, flow: Memo };
