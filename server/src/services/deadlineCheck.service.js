const prisma = require('../lib/prisma');
const { emitToUser } = require('../lib/socket');
const logger = require('../lib/logger');

const DAY_MS = 24 * 60 * 60 * 1000;
const REPEAT_AFTER_MS = 12 * 60 * 60 * 1000;

/**
 * Notifies assignees of tasks due in the next 24 hours (Notification row + Socket.io).
 * Idempotent: a task whose assignee got a DEADLINE notification for it in the last 12 hours is skipped,
 * so a restart or a re-run of the hourly job sends no duplicates. Runs as a BullMQ job (modules/events)
 * and throws on failure so the job retries. Returns the number of reminders sent.
 */
const checkApproachingDueDates = async () => {
  const now = new Date();

  const upcomingTasks = await prisma.task.findMany({
    where: {
      dueDate: { gte: now, lte: new Date(now.getTime() + DAY_MS) },
      status: { not: 'DONE' },
      assigneeId: { not: null },
    },
    include: { project: { select: { id: true, name: true } } },
  });
  if (upcomingTasks.length === 0) return 0;

  // One query for all recent reminders instead of one per task.
  const recent = await prisma.notification.findMany({
    where: {
      type: 'DEADLINE',
      userId: { in: [...new Set(upcomingTasks.map((t) => t.assigneeId))] },
      createdAt: { gte: new Date(now.getTime() - REPEAT_AFTER_MS) },
    },
    select: { userId: true, message: true },
  });
  // Same match as before batching: one reminder per assignee and task title per 12 hours.
  const sent = new Set();
  const due = upcomingTasks.filter((task) => {
    const key = `${task.assigneeId}\n${task.title}`;
    if (sent.has(key) || recent.some((n) => n.userId === task.assigneeId && n.message.includes(`"${task.title}"`))) return false;
    sent.add(key);
    return true;
  });
  if (due.length === 0) return 0;

  await prisma.notification.createMany({
    data: due.map((task) => ({
      userId: task.assigneeId,
      type: 'DEADLINE',
      title: 'Task Due Soon',
      message: `Task "${task.title}" in project "${task.project.name}" is due soon!`,
    })),
  });

  for (const task of due) {
    emitToUser(task.assigneeId, 'due_date_approaching', {
      task: { id: task.id, title: task.title, dueDate: task.dueDate, projectId: task.projectId },
    });
  }
  logger.info({ count: due.length }, 'Deadline reminders sent');
  return due.length;
};

module.exports = { checkApproachingDueDates };
