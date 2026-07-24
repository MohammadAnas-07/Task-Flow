import { useState, useEffect } from 'react';
import { Filter, ArrowUpDown, Bookmark, Save, Trash2, X, Plus, Calendar, Tag, User as UserIcon, Check } from 'lucide-react';
import api from '../api/axios';
import toast from 'react-hot-toast';

export default function KanbanFilterBar({
  projectId,
  members = [],
  filters,
  setFilters,
  sort,
  setSort,
  onResetFilters,
}) {
  const [savedViews, setSavedViews] = useState([]);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const [activeViewId, setActiveViewId] = useState(null);

  const fetchSavedViews = async () => {
    if (!projectId) return;
    try {
      const { data } = await api.get(`/api/projects/${projectId}/saved-views`);
      setSavedViews(data.views || []);
    } catch (err) {
      console.error('Failed to load saved views:', err);
    }
  };

  useEffect(() => {
    fetchSavedViews();
  }, [projectId]);

  const handleSaveView = async (e) => {
    e.preventDefault();
    if (!viewName.trim()) return;

    try {
      const { data } = await api.post(`/api/projects/${projectId}/saved-views`, {
        name: viewName.trim(),
        filters,
        sort,
      });

      toast.success('View saved successfully!');
      setSavedViews((prev) => [data.view, ...prev]);
      setActiveViewId(data.view.id);
      setViewName('');
      setIsSaveModalOpen(false);
    } catch (err) {
      console.error('Failed to save view:', err);
      toast.error('Failed to save view');
    }
  };

  const handleApplySavedView = (view) => {
    setActiveViewId(view.id);
    if (view.filters) setFilters(view.filters);
    if (view.sort) setSort(view.sort);
    toast.success(`Applied view "${view.name}"`);
  };

  const handleDeleteSavedView = async (viewId, e) => {
    e.stopPropagation();
    try {
      await api.delete(`/api/projects/${projectId}/saved-views/${viewId}`);
      setSavedViews((prev) => prev.filter((v) => v.id !== viewId));
      if (activeViewId === viewId) setActiveViewId(null);
      toast.success('Saved view deleted');
    } catch (err) {
      console.error('Failed to delete view:', err);
    }
  };

  const isFilterActive =
    filters.assigneeId ||
    filters.priority ||
    filters.tag ||
    filters.status ||
    filters.dueDateStart ||
    filters.dueDateEnd;

  return (
    <div className="flex flex-wrap items-center justify-between gap-4 bg-white border border-theme-border rounded-[20px] p-4 mb-6 shadow-sm">
      {/* Filters Group */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 text-theme-text font-semibold text-[14px]">
          <Filter className="w-4 h-4 text-theme-primary" />
          <span>Filters:</span>
        </div>

        {/* Assignee Filter */}
        <select
          value={filters.assigneeId || ''}
          onChange={(e) => {
            setActiveViewId(null);
            setFilters((prev) => ({ ...prev, assigneeId: e.target.value }));
          }}
          className="px-3 py-1.5 text-[13px] bg-theme-secondary/60 text-theme-text rounded-[10px] border border-theme-border focus:outline-none focus:ring-2 focus:ring-theme-primary/20"
        >
          <option value="">All Assignees</option>
          {members.map((m) => (
            <option key={m.user.id} value={m.user.id}>
              {m.user.name}
            </option>
          ))}
        </select>

        {/* Priority Filter */}
        <select
          value={filters.priority || ''}
          onChange={(e) => {
            setActiveViewId(null);
            setFilters((prev) => ({ ...prev, priority: e.target.value }));
          }}
          className="px-3 py-1.5 text-[13px] bg-theme-secondary/60 text-theme-text rounded-[10px] border border-theme-border focus:outline-none focus:ring-2 focus:ring-theme-primary/20"
        >
          <option value="">All Priorities</option>
          <option value="LOW">Low Priority</option>
          <option value="MEDIUM">Medium Priority</option>
          <option value="HIGH">High Priority</option>
        </select>

        {/* Status Filter */}
        <select
          value={filters.status || ''}
          onChange={(e) => {
            setActiveViewId(null);
            setFilters((prev) => ({ ...prev, status: e.target.value }));
          }}
          className="px-3 py-1.5 text-[13px] bg-theme-secondary/60 text-theme-text rounded-[10px] border border-theme-border focus:outline-none focus:ring-2 focus:ring-theme-primary/20"
        >
          <option value="">All Statuses</option>
          <option value="TODO">To Do</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="DONE">Done</option>
        </select>

        {/* Tag Input Filter */}
        <div className="relative flex items-center">
          <Tag className="w-3.5 h-3.5 absolute left-2.5 text-gray-400" />
          <input
            type="text"
            placeholder="Filter by tag..."
            value={filters.tag || ''}
            onChange={(e) => {
              setActiveViewId(null);
              setFilters((prev) => ({ ...prev, tag: e.target.value }));
            }}
            className="pl-8 pr-3 py-1.5 text-[13px] bg-theme-secondary/60 text-theme-text rounded-[10px] border border-theme-border focus:outline-none focus:ring-2 focus:ring-theme-primary/20 w-36"
          />
        </div>

        {/* Due Date Range */}
        <div className="flex items-center gap-1.5 bg-theme-secondary/40 px-2.5 py-1 rounded-[10px] border border-theme-border text-[12px]">
          <Calendar className="w-3.5 h-3.5 text-gray-400" />
          <input
            type="date"
            value={filters.dueDateStart || ''}
            onChange={(e) => {
              setActiveViewId(null);
              setFilters((prev) => ({ ...prev, dueDateStart: e.target.value }));
            }}
            className="bg-transparent text-theme-text text-[12px] focus:outline-none"
            title="Start Due Date"
          />
          <span className="text-gray-400">-</span>
          <input
            type="date"
            value={filters.dueDateEnd || ''}
            onChange={(e) => {
              setActiveViewId(null);
              setFilters((prev) => ({ ...prev, dueDateEnd: e.target.value }));
            }}
            className="bg-transparent text-theme-text text-[12px] focus:outline-none"
            title="End Due Date"
          />
        </div>

        {/* Clear Filters Button */}
        {isFilterActive && (
          <button
            onClick={() => {
              setActiveViewId(null);
              onResetFilters();
            }}
            className="flex items-center gap-1 px-2.5 py-1 text-[12px] text-red-500 hover:bg-red-50 rounded-[8px] transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            Clear Filters
          </button>
        )}
      </div>

      {/* Sort & Saved Views Group */}
      <div className="flex items-center gap-3">
        {/* Sort Controls */}
        <div className="flex items-center gap-1.5">
          <ArrowUpDown className="w-4 h-4 text-theme-primary" />
          <select
            value={sort.sortBy || 'updatedAt'}
            onChange={(e) => {
              setActiveViewId(null);
              setSort((prev) => ({ ...prev, sortBy: e.target.value }));
            }}
            className="px-3 py-1.5 text-[13px] bg-theme-secondary/60 text-theme-text rounded-[10px] border border-theme-border focus:outline-none"
          >
            <option value="updatedAt">Recently Updated</option>
            <option value="dueDate">Due Date</option>
            <option value="priority">Priority</option>
            <option value="createdAt">Created Date</option>
            <option value="order">Custom Order</option>
          </select>

          {sort.sortBy !== 'order' && (
            <button
              onClick={() => {
                setActiveViewId(null);
                setSort((prev) => ({
                  ...prev,
                  sortOrder: prev.sortOrder === 'asc' ? 'desc' : 'asc',
                }));
              }}
              className="px-2.5 py-1.5 text-[12px] font-semibold bg-theme-secondary text-theme-text rounded-[10px] border border-theme-border hover:bg-theme-secondary/80"
              title="Toggle sort direction"
            >
              {sort.sortOrder === 'asc' ? '↑ Asc' : '↓ Desc'}
            </button>
          )}
        </div>

        {/* Saved Views Select / Menu */}
        <div className="relative flex items-center gap-2">
          {savedViews.length > 0 && (
            <div className="flex items-center gap-1 bg-purple-50 px-2.5 py-1 rounded-[10px] border border-purple-200">
              <Bookmark className="w-3.5 h-3.5 text-purple-600" />
              <select
                value={activeViewId || ''}
                onChange={(e) => {
                  const selected = savedViews.find((v) => v.id === e.target.value);
                  if (selected) handleApplySavedView(selected);
                }}
                className="bg-transparent text-[13px] font-medium text-purple-900 focus:outline-none cursor-pointer"
              >
                <option value="" disabled>
                  Saved Views ({savedViews.length})
                </option>
                {savedViews.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Save Current View Button */}
          <button
            onClick={() => setIsSaveModalOpen(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-theme-primary text-white font-medium text-[13px] rounded-[10px] shadow-sm hover:bg-theme-primary/90 transition-colors"
          >
            <Save className="w-3.5 h-3.5" />
            Save View
          </button>
        </div>
      </div>

      {/* Save View Modal */}
      {isSaveModalOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-[20px] border border-theme-border p-6 w-full max-w-md shadow-product animate-in fade-in zoom-in duration-150">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-[17px] text-theme-text">Save Custom View</h3>
              <button
                onClick={() => setIsSaveModalOpen(false)}
                className="p-1 text-gray-400 hover:text-gray-600 rounded-full"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-[13px] text-theme-text-secondary mb-4">
              Save your current filter and sort selection as a personal view preset.
            </p>
            <form onSubmit={handleSaveView} className="space-y-4">
              <div>
                <label className="block text-[13px] font-medium text-theme-text mb-1.5">
                  View Name
                </label>
                <input
                  type="text"
                  placeholder="e.g., High Priority Due Soon"
                  value={viewName}
                  onChange={(e) => setViewName(e.target.value)}
                  className="w-full px-3.5 py-2 text-[14px] bg-theme-secondary/50 border border-theme-border rounded-[12px] focus:outline-none focus:ring-2 focus:ring-theme-primary/30"
                  autoFocus
                  required
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsSaveModalOpen(false)}
                  className="px-4 py-2 text-[13px] font-medium text-theme-text-secondary hover:bg-theme-secondary rounded-[10px]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-[13px] font-medium bg-theme-primary text-white rounded-[10px] shadow-sm hover:bg-theme-primary/90"
                >
                  Save View
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
