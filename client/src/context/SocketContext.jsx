import { createContext, useContext, useEffect, useState, useRef } from 'react';
import { io } from 'socket.io-client';
import { AuthContext } from './AuthContext';
import toast from 'react-hot-toast';

export const SocketContext = createContext(null);

export const SocketProvider = ({ children }) => {
  const { user } = useContext(AuthContext);
  const [socket, setSocket] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const socketRef = useRef(null);

  useEffect(() => {
    if (!user) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
        setSocket(null);
        setIsConnected(false);
      }
      return;
    }

    const socketUrl = import.meta.env.VITE_API_URL || 'http://localhost:5000';
    
    const newSocket = io(socketUrl, {
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
    });

    socketRef.current = newSocket;
    setSocket(newSocket);

    newSocket.on('connect', () => {
      console.log('Socket connected successfully:', newSocket.id);
      setIsConnected(true);
    });

    newSocket.on('disconnect', (reason) => {
      console.log('Socket disconnected:', reason);
      setIsConnected(false);
    });

    // Real-time toast notifications for user events
    newSocket.on('task_assigned', (data) => {
      toast.success(data.notification?.message || `New task assigned: ${data.task?.title}`, {
        icon: '📌',
        duration: 4000,
      });
    });

    newSocket.on('task_updated', (data) => {
      toast.info(data.notification?.message || `Task updated: ${data.task?.title}`, {
        icon: '🔔',
        duration: 3000,
      });
    });

    newSocket.on('comment_added', (data) => {
      if (data.comment?.user?.id !== user.id) {
        toast.info(`${data.comment?.user?.name || 'Someone'} commented on a task`, {
          icon: '💬',
          duration: 3000,
        });
      }
    });

    newSocket.on('due_date_approaching', (data) => {
      toast.error(data.notification?.message || `Task "${data.task?.title}" is due soon!`, {
        icon: '⏰',
        duration: 5000,
      });
    });

    return () => {
      newSocket.disconnect();
      socketRef.current = null;
    };
  }, [user]);

  const joinProject = (projectId) => {
    if (socketRef.current && projectId) {
      socketRef.current.emit('join_project', projectId);
    }
  };

  const leaveProject = (projectId) => {
    if (socketRef.current && projectId) {
      socketRef.current.emit('leave_project', projectId);
    }
  };

  const joinTask = (taskId) => {
    if (socketRef.current && taskId) {
      socketRef.current.emit('join_task', taskId);
    }
  };

  const leaveTask = (taskId) => {
    if (socketRef.current && taskId) {
      socketRef.current.emit('leave_task', taskId);
    }
  };

  return (
    <SocketContext.Provider
      value={{
        socket,
        isConnected,
        joinProject,
        leaveProject,
        joinTask,
        leaveTask,
      }}
    >
      {children}
    </SocketContext.Provider>
  );
};
