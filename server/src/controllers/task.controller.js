const prisma = require('../lib/prisma');
const { notifyUser, logActivity } = require('../services/notification.service');
const { emitToProject, emitToUser } = require('../lib/socket');
const { isProjectMember } = require('../lib/access');
const { sendSlackEventNotification } = require('../services/slack.service');
const { syncTaskToGoogleCalendar, removeGoogleCalendarTaskEvent } = require('../services/googleCalendar.service');
const logger = require('../lib/logger');

const getTasks = async (req, res) => {
  try {
    const { projectId } = req.params;
    const {
      status,
      assigneeId,
      priority,
      tag,
      dueDateStart,
      dueDateEnd,
      sortBy,
      sortOrder,
    } = req.query;

    const where = { projectId };

    if (status) where.status = status;
    if (assigneeId) where.assigneeId = assigneeId;
    if (priority) where.priority = priority;

    if (tag) {
      where.tags = { has: tag };
    }

    if (dueDateStart || dueDateEnd) {
      where.dueDate = {};
      if (dueDateStart) where.dueDate.gte = new Date(dueDateStart);
      if (dueDateEnd) where.dueDate.lte = new Date(dueDateEnd);
    }

    // Determine sorting order
    let orderBy = { updatedAt: 'desc' };
    const orderDirection = sortOrder === 'asc' ? 'asc' : 'desc';

    if (sortBy === 'dueDate') {
      orderBy = { dueDate: orderDirection };
    } else if (sortBy === 'priority') {
      orderBy = { priority: orderDirection };
    } else if (sortBy === 'createdAt') {
      orderBy = { createdAt: orderDirection };
    } else if (sortBy === 'order') {
      orderBy = { order: 'asc' };
    }

    const tasks = await prisma.task.findMany({
      where,
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
        comments: {
          include: {
            user: { select: { id: true, name: true, email: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy,
    });

    res.json({ tasks });
  } catch (err) {
    logger.error({ err }, 'Get tasks error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const createTask = async (req, res) => {
  try {
    const { projectId } = req.params;
    const userId = req.user.userId;
    const { title, description, priority, status, assigneeId, dueDate, tags, order } = req.body;

    // Verify assignee is a project member if provided
    if (assigneeId && !(await isProjectMember(assigneeId, projectId))) {
      return res.status(400).json({ error: 'Assignee must be a project member' });
    }

    const formattedTags = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',').map(t => t.trim()).filter(Boolean) : [];

    const task = await prisma.task.create({
      data: {
        title,
        description,
        priority: priority || 'MEDIUM',
        status: status || 'TODO',
        assigneeId: assigneeId || null,
        dueDate: dueDate ? new Date(dueDate) : null,
        tags: formattedTags,
        order: typeof order === 'number' ? order : 0,
        projectId,
        creatorId: userId,
      },
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
        comments: true,
      },
    });

    // Activity Log
    await logActivity({
      projectId,
      userId,
      action: 'TASK_CREATED',
      details: `Created task "${task.title}"`
    });

    // Notify assignee via DB and Socket
    if (assigneeId && assigneeId !== userId) {
      const notif = await notifyUser({
        userId: assigneeId,
        type: 'TASK_ASSIGNED',
        title: 'New Task Assigned',
        message: `You were assigned: ${task.title}`,
      });

      emitToUser(assigneeId, 'task_assigned', {
        notification: notif,
        task,
      });
    }

    // Broadcast real-time socket event to project room
    emitToProject(projectId, 'task_created', { task });

    // Integrations & Sync: Slack notification + Google Calendar sync
    sendSlackEventNotification({
      projectId,
      eventType: 'TASK_CREATED',
      title: 'New Task Created',
      message: `Created task "${task.title}"`,
      task,
    });

    if (task.dueDate) {
      syncTaskToGoogleCalendar(task, projectId, userId);
    }

    res.status(201).json({ task });
  } catch (err) {
    logger.error({ err }, 'Create task error');
    res.status(500).json({ error: 'Internal server error' });
  }
};

const updateTask = async (req, res) => {
  try {
    const { projectId, taskId } = req.params;
    const userId = req.user.userId;
    const { title, description, priority, status, assigneeId, dueDate, tags, order } = req.body;

    const task = await prisma.task.findFirst({
      where: { id: taskId, projectId },
    });

    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    // requireRole('ADMIN', 'MEMBER') already confirmed project access and resolved the caller's role
    const isAdmin = req.projectRole.isOwner || req.projectRole.role === 'ADMIN';
    const isAssignee = task.assigneeId === userId;

    if (!isAdmin && !isAssignee) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    if (isAdmin && assigneeId && assigneeId !== task.assigneeId && !(await isProjectMember(assigneeId, projectId))) {
      return res.status(400).json({ error: 'Assignee must be a project member' });
    }

    let updateData = {};
    if (isAdmin) {
      if (title !== undefined) updateData.title = title;
      if (description !== undefined) updateData.description = description;
      if (priority !== undefined) updateData.priority = priority;
      if (status !== undefined) updateData.status = status;
      if (assigneeId !== undefined) updateData.assigneeId = assigneeId || null;
      if (dueDate !== undefined) updateData.dueDate = dueDate ? new Date(dueDate) : null;
      if (tags !== undefined) updateData.tags = Array.isArray(tags) ? tags : typeof tags === 'string' ? tags.split(',').map(t => t.trim()).filter(Boolean) : [];
      if (order !== undefined) updateData.order = typeof order === 'number' ? order : task.order;
    } else {
      if (status !== undefined) updateData.status = status;
      if (order !== undefined) updateData.order = typeof order === 'number' ? order : task.order;
    }

    const updatedTask = await prisma.task.update({
      where: { id: taskId },
      data: updateData,
      include: {
        assignee: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
        comments: {
          include: { user: { select: { id: true, name: true, email: true } } },
        },
      },
    });

    if (isAdmin && assigneeId !== undefined && assigneeId !== task.assigneeId && assigneeId && assigneeId !== userId) {
      const notif = await notifyUser({
        userId: assigneeId,
        type: 'TASK_ASSIGNED',
        title: 'New Task Assigned',
        message: `You were assigned: ${updatedTask.title}`,
      });

      emitToUser(assigneeId, 'task_assigned', {
        notification: notif,
        task: updatedTask,
      });
    }

    if (status !== undefined && status !== task.status) {
      const action = status === 'DONE' ? 'TASK_COMPLETED' : 'TASK_UPDATED';
      await logActivity({
        projectId,
        userId,
        action,
        details: `${action === 'TASK_COMPLETED' ? 'Completed' : 'Updated status of'} task "${updatedTask.title}"`
      });

      if (updatedTask.assigneeId && updatedTask.assigneeId !== userId) {
        const notif = await notifyUser({
          userId: updatedTask.assigneeId,
          type: 'TASK_UPDATED',
          title: 'Task Updated',
          message: `Task "${updatedTask.title}" status changed to ${status}`,
        });

        emitToUser(updatedTask.assigneeId, 'task_updated', {
          notification: notif,
          task: updatedTask,
        });
      }
    }

    // Broadcast socket event to project room
    emitToProject(projectId, 'task_updated', { task: updatedTask });

    // Integrations & Sync: Slack notification + Google Calendar sync
    sendSlackEventNotification({
      projectId,
      eventType: 'TASK_UPDATED',
      title: 'Task Updated',
      message: `Updated task "${updatedTask.title}"`,
      task: updatedTask,
    });

    if (updatedTask.dueDate) {
      syncTaskToGoogleCalendar(updatedTask, projectId, userId);
    } else if (task.googleCalendarEventId) {
      removeGoogleCalendarTaskEvent(task, projectId, userId);
    }

    res.json({ task: updatedTask });
  } catch (err) {
    logger.error({ err }, 'Update task error');
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
};

const deleteTask = async (req, res) => {
  try {
    const { projectId, taskId } = req.params;
    const userId = req.user.userId;

    const task = await prisma.task.findFirst({
      where: { id: taskId, projectId },
    });

    if (!task) {
      return res.status(404).json({ error: 'Task not found' });
    }

    await prisma.task.delete({ where: { id: taskId } });

    // Remove Google Calendar event if synced
    if (task.googleCalendarEventId) {
      removeGoogleCalendarTaskEvent(task, projectId, userId);
    }

    // Broadcast socket deletion event
    emitToProject(projectId, 'task_deleted', { taskId });

    res.json({ message: 'Task deleted successfully' });
  } catch (err) {
    logger.error({ err }, 'Delete task error');
    if (err.code === 'P2025') {
      return res.status(404).json({ error: 'Task not found' });
    }
    res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getTasks, createTask, updateTask, deleteTask };
