import api from './axios';

// Query functions for TanStack Query; keys live in lib/queryKeys.js.
export const fetchProjects = async () => (await api.get('/api/projects')).data.projects;
export const fetchProject = async (projectId) => (await api.get(`/api/projects/${projectId}`)).data.project;
export const fetchTasks = async (projectId, params) => (await api.get(`/api/projects/${projectId}/tasks?${params}`)).data.tasks;
export const fetchNotifications = async () => (await api.get('/api/notifications')).data.notifications || [];

// Workflow builder (Chunk 14). A project has at most 20 workflows, so one page of 50 lists them all.
const projectApi = (projectId) => `/api/projects/${encodeURIComponent(projectId)}`;
export const fetchWorkflows = async (projectId) => (await api.get(`${projectApi(projectId)}/workflows?limit=50`)).data.items;
export const fetchWorkflow = async (projectId, workflowId) =>
  (await api.get(`${projectApi(projectId)}/workflows/${encodeURIComponent(workflowId)}`)).data;
export const fetchWorkflowCatalog = async (projectId) => (await api.get(`${projectApi(projectId)}/workflow-catalog`)).data;
export const fetchWorkflowIntegrations = async (projectId) => (await api.get(`${projectApi(projectId)}/workflow-integrations`)).data.items;
export const createWorkflow = async (projectId, body) => (await api.post(`${projectApi(projectId)}/workflows`, body)).data.workflow;
export const saveWorkflowDraft = async (projectId, workflowId, definition) =>
  (await api.put(`${projectApi(projectId)}/workflows/${encodeURIComponent(workflowId)}`, { definition })).data;
