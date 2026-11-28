import React from 'react';
import { Bell, X } from 'lucide-react';
import type { AppNotification } from '../types';

interface NotificationDrawerProps {
  open: boolean;
  notifications: AppNotification[];
  onClose: () => void;
  onSelectNotification: (notification: AppNotification) => void;
  onMarkAllRead: () => void;
}

export const NotificationDrawer: React.FC<NotificationDrawerProps> = ({
  open,
  notifications,
  onClose,
  onSelectNotification,
  onMarkAllRead,
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/25" role="dialog" aria-label="Notifications">
      <div className="w-full max-w-sm bg-white h-full border-l border-slate-200 flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-teal-700" />
            <h2 className="text-sm font-semibold text-slate-900">Notifications</h2>
          </div>
          <div className="flex items-center gap-3">
            {notifications.some((n) => !n.is_read) && (
              <button onClick={onMarkAllRead} className="text-xs text-teal-700 hover:underline">
                Mark all read
              </button>
            )}
            <button onClick={onClose} aria-label="Close notifications" className="p-1 text-slate-500 hover:text-slate-900">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 p-4">
          {notifications.length === 0 ? (
            <p className="text-sm text-slate-500 py-8 text-center">No notifications yet.</p>
          ) : (
            notifications.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => onSelectNotification(n)}
                className={`w-full text-left py-3 px-2 rounded-lg transition ${
                  n.is_read ? 'opacity-70 hover:bg-slate-50' : 'bg-teal-50/50 hover:bg-teal-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">{n.title}</span>
                  <span className="text-[11px] text-slate-400">
                    {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{n.message}</p>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
