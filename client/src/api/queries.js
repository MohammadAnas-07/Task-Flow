import api from './axios';

// Query functions for TanStack Query; keys live in lib/queryKeys.js.
export const fetchProjects = async () => (await api.get('/api/projects')).data.projects;
export const fetchProject = async (projectId) => (await api.get(`/api/projects/${projectId}`)).data.project;
export const fetchTasks = async (projectId, params) => (await api.get(`/api/projects/${projectId}/tasks?${params}`)).data.tasks;
export const fetchNotifications = async () => (await api.get('/api/notifications')).data.notifications || [];
