import React from 'react';
import { Link } from 'react-router-dom';
import { Bell, CalendarPlus, Flame, HeartPulse, LogOut } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface NavbarProps {
  unreadCount?: number;
  showBookButton?: boolean;
  liveConnected?: boolean;
  onOpenNotifications?: () => void;
  onStartBooking?: () => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  unreadCount = 0,
  showBookButton = false,
  liveConnected = true,
  onOpenNotifications,
  onStartBooking,
}) => {
  const { user, logout } = useAuth();

  return (
    <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 sticky top-0 z-30">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
        <Link to="/" className="flex items-center gap-3 min-w-0 group">
          <div className="w-10 h-10 rounded-xl bg-teal-700 text-white flex items-center justify-center shadow-sm shrink-0 group-hover:bg-teal-800">
            <HeartPulse className="w-5 h-5" />
          </div>
          <div className="min-w-0 leading-tight">
            <div className="flex items-center gap-2">
              <span className="font-bold text-slate-900 text-lg tracking-tight truncate">Sanjeevani</span>
              {user && liveConnected && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-semibold text-emerald-700 shrink-0">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                  Live
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-500 hidden md:block truncate">
              Predictive OPD Queue &amp; Arrival Timing
            </span>
          </div>
        </Link>

        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
          {user ? (
            <>
              <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-100 border border-slate-200/80 max-w-[200px]">
                <span className="w-5 h-5 rounded-full bg-teal-700 text-white text-[10px] font-bold flex items-center justify-center shrink-0">
                  {user.name.charAt(0).toUpperCase()}
                </span>
                <span className="text-xs font-semibold text-slate-800 truncate">{user.name}</span>
              </div>

              {showBookButton && onStartBooking && (
                <button
                  type="button"
                  onClick={onStartBooking}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 shadow-sm shrink-0"
                >
                  <CalendarPlus className="w-3.5 h-3.5" />
                  <span>Book Appointment</span>
                </button>
              )}

              {(user.role === 'admin' || user.role === 'doctor') && (
                <Link
                  to="/admin/chaos-lab"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 text-emerald-300 border border-slate-700 text-xs font-semibold hover:bg-slate-800 shrink-0"
                >
                  <Flame className="w-3.5 h-3.5 text-emerald-400" />
                  <span>OPD Chaos Lab</span>
                </Link>
              )}

              {onOpenNotifications && (
                <button
                  type="button"
                  onClick={onOpenNotifications}
                  aria-label="Open notifications"
                  className="relative p-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 shadow-xs shrink-0"
                >
                  <Bell className="w-4 h-4" />
                  {unreadCount > 0 && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[19px] h-[19px] px-1 rounded-full bg-teal-700 text-white text-[10px] font-bold flex items-center justify-center ring-2 ring-white">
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
                className="p-2.5 rounded-xl text-slate-500 hover:text-slate-900 hover:bg-slate-100 shrink-0"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="px-3.5 py-2 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Sign in
              </Link>
              <Link
                to="/register"
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-700 text-white hover:bg-teal-800 shadow-sm"
              >
                Register
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
