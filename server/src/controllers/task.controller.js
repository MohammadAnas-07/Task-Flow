const prisma = require('../lib/prisma');
const { logActivity } = require('../services/notification.service');
const { isProjectMember } = require('../lib/access');
const { recordEvent, publish, TX_OPTIONS } = require('../modules/events/index.ts');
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

    // The task and its event commit together; notifications, socket, Slack and Calendar run from the event.
    const { task, eventId } = await prisma.$transaction(async (tx) => {
      const task = await tx.task.create({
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
      const event = await recordEvent(tx, 'TASK_CREATED', task.id, {
        projectId,
        actorId: userId,
        task,
        assignedTo: assigneeId && assigneeId !== userId ? assigneeId : null,
      });
      return { task, eventId: event.id };
    }, TX_OPTIONS);
    publish(eventId);

    await logActivity({
      projectId,
      userId,
      action: 'TASK_CREATED',
      details: `Created task "${task.title}"`
    });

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

    const statusChanged = status !== undefined && status !== task.status;
    const { updatedTask, eventId } = await prisma.$transaction(async (tx) => {
      const updatedTask = await tx.task.update({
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
      const event = await recordEvent(tx, 'TASK_UPDATED', taskId, {
        projectId,
        actorId: userId,
        task: updatedTask,
        assignedTo:
          isAdmin && assigneeId !== undefined && assigneeId !== task.assigneeId && assigneeId && assigneeId !== userId
            ? assigneeId
            : null,
        statusChangedTo: statusChanged ? status : null,
      });
      return { updatedTask, eventId: event.id };
    }, TX_OPTIONS);
    publish(eventId);

    if (statusChanged) {
      const action = status === 'DONE' ? 'TASK_COMPLETED' : 'TASK_UPDATED';
      await logActivity({
        projectId,
        userId,
        action,
        details: `${action === 'TASK_COMPLETED' ? 'Completed' : 'Updated status of'} task "${updatedTask.title}"`
      });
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

    // The event keeps the calendar event id: the task row is gone when the handler runs.
    const eventId = await prisma.$transaction(async (tx) => {
      await tx.task.delete({ where: { id: taskId } });
      const event = await recordEvent(tx, 'TASK_DELETED', taskId, {
        projectId,
        actorId: userId,
        taskId,
        task: { id: task.id, title: task.title, googleCalendarEventId: task.googleCalendarEventId },
      });
      return event.id;
    }, TX_OPTIONS);
    publish(eventId);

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
