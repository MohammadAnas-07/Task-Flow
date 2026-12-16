import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addTask, replaceTask, removeTask, moveTask, unreadCount, markRead, markAllRead, removeNotification } from './listCache.js';
import { queryKeys, taskQueryParams } from './queryKeys.js';

const a = { id: 'a', title: 'A', status: 'TODO' };
const b = { id: 'b', title: 'B', status: 'TODO' };

test('addTask prepends once', () => {
  assert.deepEqual(addTask([a], b), [b, a]);
  const list = [a, b];
  assert.equal(addTask(list, { ...b, title: 'dup' }), list);
  assert.deepEqual(addTask(undefined, a), [a]);
});

test('replaceTask swaps by id and keeps the array when absent', () => {
  assert.deepEqual(replaceTask([a, b], { ...b, title: 'B2' }), [a, { ...b, title: 'B2' }]);
  const list = [a];
  assert.equal(replaceTask(list, b), list);
});

test('removeTask drops by id and keeps the array when absent', () => {
  assert.deepEqual(removeTask([a, b], 'a'), [b]);
  const list = [a];
  assert.equal(removeTask(list, 'zz'), list);
});

test('moveTask sets status and order on one task only', () => {
  assert.deepEqual(moveTask([a, b], 'b', 'DONE', 2), [a, { ...b, status: 'DONE', order: 2 }]);
});

test('notification helpers', () => {
  const list = [{ id: 1, isRead: false }, { id: 2, isRead: true }, { id: 3, isRead: false }];
  assert.equal(unreadCount(list), 2);
  assert.equal(unreadCount(markRead(list, 1)), 1);
  assert.equal(unreadCount(markAllRead(list)), 0);
  assert.deepEqual(removeNotification(list, 2).map((n) => n.id), [1, 3]);
  assert.equal(unreadCount(undefined), 0);
});

test('query keys nest so a project prefix covers its tasks', () => {
  const tasks = queryKeys.tasks('p1', 'status=DONE');
  assert.deepEqual(tasks.slice(0, 2), queryKeys.project('p1'));
  assert.deepEqual(tasks.slice(0, 3), queryKeys.projectTasks('p1'));
  assert.deepEqual(queryKeys.project('p1').slice(0, 1), queryKeys.projects());
});

test('taskQueryParams skips empty filters and keeps order', () => {
  const filters = { assigneeId: '', priority: 'HIGH', tag: '', status: 'TODO', dueDateStart: '', dueDateEnd: '' };
  assert.equal(taskQueryParams(filters, { sortBy: 'updatedAt', sortOrder: 'desc' }), 'priority=HIGH&status=TODO&sortBy=updatedAt&sortOrder=desc');
  assert.equal(taskQueryParams({}, {}), '');
});
