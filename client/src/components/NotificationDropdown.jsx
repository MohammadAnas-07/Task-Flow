import { useState, useEffect, useRef, useContext } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Bell, CheckCircle2, Clock, Inbox, CheckSquare, Users, MessageSquare, Download, X } from 'lucide-react';
import api from '../api/axios';
import { SocketContext } from '../context/SocketContext';

const iconMap = {
  TASK_ASSIGNED: CheckSquare,
  TASK_UPDATED: Clock,
  PROJECT_INVITATION: Users,
  DEADLINE: Clock,
  COMMENT_ADDED: MessageSquare,
  EXPORT_READY: Download,
  GENERAL: Inbox,
};

export default function NotificationDropdown() {
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const dropdownRef = useRef(null);
  const { socket } = useContext(SocketContext);

  const fetchNotifs = async () => {
    try {
      const { data } = await api.get('/api/notifications');
      setNotifications(data.notifications || []);
      setUnreadCount((data.notifications || []).filter((n) => !n.isRead).length);
    } catch (err) {
      console.error('Failed to load notifications');
    }
  };

  useEffect(() => {
    fetchNotifs();

    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Listen for real-time socket events
  useEffect(() => {
    if (!socket) return;

    const handleNewNotif = (data) => {
      if (data.notification) {
        setNotifications((prev) => [data.notification, ...prev]);
        setUnreadCount((prev) => prev + 1);
      } else {
        fetchNotifs();
      }
    };

    socket.on('task_assigned', handleNewNotif);
    socket.on('task_updated', handleNewNotif);
    socket.on('comment_added', handleNewNotif);
    socket.on('due_date_approaching', handleNewNotif);
    socket.on('export_ready', handleNewNotif);

    return () => {
      socket.off('task_assigned', handleNewNotif);
      socket.off('task_updated', handleNewNotif);
      socket.off('comment_added', handleNewNotif);
      socket.off('due_date_approaching', handleNewNotif);
      socket.off('export_ready', handleNewNotif);
    };
  }, [socket]);

  const handleMarkAsRead = async (id) => {
    try {
      await api.put(`/api/notifications/${id}/read`);
      setNotifications((prev) =>
        prev.map((n) => (n.id === id ? { ...n, isRead: true } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (err) {
      console.error(err);
    }
  };

  const handleMarkAllRead = async () => {
    try {
      await api.put('/api/notifications/mark-all-read');
      setNotifications((prev) => prev.map((n) => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch (err) {
      console.error(err);
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.delete(`/api/notifications/${id}`);
      setNotifications((prev) => {
        const target = prev.find((n) => n.id === id);
        if (target && !target.isRead) {
          setUnreadCount((count) => Math.max(0, count - 1));
        }
        return prev.filter((n) => n.id !== id);
      });
    } catch (err) {
      console.error(err);
    }
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="relative p-2 text-theme-text-secondary hover:text-theme-text transition-colors rounded-full hover:bg-theme-secondary/80 focus:outline-none"
      >
        <Bell className="w-5 h-5" />
        {unreadCount > 0 && (
          <span className="absolute top-1.5 right-1.5 flex h-2.5 w-2.5">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-500 border-2 border-white"></span>
          </span>
        )}
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.95 }}
            transition={{ duration: 0.15 }}
            className="absolute right-0 mt-2 w-80 bg-white border border-theme-border shadow-product rounded-[16px] overflow-hidden z-50 origin-top-right"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-theme-border bg-theme-secondary/30">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-[15px] text-theme-text tracking-[-0.374px]">Notifications</h3>
                {unreadCount > 0 && (
                  <span className="px-2 py-0.5 text-[11px] font-bold bg-theme-primary text-white rounded-full">
                    {unreadCount}
                  </span>
                )}
              </div>
              {unreadCount > 0 && (
                <button
                  onClick={handleMarkAllRead}
                  className="text-[12px] text-theme-primary font-medium hover:underline"
                >
                  Mark all as read
                </button>
              )}
            </div>

            <div className="max-h-[400px] overflow-y-auto custom-scrollbar">
              {notifications.length === 0 ? (
                <div className="py-8 text-center text-theme-text-secondary flex flex-col items-center">
                  <CheckCircle2 className="w-8 h-8 mb-2 opacity-20" />
                  <p className="text-[14px]">You're all caught up!</p>
                </div>
              ) : (
                <div className="flex flex-col divide-y divide-theme-border">
                  {notifications.map((n) => {
                    const Icon = iconMap[n.type] || Inbox;
                    return (
                      <div
                        key={n.id}
                        className={`group relative p-4 hover:bg-theme-secondary/50 transition-colors flex gap-3 ${
                          !n.isRead ? 'bg-blue-50/40' : ''
                        }`}
                        onClick={() => !n.isRead && handleMarkAsRead(n.id)}
                      >
                        <div
                          className={`mt-0.5 flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
                            !n.isRead
                              ? 'bg-theme-primary text-white'
                              : 'bg-theme-secondary text-theme-text-secondary'
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="flex-1 cursor-pointer pr-5">
                          <p
                            className={`text-[14px] ${
                              !n.isRead ? 'font-medium text-theme-text' : 'text-theme-text-secondary'
                            }`}
                          >
                            {n.message ? n.message.replace(/\s*\(Ref: [^)]+\)/gi, '') : ''}
                          </p>
                          <span className="text-[11px] text-gray-400 mt-1 block">
                            {new Date(n.createdAt).toLocaleDateString()}
                          </span>
                        </div>
                        {!n.isRead && (
                          <div className="w-2 h-2 bg-theme-primary rounded-full mt-2 flex-shrink-0 group-hover:opacity-0 transition-opacity" />
                        )}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDelete(n.id);
                          }}
                          aria-label="Delete notification"
                          className="absolute top-3 right-3 p-1 rounded-full text-theme-text-secondary opacity-0 group-hover:opacity-100 hover:bg-theme-secondary hover:text-theme-text transition-opacity focus:opacity-100"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
