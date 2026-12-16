import { createContext, useContext, useEffect, useState, useRef, useCallback, useMemo } from 'react';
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
      toast(data.notification?.message || `Task updated: ${data.task?.title}`, {
        icon: '🔔',
        duration: 3000,
      });
    });

    newSocket.on('comment_added', (data) => {
      if (data.comment?.user?.id !== user.id) {
        toast(`${data.comment?.user?.name || 'Someone'} commented on a task`, {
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

    newSocket.on('export_ready', (data) => {
      toast.success(
        (t) => (
          <div className="flex items-center gap-2">
            <span>{data.notification?.message || 'Your export file is ready!'}</span>
            {data.exportJob?.fileUrl && (
              <a
                href={`${import.meta.env.VITE_API_URL || 'http://localhost:5000'}${data.exportJob.fileUrl}`}
                target="_blank"
                rel="noreferrer"
                className="px-2.5 py-1 bg-green-600 text-white text-[12px] font-bold rounded-lg hover:bg-green-700 underline"
                onClick={() => toast.dismiss(t.id)}
              >
                Download
              </a>
            )}
          </div>
        ),
        { duration: 8000 }
      );
    });

    return () => {
      newSocket.disconnect();
      socketRef.current = null;
    };
  }, [user]);

  const joinProject = useCallback((projectId) => {
    if (socketRef.current && projectId) {
      socketRef.current.emit('join_project', projectId);
    }
  }, []);

  const leaveProject = useCallback((projectId) => {
    if (socketRef.current && projectId) {
      socketRef.current.emit('leave_project', projectId);
    }
  }, []);

  const joinTask = useCallback((taskId) => {
    if (socketRef.current && taskId) {
      socketRef.current.emit('join_task', taskId);
    }
  }, []);

  const leaveTask = useCallback((taskId) => {
    if (socketRef.current && taskId) {
      socketRef.current.emit('leave_task', taskId);
    }
  }, []);

  // Stable value: consumers re-render only when the socket or its connection state changes.
  const value = useMemo(
    () => ({ socket, isConnected, joinProject, leaveProject, joinTask, leaveTask }),
    [socket, isConnected, joinProject, leaveProject, joinTask, leaveTask]
  );

  return (
    <SocketContext.Provider value={value}>
      {children}
    </SocketContext.Provider>
  );
};
