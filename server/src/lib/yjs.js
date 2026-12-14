const Y = require('yjs');
const prisma = require('./prisma');
const { isProjectMember } = require('./access');
const logger = require('./logger');

// Store active Yjs documents in memory per taskId
// Map<taskId, { doc: Y.Doc, text: Y.Text, timer: NodeJS.Timeout | null, activeUsers: Map<socketId, presence> }>
const docs = new Map();

/**
 * Get or create a Yjs document for a task
 */
const getOrCreateDoc = async (taskId) => {
  if (docs.has(taskId)) {
    return docs.get(taskId);
  }

  const doc = new Y.Doc();
  const text = doc.getText('description');

  // Load existing description from database if available
  try {
    const task = await prisma.task.findUnique({
      where: { id: taskId },
      select: { description: true },
    });

    if (task && task.description) {
      text.insert(0, task.description);
    }
  } catch (err) {
    logger.error({ err }, `Failed to load initial task description for ${taskId}`);
  }

  const docState = {
    doc,
    text,
    timer: null,
    activeUsers: new Map(),
  };

  // Schedule debounced DB flush whenever doc updates
  doc.on('update', () => {
    scheduleDebouncedSave(taskId);
  });

  docs.set(taskId, docState);
  return docState;
};

/**
 * Flush final document state to database on debounce (1.5 seconds)
 */
const scheduleDebouncedSave = (taskId) => {
  const docState = docs.get(taskId);
  if (!docState) return;

  if (docState.timer) {
    clearTimeout(docState.timer);
  }

  docState.timer = setTimeout(async () => {
    try {
      const description = docState.text.toString();
      await prisma.task.update({
        where: { id: taskId },
        data: { description },
      });
      logger.info(`[Yjs] Debounced save executed for task ${taskId}`);
    } catch (err) {
      logger.error({ err }, `[Yjs] Failed to save description for task ${taskId}`);
    }
  }, 1500);
};

/**
 * Flush immediately (e.g., when all users leave a task session)
 */
const flushImmediate = async (taskId) => {
  const docState = docs.get(taskId);
  if (!docState) return;

  if (docState.timer) {
    clearTimeout(docState.timer);
    docState.timer = null;
  }

  try {
    const description = docState.text.toString();
    await prisma.task.update({
      where: { id: taskId },
      data: { description },
    });
    logger.info(`[Yjs] Immediate flush executed for task ${taskId}`);
  } catch (err) {
    logger.error({ err }, `[Yjs] Failed immediate flush for task ${taskId}`);
  }
};

/**
 * Shutdown: save every open doc once and empty the map, so later disconnect handlers find nothing to flush.
 */
const flushAll = async () => {
  const taskIds = Array.from(docs.keys());
  await Promise.all(taskIds.map((taskId) => flushImmediate(taskId)));
  taskIds.forEach((taskId) => docs.delete(taskId));
  return taskIds.length;
};

/**
 * Register Socket.io listeners for Yjs CRDT collab editing & presence
 */
const registerYjsSocketHandlers = (io, socket) => {
  // Join collaborative editing session for a task
  socket.on('task:collab_join', async ({ taskId } = {}) => {
    if (!taskId) return;

    try {
      const task = await prisma.task.findUnique({ where: { id: taskId }, select: { projectId: true } });
      if (!task || !(await isProjectMember(socket.user?.userId, task.projectId))) {
        socket.emit('error', { event: 'task:collab_join', message: 'You are not authorized to edit this task' });
        return;
      }
    } catch (err) {
      logger.error({ err }, 'Collab join lookup failed');
      socket.emit('error', { event: 'task:collab_join', message: 'Could not join the editing session' });
      return;
    }
    socket.join(`task:${taskId}`);

    const docState = await getOrCreateDoc(taskId);

    // Send initial state update to joining client
    const update = Y.encodeStateAsUpdate(docState.doc);
    socket.emit('task:collab_init', {
      taskId,
      update: Array.from(update),
      text: docState.text.toString(),
    });

    // Notify presence
    const userPresence = {
      socketId: socket.id,
      userId: socket.user?.userId,
      name: socket.user?.name || socket.user?.email || 'Anonymous',
      isEditing: false,
    };
    docState.activeUsers.set(socket.id, userPresence);

    // Broadcast updated active presence list for task
    io.to(`task:${taskId}`).emit('task:presence_update', {
      taskId,
      users: Array.from(docState.activeUsers.values()),
    });
  });

  // Handle incoming CRDT update from client
  socket.on('task:collab_update', async ({ taskId, update } = {}) => {
    if (!taskId || !update) return;
    // Only sockets admitted by collab_join (membership checked there) may write
    if (!socket.rooms.has(`task:${taskId}`)) return;

    const docState = docs.get(taskId) || (await getOrCreateDoc(taskId));
    try {
      const updateUint8 = new Uint8Array(update);
      Y.applyUpdate(docState.doc, updateUint8);

      // Broadcast update to all other clients in task room
      socket.to(`task:${taskId}`).emit('task:collab_update', {
        taskId,
        update: Array.from(updateUint8),
      });
    } catch (err) {
      logger.error({ err }, `[Yjs] Error applying update for task ${taskId}`);
    }
  });

  // Handle presence / cursor update
  socket.on('task:presence', ({ taskId, isEditing, cursorPosition }) => {
    if (!taskId) return;

    const docState = docs.get(taskId);
    if (docState && docState.activeUsers.has(socket.id)) {
      const presence = docState.activeUsers.get(socket.id);
      presence.isEditing = isEditing;
      presence.cursorPosition = cursorPosition;

      io.to(`task:${taskId}`).emit('task:presence_update', {
        taskId,
        users: Array.from(docState.activeUsers.values()),
      });
    }
  });

  // Leave collaborative editing session
  socket.on('task:collab_leave', async ({ taskId }) => {
    if (!taskId) return;
    socket.leave(`task:${taskId}`);

    const docState = docs.get(taskId);
    if (docState) {
      docState.activeUsers.delete(socket.id);

      io.to(`task:${taskId}`).emit('task:presence_update', {
        taskId,
        users: Array.from(docState.activeUsers.values()),
      });

      // If no editors remain, flush and clean up
      if (docState.activeUsers.size === 0) {
        await flushImmediate(taskId);
        docs.delete(taskId);
      }
    }
  });

  // Cleanup on socket disconnect
  socket.on('disconnect', async () => {
    for (const [taskId, docState] of docs.entries()) {
      if (docState.activeUsers.has(socket.id)) {
        docState.activeUsers.delete(socket.id);

        io.to(`task:${taskId}`).emit('task:presence_update', {
          taskId,
          users: Array.from(docState.activeUsers.values()),
        });

        if (docState.activeUsers.size === 0) {
          await flushImmediate(taskId);
          docs.delete(taskId);
        }
      }
    }
  });
};

module.exports = {
  getOrCreateDoc,
  registerYjsSocketHandlers,
  flushImmediate,
  flushAll,
};
