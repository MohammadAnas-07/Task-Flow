const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const cookie = require('cookie');
const prisma = require('./prisma');

let io = null;

// Project owners and members are authorized; everyone else is rejected
const isProjectMember = async (userId, projectId) => {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true },
  });

  if (!project) return false;
  if (project.ownerId === userId) return true;

  const membership = await prisma.projectMember.findUnique({
    where: { userId_projectId: { userId, projectId } },
  });

  return !!membership;
};

const initSocket = (server, allowedOrigins) => {
  io = new Server(server, {
    cors: {
      origin: allowedOrigins,
      credentials: true,
    },
    transports: ['websocket', 'polling'],
  });

  // Socket Authentication Middleware
  io.use((socket, next) => {
    try {
      let token = null;

      // 1. Check handshake auth token
      if (socket.handshake.auth && socket.handshake.auth.token) {
        token = socket.handshake.auth.token;
      }

      // 2. Check cookies
      if (!token && socket.handshake.headers.cookie) {
        const parsedCookies = cookie.parse(socket.handshake.headers.cookie);
        token = parsedCookies.token;
      }

      if (!token) {
        return next(new Error('Authentication error: No token provided'));
      }

      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded; // { userId, email, name, ... }
      next();
    } catch (err) {
      console.error('Socket auth error:', err.message);
      next(new Error('Authentication error: Invalid token'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.user?.userId;
    console.log(`Socket connected: ${socket.id} (User: ${userId})`);

    if (userId) {
      socket.join(`user:${userId}`);
    }

    // Join / leave project rooms
    socket.on('join_project', async (projectId) => {
      if (!projectId) return;

      const authorized = await isProjectMember(userId, projectId);
      if (!authorized) {
        socket.emit('error', { event: 'join_project', message: 'You are not authorized to join this project room' });
        return;
      }

      socket.join(`project:${projectId}`);
      console.log(`Socket ${socket.id} joined room project:${projectId}`);
    });

    socket.on('leave_project', (projectId) => {
      if (projectId) {
        socket.leave(`project:${projectId}`);
        console.log(`Socket ${socket.id} left room project:${projectId}`);
      }
    });

    // Join / leave task rooms
    socket.on('join_task', async (taskId) => {
      if (!taskId) return;

      const task = await prisma.task.findUnique({
        where: { id: taskId },
        select: { projectId: true },
      });

      if (!task) {
        socket.emit('error', { event: 'join_task', message: 'Task not found' });
        return;
      }

      const authorized = await isProjectMember(userId, task.projectId);
      if (!authorized) {
        socket.emit('error', { event: 'join_task', message: 'You are not authorized to join this task room' });
        return;
      }

      socket.join(`task:${taskId}`);
      console.log(`Socket ${socket.id} joined room task:${taskId}`);
    });

    socket.on('leave_task', (taskId) => {
      if (taskId) {
        socket.leave(`task:${taskId}`);
        console.log(`Socket ${socket.id} left room task:${taskId}`);
      }
    });

    socket.on('disconnect', (reason) => {
      console.log(`Socket disconnected: ${socket.id} (Reason: ${reason})`);
    });
  });

  return io;
};

const getIO = () => {
  if (!io) {
    throw new Error('Socket.io has not been initialized');
  }
  return io;
};

const emitToUser = (userId, event, payload) => {
  if (io && userId) {
    io.to(`user:${userId}`).emit(event, payload);
  }
};

const emitToProject = (projectId, event, payload) => {
  if (io && projectId) {
    io.to(`project:${projectId}`).emit(event, payload);
  }
};

const emitToTask = (taskId, event, payload) => {
  if (io && taskId) {
    io.to(`task:${taskId}`).emit(event, payload);
  }
};

module.exports = {
  initSocket,
  getIO,
  emitToUser,
  emitToProject,
  emitToTask,
};
