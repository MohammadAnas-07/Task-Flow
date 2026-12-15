// Side effects of outbox events. Each handler may run more than once for the same event (retry, duplicate
// delivery), so every effect is guarded by a key stored on the event row: a key already in `handled` is skipped.
// Errors propagate so BullMQ retries the event; the keys keep a retry from repeating effects that succeeded.
import type { EventOutbox, Prisma } from '@prisma/client';
import prisma from '../../lib/prisma.js';
import socket from '../../lib/socket.js';
import slack from '../../services/slack.service.js';
import calendar from '../../services/googleCalendar.service.js';
import email from '../../services/email.service.js';

export type OutboxEvent = Pick<EventOutbox, 'id' | 'type' | 'aggregateId' | 'payload' | 'handled'>;

// Payloads written by the controllers. `task`/`comment` are the same objects the API returns.
type Task = { id: string; title: string; assigneeId: string | null; [k: string]: unknown };
export type TaskEventPayload = {
  projectId: string;
  actorId: string;
  task: Task;
  assignedTo?: string | null; // set when someone else was (re)assigned the task
  statusChangedTo?: string | null; // set when the status changed
};
export type TaskDeletedPayload = { projectId: string; actorId: string; taskId: string; task: Task };
export type CommentCreatedPayload = {
  projectId: string;
  taskId: string;
  taskTitle: string;
  comment: { user: { name: string }; [k: string]: unknown };
  recipients: string[];
};
export type MemberAddedPayload = { projectId: string; userId: string; projectName: string; emailHtml: string };

type NewNotification = { userId: string; type: string; title: string; message: string };

// Runs fn once per (event, key) and records the key afterwards.
// shortcut: a crash between fn and the record repeats fn once (at-least-once); fine for Slack/Calendar/emits.
export const once = async (event: OutboxEvent, key: string, fn: () => Promise<unknown> | unknown): Promise<void> => {
  if (event.handled.includes(key)) return;
  await fn();
  await prisma.eventOutbox.update({ where: { id: event.id }, data: { handled: { push: key } } });
  event.handled.push(key);
};

// Notification rows and their key commit in one transaction, so a redelivery never creates them twice.
// Returns false when they already exist; callers then skip the socket emits that go with them.
const notifyOnce = async (event: OutboxEvent, key: string, rows: NewNotification[]): Promise<boolean> => {
  if (event.handled.includes(key)) return false;
  await prisma.$transaction([
    prisma.notification.createMany({ data: rows as Prisma.NotificationCreateManyInput[] }),
    prisma.eventOutbox.update({ where: { id: event.id }, data: { handled: { push: key } } }),
  ]);
  event.handled.push(key);
  return true;
};

// One key per Slack integration, so a failure on the second channel does not repost to the first on retry.
type SlackMessage = { title: string; message: string; task: Task; details: string | null };
const postToSlack = async (event: OutboxEvent, projectId: string, eventType: string, message: SlackMessage) => {
  for (const integration of await slack.getSlackIntegrations(projectId, eventType)) {
    await once(event, `slack:${integration.id}`, () => slack.postSlackEvent(integration, message));
  }
};

// Syncs the task as it is now, not as it was when the event was written, so out-of-order retries converge.
const syncCalendar = (event: OutboxEvent, projectId: string, actorId: string, taskId: string) =>
  once(event, 'calendar', async () => {
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    if (!task) return;
    if (task.dueDate) await calendar.syncTaskToGoogleCalendar(task, projectId, actorId);
    else if (task.googleCalendarEventId) await calendar.removeGoogleCalendarTaskEvent(task, projectId, actorId);
  });

const taskChanged = (created: boolean) => async (event: OutboxEvent) => {
  const { projectId, actorId, task, assignedTo, statusChangedTo } = event.payload as unknown as TaskEventPayload;

  if (assignedTo) {
    const notified = await notifyOnce(event, 'notify:assigned', [
      { userId: assignedTo, type: 'TASK_ASSIGNED', title: 'New Task Assigned', message: `You were assigned: ${task.title}` },
    ]);
    if (notified) socket.emitToUser(assignedTo, 'task_assigned', { task });
  }

  if (statusChangedTo && task.assigneeId && task.assigneeId !== actorId) {
    const notified = await notifyOnce(event, 'notify:status', [
      {
        userId: task.assigneeId,
        type: 'TASK_UPDATED',
        title: 'Task Updated',
        message: `Task "${task.title}" status changed to ${statusChangedTo}`,
      },
    ]);
    if (notified) socket.emitToUser(task.assigneeId, 'task_updated', { task });
  }

  await once(event, 'socket', () => socket.emitToProject(projectId, created ? 'task_created' : 'task_updated', { task }));

  await postToSlack(event, projectId, created ? 'TASK_CREATED' : 'TASK_UPDATED', {
    title: created ? 'New Task Created' : 'Task Updated',
    message: `${created ? 'Created' : 'Updated'} task "${task.title}"`,
    details: null,
    task,
  });

  // On create, only a task with a due date syncs (as before).
  if (!created || task.dueDate) await syncCalendar(event, projectId, actorId, task.id);
};

export const handlers: Record<string, (event: OutboxEvent) => Promise<void>> = {
  TASK_CREATED: taskChanged(true),
  TASK_UPDATED: taskChanged(false),

  TASK_DELETED: async (event) => {
    const { projectId, actorId, taskId, task } = event.payload as unknown as TaskDeletedPayload;
    if (task.googleCalendarEventId) {
      await once(event, 'calendar', () => calendar.removeGoogleCalendarTaskEvent(task, projectId, actorId));
    }
    await once(event, 'socket', () => socket.emitToProject(projectId, 'task_deleted', { taskId }));
  },

  COMMENT_CREATED: async (event) => {
    const { projectId, taskId, taskTitle, comment, recipients } = event.payload as unknown as CommentCreatedPayload;
    if (recipients.length > 0) {
      const rows = recipients.map((userId) => ({
        userId,
        type: 'COMMENT_ADDED',
        title: 'New Comment Added',
        message: `${comment.user.name} commented on task "${taskTitle}"`,
      }));
      if (await notifyOnce(event, 'notify', rows)) {
        for (const userId of recipients) socket.emitToUser(userId, 'comment_added', { comment, taskId, projectId });
      }
    }
    await once(event, 'socket', () => {
      const payload = { comment, taskId, projectId };
      socket.emitToProject(projectId, 'comment_added', payload);
      socket.emitToTask(taskId, 'comment_added', payload);
    });
  },

  MEMBER_ADDED: async (event) => {
    const { userId, projectName, emailHtml } = event.payload as unknown as MemberAddedPayload;
    const title = 'Project Invitation';
    await notifyOnce(event, 'notify', [
      { userId, type: 'PROJECT_INVITATION', title, message: `You were added to the project: ${projectName}` },
    ]);
    await once(event, 'email', async () => {
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (user) await email.sendEmail({ to: user.email, subject: title, html: emailHtml });
    });
  },
};
