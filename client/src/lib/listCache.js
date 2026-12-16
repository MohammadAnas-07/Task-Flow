// Pure list updates for cached query data (socket events, optimistic edits).
// Each returns the same array when nothing changes, so React skips the re-render.

// Created task: prepend once (the socket event and the HTTP response can both deliver it).
export const addTask = (tasks = [], task) => (tasks.some((t) => t.id === task.id) ? tasks : [task, ...tasks]);

export const replaceTask = (tasks = [], task) =>
  tasks.some((t) => t.id === task.id) ? tasks.map((t) => (t.id === task.id ? task : t)) : tasks;

export const removeTask = (tasks = [], taskId) =>
  tasks.some((t) => t.id === taskId) ? tasks.filter((t) => t.id !== taskId) : tasks;

export const moveTask = (tasks = [], taskId, status, order) =>
  tasks.map((t) => (t.id === taskId ? { ...t, status, order } : t));

export const unreadCount = (notifications = []) => notifications.filter((n) => !n.isRead).length;

export const markRead = (notifications = [], id) =>
  notifications.map((n) => (n.id === id ? { ...n, isRead: true } : n));

export const markAllRead = (notifications = []) => notifications.map((n) => ({ ...n, isRead: true }));

export const removeNotification = (notifications = [], id) => notifications.filter((n) => n.id !== id);
