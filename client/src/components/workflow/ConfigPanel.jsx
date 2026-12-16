import { useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';

// Config form generated from the catalog's JSON Schema (string, number, enum, boolean, enum lists); anything
// else (the recursive condition, unknown shapes) falls back to a JSON editor. Never throws on odd input.
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const humanize = (key) => key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());

// A nullable field ({ anyOf: [X, { type: 'null' }] }) is edited as X; clearing it removes the key.
const unwrap = (schema) => {
  if (Array.isArray(schema?.anyOf)) {
    const rest = schema.anyOf.filter((s) => s?.type !== 'null');
    if (rest.length === 1) return rest[0];
  }
  return schema ?? {};
};

const kindOf = (schema) => {
  const s = unwrap(schema);
  if (Array.isArray(s.enum)) return 'enum';
  if (s.type === 'string') return 'string';
  if (s.type === 'integer' || s.type === 'number') return 'number';
  if (s.type === 'boolean') return 'boolean';
  if (s.type === 'array' && Array.isArray(s.items?.enum)) return 'enumList';
  return 'json';
};

const fieldClass =
  'w-full rounded-[10px] border border-theme-border bg-white px-3 py-2 text-[14px] text-theme-text focus:outline-none focus:ring-2 focus:ring-theme-border-focus disabled:bg-theme-secondary disabled:text-theme-text-secondary';

// Text kept locally while invalid; the store only gets JSON that parses.
function JsonField({ id, value, onChange, disabled }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [error, setError] = useState(null);
  return (
    <>
      <textarea
        id={id}
        rows={8}
        className={`${fieldClass} font-mono text-[12px]`}
        value={text}
        disabled={disabled}
        aria-invalid={!!error}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setError(null);
          } catch {
            setError('Not valid JSON yet; the last valid value is kept');
          }
        }}
      />
      {error && <p className="mt-1 text-[12px] text-red-600">{error}</p>}
    </>
  );
}

function TemplateField({ id, value, onChange, disabled, variables, maxLength }) {
  const ref = useRef(null);
  const insert = (variable) => {
    const el = ref.current;
    const text = typeof value === 'string' ? value : '';
    const at = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const token = `{{${variable}}}`;
    onChange(text.slice(0, at) + token + text.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + token.length, at + token.length);
    });
  };
  return (
    <>
      <textarea
        ref={ref}
        id={id}
        rows={4}
        maxLength={maxLength}
        className={fieldClass}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {!disabled && (
        <select
          aria-label="Insert variable"
          className={`${fieldClass} mt-2`}
          value=""
          onChange={(e) => e.target.value && insert(e.target.value)}
        >
          <option value="">{variables.length ? 'Insert variable…' : 'Add a trigger to get variables'}</option>
          {variables.map((v) => (
            <option key={v} value={v}>{`{{${v}}}`}</option>
          ))}
        </select>
      )}
    </>
  );
}

function Field({ name, schema, required, value, onChange, disabled, variables, integrations, nodeType }) {
  const id = `cfg-${name}`;
  const s = unwrap(schema);
  const kind = kindOf(schema);
  const label = (
    <label htmlFor={id} className="mb-1 block text-[13px] font-medium text-theme-text">
      {s.title ?? humanize(name)}
      {required && <span className="text-red-600"> *</span>}
    </label>
  );

  if (nodeType === 'action.slack.send_message' && name === 'integrationId') {
    const known = integrations.some((i) => i.id === value);
    return (
      <div>
        {label}
        <select id={id} className={fieldClass} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">{integrations.length ? 'Pick a connected Slack channel' : 'No connected Slack integration'}</option>
          {value && !known && <option value={value}>Unknown or disconnected ({value})</option>}
          {integrations.map((i) => (
            <option key={i.id} value={i.id}>{i.displayName}</option>
          ))}
        </select>
      </div>
    );
  }

  if (kind === 'enum') {
    return (
      <div>
        {label}
        <select id={id} className={fieldClass} value={value ?? ''} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}>
          <option value="">{required ? 'Choose…' : '(none)'}</option>
          {s.enum.map((opt) => (
            <option key={String(opt)} value={opt}>{String(opt)}</option>
          ))}
        </select>
      </div>
    );
  }
  if (kind === 'string') {
    return (
      <div>
        {label}
        {s['x-template'] ? (
          <TemplateField id={id} value={value} onChange={(v) => onChange(v === '' ? undefined : v)} disabled={disabled} variables={variables} maxLength={s.maxLength} />
        ) : (
          <input
            id={id}
            className={fieldClass}
            value={typeof value === 'string' ? value : ''}
            maxLength={s.maxLength}
            disabled={disabled}
            onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
          />
        )}
      </div>
    );
  }
  if (kind === 'number') {
    return (
      <div>
        {label}
        <input
          id={id}
          type="number"
          className={fieldClass}
          value={Number.isFinite(value) ? value : ''}
          min={s.minimum}
          max={s.maximum}
          step={s.type === 'integer' ? 1 : 'any'}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        />
      </div>
    );
  }
  if (kind === 'boolean') {
    return (
      <label className="flex items-center gap-2 text-[13px] font-medium text-theme-text">
        <input type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        {s.title ?? humanize(name)}
      </label>
    );
  }
  if (kind === 'enumList') {
    const list = Array.isArray(value) ? value : [];
    return (
      <fieldset>
        <legend className="mb-1 text-[13px] font-medium text-theme-text">{s.title ?? humanize(name)}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {s.items.enum.map((opt) => (
            <label key={opt} className="flex items-center gap-1.5 text-[13px] text-theme-text">
              <input
                type="checkbox"
                checked={list.includes(opt)}
                disabled={disabled}
                onChange={(e) => {
                  const next = e.target.checked ? [...list, opt] : list.filter((x) => x !== opt);
                  onChange(next.length ? next : undefined);
                }}
              />
              {opt}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  return (
    <div>
      {label}
      <JsonField id={id} value={value} onChange={onChange} disabled={disabled} />
    </div>
  );
}

// The parent keys this by node id, so local JSON drafts reset when the selection changes.
export default function ConfigPanel({ node, entry, readOnly, variables, integrations, problems, onChange, onDelete }) {
  if (!node) {
    return <p className="p-4 text-[14px] text-theme-text-secondary">Select a node to configure it.</p>;
  }
  const config = isObject(node.data.config) ? node.data.config : {};
  const schema = entry?.configSchema;
  const properties = isObject(schema?.properties) ? schema.properties : null;
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  const setField = (name, value) => {
    const next = { ...config };
    if (value === undefined) delete next[name];
    else next[name] = value;
    onChange(next);
  };

  return (
    <div className="space-y-4 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-semibold text-theme-text">{entry?.label ?? 'Unknown node type'}</h2>
          <p className="truncate font-mono text-[11px] text-theme-text-secondary">{node.data.nodeType || '(no type)'} · {node.id}</p>
        </div>
        {!readOnly && (
          <button type="button" onClick={onDelete} className="rounded-md p-1.5 text-theme-text-secondary hover:bg-red-50 hover:text-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus" aria-label="Delete node">
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {problems.length > 0 && (
        <ul className="space-y-1 rounded-[10px] bg-red-50 p-3 text-[13px] text-red-700">
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}

      {!entry ? (
        <p className="text-[13px] text-theme-text-secondary">This node type is not available. Delete it or edit the raw config.</p>
      ) : null}
      {properties && entry ? (
        Object.keys(properties).length === 0 ? (
          <p className="text-[13px] text-theme-text-secondary">Nothing to configure.</p>
        ) : (
          Object.entries(properties).map(([name, propSchema]) => (
            <Field
              key={name}
              name={name}
              schema={propSchema}
              required={required.has(name)}
              value={config[name]}
              onChange={(v) => setField(name, v)}
              disabled={readOnly}
              variables={variables}
              integrations={integrations}
              nodeType={node.data.nodeType}
            />
          ))
        )
      ) : (
        <div>
          <label htmlFor="cfg-json" className="mb-1 block text-[13px] font-medium text-theme-text">Config (JSON)</label>
          <JsonField id="cfg-json" value={node.data.config} onChange={(v) => onChange(v)} disabled={readOnly} />
          {node.data.nodeType === 'condition' && (
            <p className="mt-1 text-[12px] text-theme-text-secondary">
              A rule: {'{ "field": "task.priority", "operator": "equals", "value": "HIGH" }'}, or {'{ "op": "and", "conditions": [ … ] }'}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
