import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ChevronRight, Plus, Workflow as WorkflowIcon } from 'lucide-react';
import toast from 'react-hot-toast';
import { createWorkflow, fetchProject, fetchProjects, fetchWorkflows } from '../api/queries';
import { queryKeys } from '../lib/queryKeys';
import { canEditWorkflows } from '../lib/workflowEditor';
import { useAuth } from '../hooks/useAuth';
import LoadingSpinner from '../components/LoadingSpinner';
import EmptyState from '../components/EmptyState';

// Minimal entry (Chunk 14): pick a project, list its workflows, create one and open it in the builder.
// Filters, status actions and run history arrive in Chunk 15.
const STATUS_STYLE = {
  DRAFT: 'bg-theme-tertiary text-theme-text-secondary',
  ACTIVE: 'bg-green-50 text-green-700',
  INACTIVE: 'bg-amber-50 text-amber-700',
  ARCHIVED: 'bg-theme-tertiary text-theme-text-secondary',
};

const errorText = (err, fallback) => err?.response?.data?.error || fallback;

export default function Workflows() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [name, setName] = useState('');

  const projectsQuery = useQuery({ queryKey: queryKeys.projects(), queryFn: fetchProjects });
  const projects = projectsQuery.data ?? [];
  const projectId = params.get('project') || projects[0]?.id || '';

  const projectQuery = useQuery({ queryKey: queryKeys.project(projectId), queryFn: () => fetchProject(projectId), enabled: !!projectId });
  const workflowsQuery = useQuery({ queryKey: queryKeys.workflows(projectId), queryFn: () => fetchWorkflows(projectId), enabled: !!projectId });
  const canEdit = canEditWorkflows(projectQuery.data, user?.id);

  const create = useMutation({
    mutationFn: () => createWorkflow(projectId, { name: name.trim() }),
    onSuccess: (workflow) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.workflows(projectId) });
      navigate(`/workflows/${projectId}/${workflow.id}`);
    },
    onError: (err) => toast.error(errorText(err, 'Could not create the workflow')),
  });

  if (projectsQuery.isPending) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <LoadingSpinner size="lg" />
      </div>
    );
  }
  if (projectsQuery.error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3" role="alert">
        <AlertCircle className="w-12 h-12 text-red-400" />
        <p className="text-red-500 font-semibold">{errorText(projectsQuery.error, 'Failed to load projects')}</p>
      </div>
    );
  }
  if (projects.length === 0) {
    return (
      <EmptyState
        icon={WorkflowIcon}
        title="No projects yet"
        description="Workflows belong to a project. Create a project first."
        actionLabel="Create Project"
        onAction={() => navigate('/projects/new')}
      />
    );
  }

  const workflows = workflowsQuery.data ?? [];

  return (
    <div className="max-w-[1068px] mx-auto pb-12">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-8 mt-4">
        <div>
          <h1 className="text-[40px] font-semibold text-theme-text leading-tight tracking-tight">Workflows</h1>
          <p className="text-[17px] text-theme-text-secondary mt-2">Automations that run when something happens in a project.</p>
        </div>
        <div>
          <label htmlFor="workflow-project" className="block text-[14px] font-medium text-theme-text mb-1">Project</label>
          <select
            id="workflow-project"
            value={projectId}
            onChange={(e) => setParams({ project: e.target.value })}
            className="input-field min-w-[220px]"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
      </div>

      {canEdit && (
        <form
          className="flex flex-wrap items-end gap-3 mb-6"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) create.mutate();
          }}
        >
          <div className="flex-1 min-w-[240px]">
            <label htmlFor="new-workflow-name" className="block text-[14px] font-medium text-theme-text mb-1">New workflow name</label>
            <input
              id="new-workflow-name"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Notify Slack on high-priority tasks"
              className="input-field w-full"
            />
          </div>
          <button type="submit" className="btn-primary" disabled={!name.trim() || create.isPending}>
            <Plus className="w-5 h-5" aria-hidden="true" />
            New workflow
          </button>
        </form>
      )}

      {workflowsQuery.isPending ? (
        <div className="flex justify-center py-16"><LoadingSpinner /></div>
      ) : workflowsQuery.error ? (
        <p role="alert" className="text-red-500">{errorText(workflowsQuery.error, 'Failed to load workflows')}</p>
      ) : workflows.length === 0 ? (
        <p className="text-theme-text-secondary border border-dashed border-theme-border rounded-[16px] p-10 text-center">
          No workflows in this project yet.{canEdit ? ' Name one above to start.' : ''}
        </p>
      ) : (
        <ul className="divide-y divide-theme-border border border-theme-border rounded-[16px] bg-white">
          {workflows.map((w) => (
            <li key={w.id}>
              <Link
                to={`/workflows/${projectId}/${w.id}`}
                className="flex items-center gap-4 px-5 py-4 hover:bg-theme-secondary focus-visible:outline focus-visible:outline-2 focus-visible:outline-theme-border-focus rounded-[16px]"
              >
                <WorkflowIcon className="w-5 h-5 text-theme-text-secondary flex-shrink-0" aria-hidden="true" />
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-theme-text truncate">{w.name}</p>
                  {w.description && <p className="text-[14px] text-theme-text-secondary truncate">{w.description}</p>}
                </div>
                <span className={`text-[12px] font-medium px-2 py-1 rounded-md ${STATUS_STYLE[w.status] ?? STATUS_STYLE.DRAFT}`}>{w.status}</span>
                <span className="text-[12px] text-theme-text-secondary w-12 text-right">{w.latestVersion ? `v${w.latestVersion}` : '-'}</span>
                <ChevronRight className="w-5 h-5 text-theme-text-secondary" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
