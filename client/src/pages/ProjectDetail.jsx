import { useState, useEffect, useContext } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Trash2,
  Plus,
  Users,
  CheckSquare,
  AlertCircle,
  FolderOpen,
  Edit3,
  LayoutList,
  KanbanSquare,
  Activity,
  Settings2,
  Download,
} from 'lucide-react';
import api from '../api/axios';
import { useAuth } from '../hooks/useAuth';
import TaskCard from '../components/TaskCard';
import TaskModal from '../components/TaskModal';
import MemberList from '../components/MemberList';
import LoadingSpinner from '../components/LoadingSpinner';
import KanbanBoard from '../components/KanbanBoard';
import ActivityFeed from '../components/ActivityFeed';
import EmptyState from '../components/EmptyState';
import KanbanFilterBar from '../components/KanbanFilterBar';
import IntegrationsModal from '../components/IntegrationsModal';
import ExportModal from '../components/ExportModal';
import toast from 'react-hot-toast';
import { motion } from 'framer-motion';
import { DragDropContext } from '@hello-pangea/dnd';
import { SocketContext } from '../context/SocketContext';

export default function ProjectDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { socket, joinProject, leaveProject } = useContext(SocketContext);

  const [project, setProject] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [error, setError] = useState(null);

  const [activeTab, setActiveTab] = useState('tasks');
  const [viewMode, setViewMode] = useState('board'); // 'board' | 'list'

  // Advanced Filters & Sort State
  const [filters, setFilters] = useState({
    assigneeId: '',
    priority: '',
    tag: '',
    status: '',
    dueDateStart: '',
    dueDateEnd: '',
  });

  const [sort, setSort] = useState({
    sortBy: 'updatedAt',
    sortOrder: 'desc',
  });

  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState(null);

  const [integrationsModalOpen, setIntegrationsModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);

  const [editingProject, setEditingProject] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editLoading, setEditLoading] = useState(false);

  // Derived state
  const members = project?.members || [];
  const currentMembership = members.find((m) => m.user.id === user?.id);
  const isAdmin =
    project?.ownerId === user?.id ||
    currentMembership?.role === 'ADMIN';

  // Join Socket Project Room on mount
  useEffect(() => {
    if (id) {
      joinProject(id);
    }
    return () => {
      if (id) leaveProject(id);
    };
  }, [id]);

  // Real-time socket event listeners for project tasks
  useEffect(() => {
    if (!socket || !id) return;

    const handleTaskCreated = ({ task }) => {
      if (task.projectId === id) {
        setTasks((prev) => {
          if (prev.some((t) => t.id === task.id)) return prev;
          return [task, ...prev];
        });
      }
    };

    const handleTaskUpdated = ({ task }) => {
      if (task.projectId === id) {
        setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
      }
    };

    const handleTaskDeleted = ({ taskId }) => {
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
    };

    socket.on('task_created', handleTaskCreated);
    socket.on('task_updated', handleTaskUpdated);
    socket.on('task_deleted', handleTaskDeleted);

    return () => {
      socket.off('task_created', handleTaskCreated);
      socket.off('task_updated', handleTaskUpdated);
      socket.off('task_deleted', handleTaskDeleted);
    };
  }, [socket, id]);

  useEffect(() => {
    const fetchProject = async () => {
      try {
        const { data } = await api.get(`/api/projects/${id}`);
        setProject(data.project);
        setEditName(data.project.name);
        setEditDescription(data.project.description || '');
      } catch (err) {
        setError(err.response?.data?.error || 'Failed to load project');
      } finally {
        setLoading(false);
      }
    };
    fetchProject();
  }, [id]);

  const fetchTasks = async () => {
    if (!project) return;
    setTasksLoading(true);
    try {
      const params = new URLSearchParams();
      if (filters.assigneeId) params.append('assigneeId', filters.assigneeId);
      if (filters.priority) params.append('priority', filters.priority);
      if (filters.tag) params.append('tag', filters.tag);
      if (filters.status) params.append('status', filters.status);
      if (filters.dueDateStart) params.append('dueDateStart', filters.dueDateStart);
      if (filters.dueDateEnd) params.append('dueDateEnd', filters.dueDateEnd);
      if (sort.sortBy) params.append('sortBy', sort.sortBy);
      if (sort.sortOrder) params.append('sortOrder', sort.sortOrder);

      const { data } = await api.get(`/api/projects/${id}/tasks?${params}`);
      setTasks(data.tasks);
    } catch (err) {
      toast.error('Failed to load tasks');
    } finally {
      setTasksLoading(false);
    }
  };

  useEffect(() => {
    fetchTasks();
  }, [id, project, filters, sort]);

  const handleResetFilters = () => {
    setFilters({
      assigneeId: '',
      priority: '',
      tag: '',
      status: '',
      dueDateStart: '',
      dueDateEnd: '',
    });
    setSort({
      sortBy: 'updatedAt',
      sortOrder: 'desc',
    });
  };

  const handleTaskSuccess = (task, mode) => {
    if (mode === 'create') {
      // The task_created socket event may arrive first; add the task once.
      setTasks((prev) => (prev.some((t) => t.id === task.id) ? prev : [task, ...prev]));
    } else {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
    }
  };

  const handleDeleteTask = async (task) => {
    if (!window.confirm(`Delete task "${task.title}"?`)) return;
    try {
      await api.delete(`/api/projects/${id}/tasks/${task.id}`);
      setTasks((prev) => prev.filter((t) => t.id !== task.id));
      toast.success('Task deleted');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete task');
    }
  };

  const handleEditTask = (task) => {
    setEditingTask(task);
    setTaskModalOpen(true);
  };

  const handleDragEnd = async (result) => {
    const { destination, source, draggableId } = result;

    if (!destination) return;
    if (destination.droppableId === source.droppableId && destination.index === source.index) return;

    const newStatus = destination.droppableId;
    const taskToMove = tasks.find((t) => t.id === draggableId);

    if (!taskToMove) return;

    const isAssignee = taskToMove.assigneeId === user?.id;
    if (!isAdmin && !isAssignee) {
      toast.error("You don't have permission to move this task.");
      return;
    }

    // Optimistic update
    const previousTasks = [...tasks];
    setTasks((prev) =>
      prev.map((t) =>
        t.id === draggableId ? { ...t, status: newStatus, order: destination.index } : t
      )
    );

    try {
      await api.put(`/api/projects/${id}/tasks/${draggableId}`, {
        status: newStatus,
        order: destination.index,
      });
    } catch (err) {
      setTasks(previousTasks);
      toast.error(err.response?.data?.error || 'Failed to update task status');
    }
  };

  const handleSaveProject = async (e) => {
    e.preventDefault();
    setEditLoading(true);
    try {
      const { data } = await api.put(`/api/projects/${id}`, {
        name: editName,
        description: editDescription,
      });
      setProject((prev) => ({ ...prev, name: data.project.name, description: data.project.description }));
      toast.success('Project updated');
      setEditingProject(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update project');
    } finally {
      setEditLoading(false);
    }
  };

  const handleDeleteProject = async () => {
    if (!window.confirm(`Delete project "${project.name}"? This will delete all tasks and members.`)) return;
    try {
      await api.delete(`/api/projects/${id}`);
      toast.success('Project deleted');
      navigate('/projects');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete project');
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <LoadingSpinner size="lg" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3">
        <AlertCircle className="w-12 h-12 text-red-400" />
        <p className="text-red-400 font-semibold text-[17px] tracking-[-0.374px]">{error}</p>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4 }}
      className="max-w-[1068px] mx-auto space-y-8 pb-12"
    >
      {/* Project Header */}
      <div className="bg-white border border-theme-border rounded-[24px] p-8 shadow-product mt-4">
        {editingProject ? (
          <form onSubmit={handleSaveProject} className="space-y-5" id="edit-project-form">
            <div>
              <label className="label">Project Name</label>
              <input
                id="edit-project-name"
                type="text"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="input-field text-[17px] font-semibold"
                required
                autoFocus
              />
            </div>
            <div>
              <label className="label">Description</label>
              <textarea
                id="edit-project-description"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                rows={3}
                className="input-field resize-none"
              />
            </div>
            <div className="flex gap-4 pt-2">
              <button
                type="button"
                onClick={() => setEditingProject(false)}
                className="btn-secondary"
              >
                Cancel
              </button>
              <button
                id="save-project-btn"
                type="submit"
                disabled={editLoading}
                className="btn-primary"
              >
                {editLoading ? <LoadingSpinner size="sm" /> : 'Save Changes'}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div className="flex items-center gap-5">
              <div className="w-14 h-14 rounded-[14px] bg-gray-100 border border-gray-200 flex items-center justify-center flex-shrink-0">
                <FolderOpen className="w-7 h-7 text-theme-primary" />
              </div>
              <div>
                <h1 className="text-[28px] font-semibold text-theme-text tracking-tight leading-tight">
                  {project.name}
                </h1>
                {project.description && (
                  <p className="text-[14px] text-theme-text-secondary mt-1 tracking-[-0.224px]">
                    {project.description}
                  </p>
                )}
                <div className="flex items-center gap-5 mt-3 text-[14px] font-medium text-theme-text-secondary tracking-[-0.224px]">
                  <span className="flex items-center gap-2">
                    <Users className="w-4 h-4" />
                    {members.length} member{members.length !== 1 ? 's' : ''}
                  </span>
                  <span className="flex items-center gap-2">
                    <CheckSquare className="w-4 h-4" />
                    {tasks.length} task{tasks.length !== 1 ? 's' : ''}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
              <button
                onClick={() => setExportModalOpen(true)}
                className="btn-secondary flex-1 md:flex-none justify-center"
              >
                <Download className="w-4 h-4" />
                Export
              </button>

              <button
                onClick={() => setIntegrationsModalOpen(true)}
                className="btn-secondary flex-1 md:flex-none justify-center"
              >
                <Settings2 className="w-4 h-4 text-theme-primary" />
                Integrations
              </button>

              {isAdmin && (
                <>
                  <button
                    id="edit-project-btn"
                    onClick={() => setEditingProject(true)}
                    className="btn-secondary flex-1 md:flex-none justify-center"
                  >
                    <Edit3 className="w-4 h-4" />
                    Edit Settings
                  </button>
                  <button
                    id="delete-project-btn"
                    onClick={handleDeleteProject}
                    className="btn-danger flex-1 md:flex-none justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                    Delete
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-2 bg-white border border-theme-border rounded-[14px] p-1.5 w-max shadow-sm">
        <button
          id="tab-tasks"
          onClick={() => setActiveTab('tasks')}
          className={`flex items-center justify-center gap-2.5 px-6 py-2.5 rounded-[11px] text-[14px] font-medium transition-all duration-200 ${
            activeTab === 'tasks'
              ? 'bg-theme-secondary text-theme-text shadow-product'
              : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-secondary/80'
          }`}
        >
          <CheckSquare className="w-4 h-4" />
          Tasks
        </button>
        <button
          id="tab-members"
          onClick={() => setActiveTab('members')}
          className={`flex items-center justify-center gap-2.5 px-6 py-2.5 rounded-[11px] text-[14px] font-medium transition-all duration-200 ${
            activeTab === 'members'
              ? 'bg-theme-secondary text-theme-text shadow-product'
              : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-secondary/80'
          }`}
        >
          <Users className="w-4 h-4" />
          Members ({members.length})
        </button>
        <button
          id="tab-activity"
          onClick={() => setActiveTab('activity')}
          className={`flex items-center justify-center gap-2.5 px-6 py-2.5 rounded-[11px] text-[14px] font-medium transition-all duration-200 ${
            activeTab === 'activity'
              ? 'bg-theme-secondary text-theme-text shadow-product'
              : 'text-theme-text-secondary hover:text-theme-text hover:bg-theme-secondary/80'
          }`}
        >
          <Activity className="w-4 h-4" />
          Activity
        </button>
      </div>

      {/* Tasks Tab */}
      {activeTab === 'tasks' && (
        <DragDropContext onDragEnd={handleDragEnd}>
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="space-y-6">
            {/* Top Bar with View Mode Toggle & New Task button */}
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center p-1 bg-white border border-theme-border rounded-[12px] shadow-sm">
                <button
                  onClick={() => setViewMode('board')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-[9px] text-[13px] font-medium transition-all duration-200 ${
                    viewMode === 'board'
                      ? 'bg-theme-secondary text-theme-text shadow-sm'
                      : 'text-theme-text-secondary hover:text-theme-text'
                  }`}
                >
                  <KanbanSquare className="w-4 h-4" />
                  Kanban Board
                </button>
                <button
                  onClick={() => setViewMode('list')}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-[9px] text-[13px] font-medium transition-all duration-200 ${
                    viewMode === 'list'
                      ? 'bg-theme-secondary text-theme-text shadow-sm'
                      : 'text-theme-text-secondary hover:text-theme-text'
                  }`}
                >
                  <LayoutList className="w-4 h-4" />
                  List View
                </button>
              </div>

              <button
                id="add-task-btn"
                onClick={() => {
                  setEditingTask(null);
                  setTaskModalOpen(true);
                }}
                className="btn-primary"
              >
                <Plus className="w-4 h-4" />
                New Task
              </button>
            </div>

            {/* Kanban Filter & Saved Views Bar */}
            <KanbanFilterBar
              projectId={id}
              members={members}
              filters={filters}
              setFilters={setFilters}
              sort={sort}
              setSort={setSort}
              onResetFilters={handleResetFilters}
            />

            {/* Task list / board content */}
            {tasksLoading ? (
              <div className="flex justify-center py-24">
                <LoadingSpinner size="md" />
              </div>
            ) : tasks.length === 0 ? (
              <EmptyState
                icon={CheckSquare}
                iconClass="bg-gray-50 text-gray-400"
                title="No tasks match your filters"
                description="Try clearing your filters or create a new task."
                actionLabel="Create Task"
                onAction={() => {
                  setEditingTask(null);
                  setTaskModalOpen(true);
                }}
              />
            ) : viewMode === 'list' ? (
              <div className="grid gap-4">
                {tasks.map((task) => (
                  <TaskCard
                    key={task.id}
                    task={task}
                    isAdmin={isAdmin}
                    onEdit={handleEditTask}
                    onDelete={handleDeleteTask}
                    onClick={isAdmin ? handleEditTask : undefined}
                  />
                ))}
              </div>
            ) : (
              <KanbanBoard
                tasks={tasks}
                isAdmin={isAdmin}
                onEdit={handleEditTask}
                onDelete={handleDeleteTask}
              />
            )}
          </motion.div>
        </DragDropContext>
      )}

      {/* Members Tab */}
      {activeTab === 'members' && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="bg-white border border-theme-border rounded-[24px] p-8 shadow-product"
        >
          <h3 className="text-[21px] font-semibold text-theme-text mb-6 tracking-[-0.374px]">
            Project Members
          </h3>
          <MemberList
            members={members}
            projectId={id}
            isAdmin={isAdmin}
            onMembersChange={(updatedMembers) =>
              setProject((prev) => ({ ...prev, members: updatedMembers }))
            }
          />
        </motion.div>
      )}

      {/* Activity Tab */}
      {activeTab === 'activity' && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          className="bg-white border border-theme-border rounded-[24px] p-8 shadow-product"
        >
          <h3 className="text-[21px] font-semibold text-theme-text mb-6 tracking-[-0.374px]">
            Project Activity
          </h3>
          <ActivityFeed projectId={id} />
        </motion.div>
      )}

      {/* Task Modal */}
      <TaskModal
        isOpen={taskModalOpen}
        onClose={() => {
          setTaskModalOpen(false);
          setEditingTask(null);
        }}
        onSuccess={handleTaskSuccess}
        projectId={id}
        members={members}
        task={editingTask}
      />

      {/* Integrations Modal */}
      <IntegrationsModal
        isOpen={integrationsModalOpen}
        onClose={() => setIntegrationsModalOpen(false)}
        projectId={id}
      />

      {/* Export Modal */}
      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        projectId={id}
        projectName={project?.name}
      />
    </motion.div>
  );
}
