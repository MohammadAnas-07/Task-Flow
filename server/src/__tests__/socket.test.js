const http = require('http');
const express = require('express');
const { signToken } = require('../lib/token');
const { io: Client } = require('socket.io-client');

jest.mock('../lib/prisma', () => ({
  user: { findUnique: jest.fn().mockResolvedValue({ tokenVersion: 0 }) },
  project: { findUnique: jest.fn() },
  projectMember: { findUnique: jest.fn() },
  task: { findUnique: jest.fn() },
}));

const prisma = require('../lib/prisma');
const { initSocket, emitToProject, emitToUser, emitToTask } = require('../lib/socket');
const { registerYjsSocketHandlers, getOrCreateDoc } = require('../lib/yjs');
const Y = require('yjs');

describe('Socket.io Real-time Event Handlers', () => {
  let httpServer;
  let ioServer;
  let clientSocket1;
  let clientSocket2;
  let port;
  const JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
  const user1 = { userId: 'user-1', email: 'user1@example.com', name: 'User One' };
  const user2 = { userId: 'user-2', email: 'user2@example.com', name: 'User Two' };
  let token1;
  let token2;

  beforeAll((done) => {
    process.env.JWT_SECRET = JWT_SECRET;
    token1 = signToken({ id: user1.userId });
    token2 = signToken({ id: user2.userId });

    // user-2 owns project-123 (and its task task-collab-1); user-1 has no relation to it
    prisma.project.findUnique.mockImplementation(async ({ where }) => {
      if (where.id === 'project-123') return { ownerId: 'user-2' };
      return null;
    });
    prisma.projectMember.findUnique.mockResolvedValue(null);
    prisma.task.findUnique.mockImplementation(async ({ where }) => {
      if (where.id === 'task-collab-1') return { projectId: 'project-123' };
      return null;
    });

    const app = express();
    httpServer = http.createServer(app);
    ioServer = initSocket(httpServer, ['http://localhost:5173']);

    ioServer.on('connection', (socket) => {
      registerYjsSocketHandlers(ioServer, socket);
    });

    httpServer.listen(0, () => {
      port = httpServer.address().port;
      done();
    });
  });

  afterAll((done) => {
    if (clientSocket1) clientSocket1.close();
    if (clientSocket2) clientSocket2.close();
    ioServer.close();
    httpServer.close(done);
  });

  test('should authenticate socket connection using JWT token', (done) => {
    clientSocket1 = Client(`http://localhost:${port}`, {
      auth: { token: token1 },
      transports: ['websocket'],
    });

    clientSocket1.on('connect', () => {
      expect(clientSocket1.connected).toBe(true);
      done();
    });
  });

  test('should reject socket connection without JWT token', (done) => {
    const unauthSocket = Client(`http://localhost:${port}`, {
      transports: ['websocket'],
    });

    unauthSocket.on('connect_error', (err) => {
      expect(err.message).toBe('Authentication error: No token provided');
      unauthSocket.close();
      done();
    });
  });

  test.each(['https://evil.example', 'http://localhost:5173.evil.example'])('rejects a browser handshake from foreign Origin %s, even with a valid token', (origin, done) => {
    const foreign = Client(`http://localhost:${port}`, {
      auth: { token: token1 },
      transports: ['websocket'],
      extraHeaders: { Origin: origin },
      reconnection: false,
    });
    foreign.on('connect', () => {
      foreign.close();
      done(new Error('foreign origin connected'));
    });
    foreign.on('connect_error', () => {
      foreign.close();
      done();
    });
  });

  test('accepts a handshake from the client Origin', (done) => {
    const ok = Client(`http://localhost:${port}`, {
      auth: { token: token1 },
      transports: ['websocket'],
      extraHeaders: { Origin: 'http://localhost:5173' },
      reconnection: false,
    });
    ok.on('connect', () => {
      ok.close();
      done();
    });
    ok.on('connect_error', (err) => done(err));
  });

  test('should allow subscribing to project rooms and receiving task_created event', (done) => {
    clientSocket2 = Client(`http://localhost:${port}`, {
      auth: { token: token2 },
      transports: ['websocket'],
    });

    clientSocket2.on('connect', () => {
      const projectId = 'project-123';
      clientSocket2.emit('join_project', projectId);

      clientSocket2.on('task_created', (data) => {
        expect(data.task.title).toBe('New Test Task');
        expect(data.task.projectId).toBe(projectId);
        done();
      });

      // Wait brief moment for room join before emitting
      setTimeout(() => {
        emitToProject(projectId, 'task_created', {
          task: { id: 'task-1', title: 'New Test Task', projectId },
        });
      }, 100);
    });
  });

  test('should reject join_project for a user who is not a project owner or member', (done) => {
    clientSocket1.emit('join_project', 'project-123');

    clientSocket1.on('error', (payload) => {
      expect(payload.event).toBe('join_project');
      clientSocket1.off('error');
      done();
    });
  });

  test('should reject join_task for a user unauthorized on the task\'s project', (done) => {
    clientSocket1.emit('join_task', 'task-collab-1');

    clientSocket1.on('error', (payload) => {
      expect(payload.event).toBe('join_task');
      clientSocket1.off('error');
      done();
    });
  });

  test('should allow join_task for the owner of the task\'s project', (done) => {
    clientSocket2.on('ping_after_join', (data) => {
      expect(data.ok).toBe(true);
      done();
    });

    clientSocket2.emit('join_task', 'task-collab-1');
    setTimeout(() => {
      emitToTask('task-collab-1', 'ping_after_join', { ok: true });
    }, 100);
  });

  test('should deliver targeted user notifications for task_assigned', (done) => {
    clientSocket1.on('task_assigned', (data) => {
      expect(data.task.title).toBe('Assigned Feature Task');
      expect(data.task.assigneeId).toBe('user-1');
      done();
    });

    emitToUser('user-1', 'task_assigned', {
      task: { id: 'task-2', title: 'Assigned Feature Task', assigneeId: 'user-1' },
    });
  });

  test('should let a project member join Yjs collab and track presence', (done) => {
    const taskId = 'task-collab-1';

    clientSocket2.once('task:presence_update', (data) => {
      expect(data.taskId).toBe(taskId);
      expect(data.users.some((u) => u.userId === 'user-2')).toBe(true);
      done();
    });

    clientSocket2.emit('task:collab_join', { taskId });
  });

  test('should refuse Yjs collab join from a non-member', (done) => {
    const onInit = jest.fn();
    clientSocket1.on('task:collab_init', onInit);
    clientSocket1.emit('task:collab_join', { taskId: 'task-collab-1' });

    setTimeout(() => {
      clientSocket1.off('task:collab_init', onInit);
      expect(onInit).not.toHaveBeenCalled();
      done();
    }, 300);
  });

  test('should ignore Yjs updates from a non-member', (done) => {
    const taskId = 'task-collab-1';
    const onUpdate = jest.fn();
    clientSocket2.on('task:collab_update', onUpdate);

    const scratch = new Y.Doc();
    scratch.getText('description').insert(0, 'injected');
    clientSocket1.emit('task:collab_update', { taskId, update: Array.from(Y.encodeStateAsUpdate(scratch)) });

    setTimeout(async () => {
      clientSocket2.off('task:collab_update', onUpdate);
      expect(onUpdate).not.toHaveBeenCalled();
      const docState = await getOrCreateDoc(taskId);
      expect(docState.text.toString()).not.toContain('injected');
      done();
    }, 300);
  });

  test('should handle graceful reconnection without dropping events', (done) => {
    clientSocket1.disconnect();

    setTimeout(() => {
      clientSocket1.connect();
      clientSocket1.on('connect', () => {
        expect(clientSocket1.connected).toBe(true);
        done();
      });
    }, 100);
  });
});
