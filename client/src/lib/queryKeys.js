// Query-key convention: [resource, ...ids, sub-resource, params]. A prefix invalidates
// everything under it, e.g. ['projects', id] covers the project and its task lists.
export const queryKeys = {
  projects: () => ['projects'],
  project: (projectId) => ['projects', projectId],
  projectTasks: (projectId) => ['projects', projectId, 'tasks'],
  tasks: (projectId, params) => ['projects', projectId, 'tasks', params],
  notifications: () => ['notifications'],
  workflows: (projectId) => ['projects', projectId, 'workflows'],
  workflow: (projectId, workflowId) => ['projects', projectId, 'workflows', workflowId],
  workflowCatalog: (projectId) => ['projects', projectId, 'workflow-catalog'],
  workflowIntegrations: (projectId) => ['projects', projectId, 'workflow-integrations'],
};

// Query string for GET /api/projects/:id/tasks; empty filters are left out.
export const taskQueryParams = (filters, sort) => {
  const params = new URLSearchParams();
  for (const key of ['assigneeId', 'priority', 'tag', 'status', 'dueDateStart', 'dueDateEnd']) {
    if (filters[key]) params.append(key, filters[key]);
  }
  if (sort.sortBy) params.append('sortBy', sort.sortBy);
  if (sort.sortOrder) params.append('sortOrder', sort.sortOrder);
  return params.toString();
};
