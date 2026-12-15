const prisma = require('../lib/prisma');
const { logActivity } = require('../services/notification.service');
const { recordEvent, publish, TX_OPTIONS } = require('../modules/events/index.ts');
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

    // Notify assignee / creator if someone else commented
    const recipients = new Set();
    if (task.assigneeId && task.assigneeId !== userId) recipients.add(task.assigneeId);
    if (task.creatorId && task.creatorId !== userId) recipients.add(task.creatorId);

    // The comment and its event commit together; notifications and socket emits run from the event.
    const { comment, eventId } = await prisma.$transaction(async (tx) => {
      const comment = await tx.comment.create({
        data: {
          content: content.trim(),
          taskId,
          userId,
        },
        include: {
          user: { select: { id: true, name: true, email: true, avatarUrl: true } },
        },
      });
      const event = await recordEvent(tx, 'COMMENT_CREATED', comment.id, {
        projectId,
        taskId,
        taskTitle: task.title,
        comment,
        recipients: [...recipients],
      });
      return { comment, eventId: event.id };
    }, TX_OPTIONS);
    publish(eventId);

    // Log Activity
    await logActivity({
      projectId,
      userId,
      action: 'COMMENT_ADDED',
      details: `Added a comment on task "${task.title}"`,
    });

    res.status(201).json({ comment });
  } catch (err) {
    logger.error({ err }, 'Create comment error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getComments, createComment };
