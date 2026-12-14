const prisma = require('../lib/prisma');
const { notifyUser } = require('./notification.service');
const { emitToUser } = require('../lib/socket');
const logger = require('../lib/logger');

/**
 * Checks for tasks with due dates approaching in the next 24 hours
 * and notifies their assignees via Socket.io and Notification DB.
 */
const checkApproachingDueDates = async () => {
  try {
    const now = new Date();
    const next24Hours = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    const upcomingTasks = await prisma.task.findMany({
      where: {
        dueDate: {
          gte: now,
          lte: next24Hours,
        },
        status: {
          not: 'DONE',
        },
        assigneeId: {
          not: null,
        },
      },
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, name: true } },
      },
    });

    for (const task of upcomingTasks) {
      if (!task.assigneeId) continue;

      // Check if notification already sent in the last 12 hours
      const existingNotif = await prisma.notification.findFirst({
        where: {
          userId: task.assigneeId,
          type: 'DEADLINE',
          message: { contains: `"${task.title}"` },
          createdAt: { gte: new Date(now.getTime() - 12 * 60 * 60 * 1000) },
        },
      });

      if (!existingNotif) {
        const notif = await notifyUser({
          userId: task.assigneeId,
          type: 'DEADLINE',
          title: 'Task Due Soon',
          message: `Task "${task.title}" in project "${task.project.name}" is due soon!`,
        });

        // Emit real-time socket event
        emitToUser(task.assigneeId, 'due_date_approaching', {
          notification: notif,
          task: {
            id: task.id,
            title: task.title,
            dueDate: task.dueDate,
            projectId: task.projectId,
          },
        });
      }
    }
  } catch (err) {
    logger.error({ err }, 'Check approaching due dates error');
  }
};

module.exports = { checkApproachingDueDates };
