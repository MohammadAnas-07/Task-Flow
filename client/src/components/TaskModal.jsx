import { useState, useEffect, useContext, useRef, useCallback } from 'react';
import { X, Calendar, User, Flag, FileText, Tag, MessageSquare, Send, Users, WifiOff } from 'lucide-react';
import * as Y from 'yjs';
import api from '../api/axios';
import toast from 'react-hot-toast';
import LoadingSpinner from './LoadingSpinner';
import { motion, AnimatePresence } from 'framer-motion';
import { SocketContext } from '../context/SocketContext';
import { AuthContext } from '../context/AuthContext';

export default function TaskModal({ isOpen, onClose, onSuccess, projectId, members = [], task }) {
  const isEditing = !!task;
  const { socket, isConnected } = useContext(SocketContext);
  const { user } = useContext(AuthContext);

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    priority: 'MEDIUM',
    status: 'TODO',
    assigneeId: '',
    dueDate: '',
    tags: '',
  });
  const [loading, setLoading] = useState(false);

  // Collaborative editing state
  const [activeEditors, setActiveEditors] = useState([]);
  const ydocRef = useRef(null);
  const isLocalUpdateRef = useRef(false);

  // Comments state
  const [comments, setComments] = useState([]);
  const [newComment, setNewComment] = useState('');
  const [isSubmittingComment, setIsSubmittingComment] = useState(false);

  // Load comments
  const fetchComments = useCallback(async (taskId) => {
    try {
      const { data } = await api.get(`/api/projects/${projectId}/tasks/${taskId}/comments`);
      setComments(data.comments || []);
    } catch (err) {
      console.error('Failed to load comments:', err);
    }
  }, [projectId]);

  // Populate form and setup Yjs collab / comments when modal opens
  useEffect(() => {
    if (task) {
      setFormData({
        title: task.title || '',
        description: task.description || '',
        priority: task.priority || 'MEDIUM',
        status: task.status || 'TODO',
        assigneeId: task.assigneeId || '',
        dueDate: task.dueDate ? new Date(task.dueDate).toISOString().split('T')[0] : '',
        tags: Array.isArray(task.tags) ? task.tags.join(', ') : '',
      });
      fetchComments(task.id);
    } else {
      setFormData({
        title: '',
        description: '',
        priority: 'MEDIUM',
        status: 'TODO',
        assigneeId: '',
        dueDate: '',
        tags: '',
      });
      setComments([]);
    }
  }, [task, isOpen, fetchComments]);

  // Setup Yjs CRDT Collaboration over Socket.io
  useEffect(() => {
    if (!isOpen || !task || !socket) return;

    const taskId = task.id;
    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;
    const ytext = ydoc.getText('description');

    // Join room
    socket.emit('task:collab_join', { taskId });

    // Handle initial state sync
    const handleInit = ({ taskId: tid, update, text }) => {
      if (tid !== taskId) return;
      if (update && update.length > 0) {
        Y.applyUpdate(ydoc, new Uint8Array(update));
      } else if (text && ytext.toString() === '') {
        ytext.insert(0, text);
      }
      setFormData((prev) => ({ ...prev, description: ytext.toString() }));
    };

    // Handle remote CRDT updates
    const handleRemoteUpdate = ({ taskId: tid, update }) => {
      if (tid !== taskId || !update) return;
      isLocalUpdateRef.current = true;
      Y.applyUpdate(ydoc, new Uint8Array(update));
      setFormData((prev) => ({ ...prev, description: ytext.toString() }));
      isLocalUpdateRef.current = false;
    };

    // Handle presence updates
    const handlePresence = ({ taskId: tid, users }) => {
      if (tid !== taskId) return;
      setActiveEditors(users.filter((u) => u.userId !== user?.id));
    };

    // Handle incoming comments
    const handleCommentAdded = ({ taskId: tid, comment }) => {
      if (tid === taskId && comment) {
        setComments((prev) => {
          if (prev.some((c) => c.id === comment.id)) return prev;
          return [...prev, comment];
        });
      }
    };

    socket.on('task:collab_init', handleInit);
    socket.on('task:collab_update', handleRemoteUpdate);
    socket.on('task:presence_update', handlePresence);
    socket.on('comment_added', handleCommentAdded);

    // Listen to local Yjs document changes and send updates to socket
    const handleDocUpdate = (update, origin) => {
      if (origin === 'remote') return;
      socket.emit('task:collab_update', {
        taskId,
        update: Array.from(update),
      });
    };

    ydoc.on('update', handleDocUpdate);

    return () => {
      socket.emit('task:collab_leave', { taskId });
      socket.off('task:collab_init', handleInit);
      socket.off('task:collab_update', handleRemoteUpdate);
      socket.off('task:presence_update', handlePresence);
      socket.off('comment_added', handleCommentAdded);
      ydoc.destroy();
      ydocRef.current = null;
    };
  }, [isOpen, task, socket, user]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));

    // If typing in description and Yjs doc exists, update Yjs CRDT Text
    if (name === 'description' && ydocRef.current && !isLocalUpdateRef.current) {
      const ytext = ydocRef.current.getText('description');
      ydocRef.current.transact(() => {
        ytext.delete(0, ytext.length);
        ytext.insert(0, value);
      });

      // Broadcast typing presence
      if (socket && task) {
        socket.emit('task:presence', {
          taskId: task.id,
          isEditing: true,
        });
      }
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);

    const parsedTags = formData.tags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const payload = {
      title: formData.title,
      description: formData.description || undefined,
      priority: formData.priority,
      status: formData.status,
      assigneeId: formData.assigneeId || null,
      dueDate: formData.dueDate || null,
      tags: parsedTags,
    };

    try {
      if (isEditing) {
        const { data } = await api.put(`/api/projects/${projectId}/tasks/${task.id}`, payload);
        toast.success('Task updated successfully');
        onSuccess(data.task, 'update');
      } else {
        const { data } = await api.post(`/api/projects/${projectId}/tasks`, payload);
        toast.success('Task created successfully');
        onSuccess(data.task, 'create');
      }
      onClose();
    } catch (err) {
      const message = err.response?.data?.error || 'Operation failed';
      toast.error(message);
    } finally {
      setLoading(false);
    }
  };

  const handlePostComment = async (e) => {
    e.preventDefault();
    if (!newComment.trim() || !task) return;

    setIsSubmittingComment(true);
    try {
      const { data } = await api.post(
        `/api/projects/${projectId}/tasks/${task.id}/comments`,
        { content: newComment.trim() }
      );

      setComments((prev) => [...prev, data.comment]);
      setNewComment('');
      toast.success('Comment posted');
    } catch (err) {
      console.error('Failed to post comment:', err);
      toast.error('Failed to post comment');
    } finally {
      setIsSubmittingComment(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            onClick={onClose}
          />

          {/* Modal */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10 }}
            transition={{ type: 'spring', damping: 25, stiffness: 300 }}
            className="relative w-full max-w-2xl bg-white border border-theme-border rounded-[24px] shadow-product max-h-[90vh] flex flex-col overflow-hidden"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-theme-border shrink-0 bg-white">
              <div className="flex items-center gap-3">
                <h2 className="text-[20px] font-bold text-theme-text tracking-[-0.374px]">
                  {isEditing ? 'Edit Task' : 'New Task'}
                </h2>

                {/* Real-time Collaboration Indicator */}
                {isEditing && (
                  <div className="flex items-center gap-2 px-2.5 py-1 bg-purple-50 rounded-full border border-purple-200 text-[12px] text-purple-700 font-medium">
                    <span className="w-2 h-2 rounded-full bg-purple-500 animate-pulse"></span>
                    <span>Live CRDT Sync</span>
                  </div>
                )}

                {!isConnected && (
                  <div className="flex items-center gap-1 text-amber-600 text-[12px] bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                    <WifiOff className="w-3 h-3" />
                    <span>Offline (Changes buffered)</span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-3">
                {/* Active Presence Avatars */}
                {activeEditors.length > 0 && (
                  <div className="flex items-center gap-1">
                    <Users className="w-3.5 h-3.5 text-gray-400 mr-1" />
                    {activeEditors.map((ed) => (
                      <span
                        key={ed.socketId}
                        title={`${ed.name} is editing`}
                        className="w-6 h-6 rounded-full bg-indigo-600 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white"
                      >
                        {ed.name.charAt(0).toUpperCase()}
                      </span>
                    ))}
                  </div>
                )}

                <button
                  id="task-modal-close"
                  onClick={onClose}
                  className="btn-icon"
                  aria-label="Close modal"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Content Container */}
            <div className="p-6 overflow-y-auto space-y-6 flex-1 custom-scrollbar">
              <form onSubmit={handleSubmit} className="space-y-5" id="task-form">
                {/* Title */}
                <div>
                  <label htmlFor="task-title" className="label">
                    <span className="flex items-center gap-1.5"><Tag className="w-4 h-4" /> Title *</span>
                  </label>
                  <input
                    id="task-title"
                    name="title"
                    type="text"
                    value={formData.title}
                    onChange={handleChange}
                    className="input-field text-[17px] font-semibold"
                    placeholder="Task name"
                    required
                  />
                </div>

                {/* Collaborative Description */}
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label htmlFor="task-description" className="label mb-0">
                      <span className="flex items-center gap-1.5"><FileText className="w-4 h-4" /> Description (Collaborative)</span>
                    </label>
                    {activeEditors.length > 0 && (
                      <span className="text-[12px] text-purple-600 font-medium animate-pulse">
                        {activeEditors.map((e) => e.name).join(', ')} editing...
                      </span>
                    )}
                  </div>
                  <textarea
                    id="task-description"
                    name="description"
                    value={formData.description}
                    onChange={handleChange}
                    rows={4}
                    className="input-field resize-none focus:ring-purple-500/30"
                    placeholder="Add details, links, or context (edits sync live)..."
                  />
                </div>

                {/* Tags */}
                <div>
                  <label htmlFor="task-tags" className="label">
                    <span className="flex items-center gap-1.5"><Tag className="w-4 h-4" /> Tags (comma-separated)</span>
                  </label>
                  <input
                    id="task-tags"
                    name="tags"
                    type="text"
                    value={formData.tags}
                    onChange={handleChange}
                    className="input-field"
                    placeholder="e.g. frontend, bug, v1.0"
                  />
                </div>

                {/* Priority + Status grid */}
                <div className="grid sm:grid-cols-2 gap-5">
                  <div>
                    <label htmlFor="task-priority" className="label">
                      <span className="flex items-center gap-1.5"><Flag className="w-4 h-4" /> Priority</span>
                    </label>
                    <select
                      id="task-priority"
                      name="priority"
                      value={formData.priority}
                      onChange={handleChange}
                      className="input-field"
                    >
                      <option value="LOW">Low Priority</option>
                      <option value="MEDIUM">Medium Priority</option>
                      <option value="HIGH">High Priority</option>
                    </select>
                  </div>

                  {isEditing && (
                    <div>
                      <label htmlFor="task-status" className="label">Status</label>
                      <select
                        id="task-status"
                        name="status"
                        value={formData.status}
                        onChange={handleChange}
                        className="input-field"
                      >
                        <option value="TODO">To Do</option>
                        <option value="IN_PROGRESS">In Progress</option>
                        <option value="DONE">Done</option>
                      </select>
                    </div>
                  )}
                </div>

                {/* Assignee & Due Date Grid */}
                <div className="grid sm:grid-cols-2 gap-5">
                  <div>
                    <label htmlFor="task-assignee" className="label">
                      <span className="flex items-center gap-1.5"><User className="w-4 h-4" /> Assignee</span>
                    </label>
                    <select
                      id="task-assignee"
                      name="assigneeId"
                      value={formData.assigneeId}
                      onChange={handleChange}
                      className="input-field"
                    >
                      <option value="">Unassigned</option>
                      {members.map((member) => (
                        <option key={member.user.id} value={member.user.id}>
                          {member.user.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label htmlFor="task-due-date" className="label">
                      <span className="flex items-center gap-1.5"><Calendar className="w-4 h-4" /> Due Date</span>
                    </label>
                    <input
                      id="task-due-date"
                      name="dueDate"
                      type="date"
                      value={formData.dueDate}
                      onChange={handleChange}
                      className="input-field"
                    />
                  </div>
                </div>

                {/* Save Actions */}
                <div className="flex gap-4 pt-4 border-t border-theme-border">
                  <button
                    type="button"
                    onClick={onClose}
                    className="btn-secondary flex-1 justify-center"
                  >
                    Cancel
                  </button>
                  <button
                    id="task-form-submit"
                    type="submit"
                    disabled={loading}
                    className="btn-primary flex-1 justify-center"
                  >
                    {loading ? <LoadingSpinner size="sm" /> : isEditing ? 'Save Changes' : 'Create Task'}
                  </button>
                </div>
              </form>

              {/* Real-time Comments Section (Editing mode) */}
              {isEditing && (
                <div className="pt-6 border-t border-theme-border space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-bold text-[16px] text-theme-text flex items-center gap-2">
                      <MessageSquare className="w-4 h-4 text-theme-primary" />
                      Task Discussion & Comments ({comments.length})
                    </h3>
                  </div>

                  {/* Comment List */}
                  <div className="space-y-3 max-h-60 overflow-y-auto pr-1 custom-scrollbar">
                    {comments.length === 0 ? (
                      <p className="text-[13px] text-gray-400 italic">No comments yet. Be the first to start the discussion!</p>
                    ) : (
                      comments.map((c) => (
                        <div key={c.id} className="p-3 bg-theme-secondary/40 rounded-[14px] border border-theme-border space-y-1">
                          <div className="flex items-center justify-between text-[12px]">
                            <span className="font-semibold text-theme-text">{c.user?.name || 'User'}</span>
                            <span className="text-gray-400">{new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                          </div>
                          <p className="text-[13.5px] text-theme-text-secondary whitespace-pre-wrap">{c.content}</p>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Add Comment Form */}
                  <form onSubmit={handlePostComment} className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="Write a comment..."
                      value={newComment}
                      onChange={(e) => setNewComment(e.target.value)}
                      className="flex-1 px-3.5 py-2 text-[13.5px] bg-theme-secondary/50 border border-theme-border rounded-[12px] focus:outline-none focus:ring-2 focus:ring-theme-primary/30"
                    />
                    <button
                      type="submit"
                      disabled={isSubmittingComment || !newComment.trim()}
                      className="p-2.5 bg-theme-primary text-white rounded-[12px] disabled:opacity-50 hover:bg-theme-primary/90 transition-colors"
                    >
                      <Send className="w-4 h-4" />
                    </button>
                  </form>
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
