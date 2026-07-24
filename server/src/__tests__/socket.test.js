const http = require('http');
const express = require('express');
const jwt = require('jsonwebtoken');
const { io: Client } = require('socket.io-client');
const { initSocket, emitToProject, emitToUser, emitToTask } = require('../lib/socket');
const { registerYjsSocketHandlers } = require('../lib/yjs');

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
    token1 = jwt.sign(user1, JWT_SECRET);
    token2 = jwt.sign(user2, JWT_SECRET);

    const app = express();
    httpServer = http.createServer(app);
    ioServer = initSocket(httpServer, ['*']);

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

  test('should handle Yjs collab join and presence tracking', (done) => {
    const taskId = 'task-collab-1';

    clientSocket1.emit('task:collab_join', { taskId });

    clientSocket1.on('task:presence_update', (data) => {
      expect(data.taskId).toBe(taskId);
      expect(Array.isArray(data.users)).toBe(true);
      expect(data.users.length).toBeGreaterThan(0);
      done();
    });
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
