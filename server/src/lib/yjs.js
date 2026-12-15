const Y = require('yjs');
const prisma = require('./prisma');
const { isProjectMember } = require('./access');
const logger = require('./logger');
const { isCrossInstance } = require('../modules/realtime/index.ts');

// Collaborative task descriptions across API instances.
// - Task.descriptionState holds the full Yjs state; Task.descriptionVersion guards every write (compare-and-set).
// - A save first merges the stored state into the local doc, then writes the union, so a stale instance
//   can never drop updates another instance saved.
// - Clients get updates through the Socket.io adapter (all instances); server docs get them via serverSideEmit.
//   Binary crosses instances as base64: the Redis adapter JSON-encodes server-side emits.
// - On first load an instance also asks the other instances for their live state (edits not saved yet).

const ORIGIN = { CLIENT: 'client', REMOTE: 'remote', DB: 'db' };
const SAVE_DEBOUNCE_MS = 1500;
const SAVE_ATTEMPTS = 5;

// Map<taskId, { doc: Y.Doc, text: Y.Text, timer: NodeJS.Timeout | null, editors: Set<socketId> }>
// Per instance: which local sockets use this instance's copy of the doc.
const docs = new Map();
// Map<taskId, Promise<docState>>: one load per task at a time.
const loading = new Map();

let io = null;
const room = (taskId) => `task:${taskId}`;
const toArray = (u) => Array.from(u);
const toWire = (u) => Buffer.from(u).toString('base64');
const fromWire = (s) => new Uint8Array(Buffer.from(s, 'base64'));

const readStored = (taskId) =>
  prisma.task.findUnique({
    where: { id: taskId },
    select: { description: true, descriptionState: true, descriptionVersion: true },
  });

// Live state from the other instances (edits they have not saved yet). Best effort.
const fetchPeerStates = async (taskId) => {
  if (!io || !isCrossInstance()) return [];
  try {
    // Times out after the adapter's requestsTimeout.
    const replies = await io.serverSideEmitWithAck('yjs:sync', taskId);
    return replies.filter(Boolean);
  } catch (err) {
    logger.warn({ err, taskId }, '[Yjs] Peer state sync failed, using the saved state');
    return [];
  }
};

const loadDoc = async (taskId, seedAttempt = 0) => {
  const doc = new Y.Doc();
  const text = doc.getText('description');
  const docState = { doc, text, timer: null, editors: new Set() };

  const task = await readStored(taskId);
  let version = task?.descriptionVersion;
  if (task?.descriptionState) {
    Y.applyUpdate(doc, task.descriptionState, ORIGIN.DB);
  } else if (task?.description) {
    // First collab session for this task: seed from the plain description and claim the seed, so every
    // instance builds on the same Yjs history (two seeds would duplicate the text).
    text.insert(0, task.description);
    const { count } = await prisma.task.updateMany({
      where: { id: taskId, descriptionVersion: task.descriptionVersion },
      data: { descriptionState: Buffer.from(Y.encodeStateAsUpdate(doc)), descriptionVersion: { increment: 1 } },
    });
    if (count === 0 && seedAttempt < SAVE_ATTEMPTS) return loadDoc(taskId, seedAttempt + 1);
    version += 1;
  }

  // Checked before merging peer edits: those are newer than `description` and must not be reverted.
  const description = task?.description || '';
  const changedOutsideEditor = Boolean(task) && text.toString() !== description;

  for (const state of await fetchPeerStates(taskId)) Y.applyUpdate(doc, fromWire(state), ORIGIN.DB);

  // The description was changed outside the editor (REST update) since the last collab save: adopt it.
  // Claimed like the seed: if two instances adopt at once, the loser reloads (two adopts would duplicate the text).
  if (changedOutsideEditor) {
    doc.transact(() => {
      text.delete(0, text.length);
      text.insert(0, description);
    });
    const { count } = await prisma.task.updateMany({
      where: { id: taskId, descriptionVersion: version },
      data: { description, descriptionState: Buffer.from(Y.encodeStateAsUpdate(doc)), descriptionVersion: { increment: 1 } },
    });
    if (count === 0 && seedAttempt < SAVE_ATTEMPTS) return loadDoc(taskId, seedAttempt + 1);
  }

  doc.on('update', (update, origin) => {
    if (origin === ORIGIN.DB) {
      // Merged from the DB on save: local clients may not have it yet.
      if (io) io.local.to(room(taskId)).emit('task:collab_update', { taskId, update: toArray(update) });
      return;
    }
    scheduleDebouncedSave(taskId);
  });

  docs.set(taskId, docState);

  // Instances that already hold this doc (and their clients) get the adopted text.
  if (changedOutsideEditor && io) {
    const state = Y.encodeStateAsUpdate(doc);
    io.local.to(room(taskId)).emit('task:collab_update', { taskId, update: toArray(state) });
    if (isCrossInstance()) io.serverSideEmit('yjs:update', taskId, toWire(state));
  }
  return docState;
};

/**
 * Get or load the Yjs document for a task.
 */
const getOrCreateDoc = (taskId) => {
  if (docs.has(taskId)) return Promise.resolve(docs.get(taskId));
  if (!loading.has(taskId)) {
    loading.set(taskId, loadDoc(taskId).finally(() => loading.delete(taskId)));
  }
  return loading.get(taskId);
};

// Merge the stored state, then write the union if nobody saved in between (else retry).
const persist = async (taskId) => {
  const docState = docs.get(taskId);
  if (!docState) return;
  for (let attempt = 0; attempt < SAVE_ATTEMPTS; attempt += 1) {
    const stored = await readStored(taskId);
    if (!stored) return; // task deleted
    if (stored.descriptionState) Y.applyUpdate(docState.doc, stored.descriptionState, ORIGIN.DB);
    const { count } = await prisma.task.updateMany({
      where: { id: taskId, descriptionVersion: stored.descriptionVersion },
      data: {
        description: docState.text.toString(),
        descriptionState: Buffer.from(Y.encodeStateAsUpdate(docState.doc)),
        descriptionVersion: { increment: 1 },
      },
    });
    if (count === 1) return;
  }
  throw new Error(`Description save kept conflicting for task ${taskId}`);
};

/**
 * Save on debounce (1.5 seconds after the last update).
 */
const scheduleDebouncedSave = (taskId) => {
  const docState = docs.get(taskId);
  if (!docState) return;

  if (docState.timer) clearTimeout(docState.timer);

  docState.timer = setTimeout(async () => {
    docState.timer = null;
    try {
      await persist(taskId);
    } catch (err) {
      logger.error({ err }, `[Yjs] Failed to save description for task ${taskId}`);
    }
  }, SAVE_DEBOUNCE_MS);
};

/**
 * Save now (e.g., when the last local editor leaves).
 */
const flushImmediate = async (taskId) => {
  const docState = docs.get(taskId);
  if (!docState) return;

  if (docState.timer) {
    clearTimeout(docState.timer);
    docState.timer = null;
  }

  try {
    await persist(taskId);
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

// Presence lives on socket.data, so the list covers editors on every instance (fetchSockets goes through the adapter).
const broadcastPresence = async (taskId) => {
  if (!io) return;
  try {
    const sockets = await io.in(room(taskId)).fetchSockets();
    const users = sockets.map((s) => s.data.presence?.[taskId]).filter(Boolean);
    io.to(room(taskId)).emit('task:presence_update', { taskId, users });
  } catch (err) {
    logger.warn({ err, taskId }, '[Yjs] Presence broadcast failed');
  }
};

// Drops a local editor; unloads the doc when this instance has no editors left for it.
const leaveDoc = async (socket, taskId) => {
  if (socket.data.presence) delete socket.data.presence[taskId];
  const docState = docs.get(taskId);
  if (!docState || !docState.editors.delete(socket.id)) return;
  await broadcastPresence(taskId);
  if (docState.editors.size === 0) {
    await flushImmediate(taskId);
    docs.delete(taskId);
  }
};

/**
 * Once per server: Yjs messages from other instances.
 */
const registerYjsServerHandlers = (server) => {
  io = server;
  io.on('yjs:update', (taskId, update) => {
    if (typeof taskId !== 'string' || typeof update !== 'string') return;
    const apply = (docState) => {
      try {
        Y.applyUpdate(docState.doc, fromWire(update), ORIGIN.REMOTE);
      } catch (err) {
        logger.error({ err }, `[Yjs] Error applying remote update for task ${taskId}`);
      }
    };
    if (docs.has(taskId)) apply(docs.get(taskId));
    else if (loading.has(taskId)) loading.get(taskId).then(apply, () => {});
  });
  io.on('yjs:sync', (taskId, ack) => {
    const docState = docs.get(taskId);
    if (typeof ack === 'function') ack(docState ? toWire(Y.encodeStateAsUpdate(docState.doc)) : null);
  });
};

/**
 * Register Socket.io listeners for Yjs CRDT collab editing & presence.
 * Payloads are validated by guardSocket (modules/realtime) before these handlers run.
 */
const registerYjsSocketHandlers = (server, socket) => {
  if (io !== server) registerYjsServerHandlers(server);

  // Join collaborative editing session for a task
  socket.on('task:collab_join', async ({ taskId }) => {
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

    let docState;
    try {
      docState = await getOrCreateDoc(taskId);
    } catch (err) {
      logger.error({ err }, `[Yjs] Failed to load task ${taskId}`);
      socket.emit('error', { event: 'task:collab_join', message: 'Could not join the editing session' });
      return;
    }
    if (socket.disconnected) return;
    socket.join(room(taskId));

    // Send initial state update to joining client
    socket.emit('task:collab_init', {
      taskId,
      update: toArray(Y.encodeStateAsUpdate(docState.doc)),
      text: docState.text.toString(),
    });

    docState.editors.add(socket.id);
    socket.data.presence = {
      ...socket.data.presence,
      [taskId]: {
        socketId: socket.id,
        userId: socket.user?.userId,
        name: socket.user?.name || socket.user?.email || 'Anonymous',
        isEditing: false,
      },
    };
    await broadcastPresence(taskId);
  });

  // Handle incoming CRDT update from client
  socket.on('task:collab_update', async ({ taskId, update }) => {
    // Only sockets admitted by collab_join (membership checked there) may write
    if (!socket.rooms.has(room(taskId))) return;

    try {
      const docState = await getOrCreateDoc(taskId);
      const updateUint8 = new Uint8Array(update);
      Y.applyUpdate(docState.doc, updateUint8, ORIGIN.CLIENT);

      // Clients on every instance (adapter), then the other instances' server docs.
      socket.to(room(taskId)).emit('task:collab_update', { taskId, update: toArray(updateUint8) });
      if (isCrossInstance()) server.serverSideEmit('yjs:update', taskId, toWire(updateUint8));
    } catch (err) {
      logger.error({ err }, `[Yjs] Error applying update for task ${taskId}`);
    }
  });

  // Handle presence / cursor update
  socket.on('task:presence', async ({ taskId, isEditing, cursorPosition }) => {
    const presence = socket.data.presence?.[taskId];
    if (!presence) return;
    presence.isEditing = isEditing;
    presence.cursorPosition = cursorPosition ?? null;
    await broadcastPresence(taskId);
  });

  // Leave collaborative editing session
  socket.on('task:collab_leave', async ({ taskId }) => {
    socket.leave(room(taskId));
    await leaveDoc(socket, taskId);
  });

  // Cleanup on socket disconnect (rooms are already left, so presence comes from socket.data of the others)
  socket.on('disconnect', async () => {
    for (const taskId of Object.keys(socket.data.presence || {})) await leaveDoc(socket, taskId);
  });
};

module.exports = {
  getOrCreateDoc,
  registerYjsSocketHandlers,
  registerYjsServerHandlers,
  flushImmediate,
  flushAll,
};
