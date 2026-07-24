import { useState, useEffect } from 'react';
import { X, Slack, Calendar, Check, Trash2, Shield, Settings2, ExternalLink } from 'lucide-react';
import api from '../api/axios';
import toast from 'react-hot-toast';

export default function IntegrationsModal({ isOpen, onClose, projectId }) {
  const [integrations, setIntegrations] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchIntegrations = async () => {
    if (!projectId) return;
    try {
      const { data } = await api.get(`/api/integrations/projects/${projectId}`);
      setIntegrations(data.integrations || []);
    } catch (err) {
      console.error('Failed to load integrations:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchIntegrations();
    }
  }, [isOpen, projectId]);

  const handleConnectSlack = async () => {
    try {
      const { data } = await api.get(`/api/integrations/slack/authorize?projectId=${projectId}`);
      if (data.url) {
        window.location.href = data.url;
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to initiate Slack authorization');
    }
  };

  const handleConnectGoogleCalendar = async () => {
    try {
      const { data } = await api.get(`/api/integrations/google-calendar/authorize?projectId=${projectId}`);
      if (data.url) {
        window.location.href = data.url;
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to initiate Google Calendar authorization');
    }
  };

  const handleToggleEvent = async (integrationId, eventType, currentEvents = []) => {
    const newEvents = currentEvents.includes(eventType)
      ? currentEvents.filter((e) => e !== eventType)
      : [...currentEvents, eventType];

    try {
      await api.put(`/api/integrations/${integrationId}/events`, { events: newEvents });
      setIntegrations((prev) =>
        prev.map((i) => (i.id === integrationId ? { ...i, events: newEvents } : i))
      );
      toast.success('Updated notification preferences');
    } catch (err) {
      toast.error('Failed to update event preferences');
    }
  };

  const handleDisconnect = async (integrationId) => {
    if (!window.confirm('Disconnect this integration?')) return;
    try {
      await api.delete(`/api/integrations/${integrationId}`);
      setIntegrations((prev) => prev.filter((i) => i.id !== integrationId));
      toast.success('Integration disconnected');
    } catch (err) {
      toast.error('Failed to disconnect integration');
    }
  };

  const slackIntegration = integrations.find((i) => i.type === 'SLACK');
  const googleCalendarIntegration = integrations.find((i) => i.type === 'GOOGLE_CALENDAR');

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm">
      <div className="relative w-full max-w-xl bg-white border border-theme-border rounded-[24px] shadow-product overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-theme-border bg-white">
          <div className="flex items-center gap-2.5">
            <Settings2 className="w-5 h-5 text-theme-primary" />
            <h2 className="text-[20px] font-bold text-theme-text">Project Integrations</h2>
          </div>
          <button onClick={onClose} className="p-1 text-gray-400 hover:text-gray-600 rounded-full">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-6 overflow-y-auto custom-scrollbar">
          <p className="text-[13.5px] text-theme-text-secondary">
            Connect your project with third-party tools to automate team notifications and sync task due dates.
          </p>

          {/* Slack Card */}
          <div className="p-5 border border-theme-border rounded-[18px] bg-theme-secondary/20 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center text-purple-700">
                  <Slack className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-bold text-[16px] text-theme-text">Slack Integration</h3>
                  <p className="text-[12.5px] text-theme-text-secondary">
                    Post real-time project updates to your Slack workspace channel.
                  </p>
                </div>
              </div>

              {slackIntegration ? (
                <button
                  onClick={() => handleDisconnect(slackIntegration.id)}
                  className="px-3 py-1.5 text-[12px] font-medium text-red-500 hover:bg-red-50 rounded-[8px]"
                >
                  Disconnect
                </button>
              ) : (
                <button
                  onClick={handleConnectSlack}
                  className="flex items-center gap-1.5 px-4 py-2 bg-purple-600 hover:bg-purple-700 text-white font-semibold text-[13px] rounded-[10px]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Connect Slack
                </button>
              )}
            </div>

            {slackIntegration && (
              <div className="pt-3 border-t border-theme-border/60 space-y-2">
                <span className="text-[12px] font-semibold text-theme-text uppercase tracking-wider block">
                  Notify channel for events:
                </span>
                <div className="flex flex-wrap gap-3">
                  {[
                    { key: 'TASK_CREATED', label: 'Task Created' },
                    { key: 'TASK_UPDATED', label: 'Status Updates' },
                    { key: 'DEADLINE', label: 'Due Date Warnings' },
                  ].map((evt) => (
                    <label key={evt.key} className="flex items-center gap-2 cursor-pointer text-[13px]">
                      <input
                        type="checkbox"
                        checked={(slackIntegration.events || []).includes(evt.key)}
                        onChange={() => handleToggleEvent(slackIntegration.id, evt.key, slackIntegration.events)}
                        className="rounded text-purple-600 focus:ring-purple-500"
                      />
                      <span>{evt.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Google Calendar Card */}
          <div className="p-5 border border-theme-border rounded-[18px] bg-theme-secondary/20 space-y-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600">
                  <Calendar className="w-6 h-6" />
                </div>
                <div>
                  <h3 className="font-bold text-[16px] text-theme-text">Google Calendar Sync</h3>
                  <p className="text-[12.5px] text-theme-text-secondary">
                    Automatically push task due dates to your Google Calendar.
                  </p>
                </div>
              </div>

              {googleCalendarIntegration ? (
                <button
                  onClick={() => handleDisconnect(googleCalendarIntegration.id)}
                  className="px-3 py-1.5 text-[12px] font-medium text-red-500 hover:bg-red-50 rounded-[8px]"
                >
                  Disconnect
                </button>
              ) : (
                <button
                  onClick={handleConnectGoogleCalendar}
                  className="flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold text-[13px] rounded-[10px]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Sync Calendar
                </button>
              )}
            </div>

            {googleCalendarIntegration && (
              <div className="flex items-center gap-2 text-[13px] text-blue-700 bg-blue-50 px-3 py-2 rounded-[10px]">
                <Check className="w-4 h-4 text-blue-600" />
                <span>Connected! Due dates in this project automatically sync to Google Calendar.</span>
              </div>
            )}
          </div>

          {/* Token Security Badge */}
          <div className="flex items-center gap-2 text-[12px] text-gray-500 pt-2">
            <Shield className="w-4 h-4 text-green-600" />
            <span>OAuth integration tokens are encrypted at rest with AES-256-GCM.</span>
          </div>
        </div>
      </div>
    </div>
  );
}
