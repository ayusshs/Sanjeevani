import React from 'react';
import { Link } from 'react-router-dom';
import { Bell, CalendarPlus, HeartPulse, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface NavbarProps {
  unreadCount?: number;
  showBookButton?: boolean;
  onOpenNotifications?: () => void;
  onStartBooking?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  unreadCount = 0,
  showBookButton = false,
  onOpenNotifications,
  onStartBooking,
}) => {
  const { user, logout } = useAuth();

  return (
    <header className="bg-white/95 backdrop-blur-xs border-b border-slate-200/80 sticky top-0 z-30">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between gap-3">
        <Link to="/" className="flex items-center gap-2.5 group">
          <div className="w-9 h-9 rounded-xl bg-teal-700 text-white flex items-center justify-center shadow-xs group-hover:bg-teal-800 transition-colors">
            <HeartPulse className="w-4 h-4" />
          </div>
          <div className="leading-tight">
            <span className="font-bold text-slate-900 text-lg tracking-tight block">Sanjeevani</span>
            <span className="text-[11px] text-slate-500 hidden sm:block">OPD Arrival Assistant</span>
          </div>
        </Link>

        <div className="flex items-center gap-2.5">
          {user ? (
            <>
              <span className="hidden sm:inline-flex items-center px-2.5 py-1 rounded-full bg-slate-100 text-xs font-medium text-slate-700">
                {user.name}
              </span>

              {showBookButton && onStartBooking && (
                <button
                  type="button"
                  onClick={onStartBooking}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 shadow-xs transition"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  Book Appointment
                </button>
              )}

              {onOpenNotifications && (
                <button
                  type="button"
                  onClick={onOpenNotifications}
                  aria-label="Open notifications"
                  className="relative p-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 transition"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-teal-700 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white">
                      {unreadCount}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={logout}
                aria-label="Sign out"
                title="Sign out"
                className="p-2 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </>
          ) : (
            <Link
              to="/login"
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-700 text-white hover:bg-teal-800 shadow-xs transition"
            >
              Sign in
            </Link>
          )}
        </div>
      </div>
    </header>
  );
};
