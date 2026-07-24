import { useState } from 'react';
import { X, FileText, Download, FileSpreadsheet, CheckCircle2, Clock } from 'lucide-react';
import api from '../api/axios';
import toast from 'react-hot-toast';
import LoadingSpinner from './LoadingSpinner';

export default function ExportModal({ isOpen, onClose, projectId, projectName }) {
  const [format, setFormat] = useState('CSV'); // 'CSV' | 'PDF'
  const [loading, setLoading] = useState(false);
  const [activeJob, setActiveJob] = useState(null);

  const handleStartExport = async () => {
    if (!projectId) return;
    setLoading(true);

    try {
      const { data } = await api.post(`/api/exports/projects/${projectId}`, { format });
      setActiveJob(data.job);
      toast.success(data.message || 'Export job started in background');
    } catch (err) {
      console.error('Failed to trigger export:', err);
      toast.error('Failed to start export job');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className="relative w-full max-w-md bg-white border border-theme-border rounded-[24px] shadow-product overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-theme-border bg-white">
          <div className="flex items-center gap-2.5">
            <Download className="w-5 h-5 text-theme-primary" />
            <h2 className="text-[19px] font-bold text-theme-text">Export Project Data</h2>
          </div>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 rounded-full">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-5">
          <p className="text-[13.5px] text-theme-text-secondary">
            Export tasks and analytics for <strong className="text-theme-text">{projectName}</strong> as a file. Exports run as non-blocking background jobs.
          </p>

          {/* Format Selection */}
          <div className="grid grid-cols-2 gap-4">
            <button
              type="button"
              onClick={() => setFormat('CSV')}
              className={`p-4 border rounded-[16px] text-left transition-all flex flex-col gap-2 ${
                format === 'CSV'
                  ? 'border-theme-primary bg-theme-primary/5 ring-2 ring-theme-primary/20'
                  : 'border-theme-border bg-white hover:bg-theme-secondary/40'
              }`}
            >
              <FileSpreadsheet className={`w-6 h-6 ${format === 'CSV' ? 'text-theme-primary' : 'text-gray-400'}`} />
              <div>
                <h4 className="font-bold text-[14px] text-theme-text">CSV Data Export</h4>
                <p className="text-[11.5px] text-gray-500 mt-0.5">Raw tasks, tags, priority, assignee fields.</p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setFormat('PDF')}
              className={`p-4 border rounded-[16px] text-left transition-all flex flex-col gap-2 ${
                format === 'PDF'
                  ? 'border-theme-primary bg-theme-primary/5 ring-2 ring-theme-primary/20'
                  : 'border-theme-border bg-white hover:bg-theme-secondary/40'
              }`}
            >
              <FileText className={`w-6 h-6 ${format === 'PDF' ? 'text-theme-primary' : 'text-gray-400'}`} />
              <div>
                <h4 className="font-bold text-[14px] text-theme-text">PDF Summary Report</h4>
                <p className="text-[11.5px] text-gray-500 mt-0.5">Formatted report with task breakdown.</p>
              </div>
            </button>
          </div>

          {/* Active Job Status */}
          {activeJob && (
            <div className="p-3.5 bg-blue-50 border border-blue-200 rounded-[14px] text-[13px] flex items-center justify-between text-blue-900">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-600 animate-spin" />
                <span>Job initiated! Check notifications when ready.</span>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="btn-secondary flex-1 justify-center"
            >
              Close
            </button>
            <button
              type="button"
              onClick={handleStartExport}
              disabled={loading}
              className="btn-primary flex-1 justify-center"
            >
              {loading ? <LoadingSpinner size="sm" /> : `Export as ${format}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
