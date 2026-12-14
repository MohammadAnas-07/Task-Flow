const prisma = require('../lib/prisma');
const { notifyUser, logActivity } = require('../services/notification.service');
const { emitToProject, emitToTask, emitToUser } = require('../lib/socket');
const logger = require('../lib/logger');

const getComments = async (req, res) => {
  try {
    const { projectId, taskId } = req.params;

    // Task must belong to the project whose membership requireRole checked
    const comments = await prisma.comment.findMany({
      where: { taskId, task: { projectId } },
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    res.json({ comments });
  } catch (err) {
    logger.error({ err }, 'Get comments error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const createComment = async (req, res) => {
  try {
    const { projectId, taskId } = req.params;
    const userId = req.user.userId;
    const { content } = req.body;

    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Comment content is required' });
    }

    const task = await prisma.task.findFirst({
      where: { id: taskId, projectId },
      include: { assignee: true, creator: true },
    });

    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    const comment = await prisma.comment.create({
      data: {
        content: content.trim(),
        taskId,
        userId,
      },
      include: {
        user: { select: { id: true, name: true, email: true, avatarUrl: true } },
      },
    });

    // Log Activity
    await logActivity({
      projectId,
      userId,
      action: 'COMMENT_ADDED',
      details: `Added a comment on task "${task.title}"`,
    });

    // Notify assignee / creator if someone else commented
    const recipients = new Set();
    if (task.assigneeId && task.assigneeId !== userId) recipients.add(task.assigneeId);
    if (task.creatorId && task.creatorId !== userId) recipients.add(task.creatorId);

    for (const recipientId of recipients) {
      const notif = await notifyUser({
        userId: recipientId,
        type: 'COMMENT_ADDED',
        title: 'New Comment Added',
        message: `${comment.user.name} commented on task "${task.title}"`,
      });

      emitToUser(recipientId, 'comment_added', {
        notification: notif,
        comment,
        taskId,
        projectId,
      });
    }

    // Broadcast socket event to project and task rooms
    const eventPayload = { comment, taskId, projectId };
    emitToProject(projectId, 'comment_added', eventPayload);
    emitToTask(taskId, 'comment_added', eventPayload);

    res.status(201).json({ comment });
  } catch (err) {
    logger.error({ err }, 'Create comment error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getComments, createComment };
