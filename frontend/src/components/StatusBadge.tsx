import React from 'react';

const HUMAN_LABELS: Record<string, string> = {
  AVAILABLE: 'Available',
  BUSY: 'With patient',
  PAUSED: 'Paused',
  EMERGENCY: 'Emergency',
  COMPLETED: 'Completed',
  WAITING: 'Waiting',
  CHECKED_IN: 'Checked in',
  IN_CONSULTATION: 'With doctor',
  DELAYED: 'Delayed',
  NO_SHOW: 'No-show',
  CANCELLED: 'Cancelled',
  CONFIRMED: 'Confirmed',
};

const STATUS_STYLES: Record<string, string> = {
  AVAILABLE: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  BUSY: 'bg-teal-50 text-teal-800 border-teal-200',
  IN_CONSULTATION: 'bg-teal-50 text-teal-800 border-teal-200',
  PAUSED: 'bg-amber-50 text-amber-800 border-amber-200',
  DELAYED: 'bg-amber-50 text-amber-800 border-amber-200',
  EMERGENCY: 'bg-rose-50 text-rose-700 border-rose-200',
  CHECKED_IN: 'bg-sky-50 text-sky-700 border-sky-200',
  WAITING: 'bg-slate-100 text-slate-700 border-slate-200',
  COMPLETED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  CONFIRMED: 'bg-teal-50 text-teal-700 border-teal-200',
  NO_SHOW: 'bg-slate-100 text-slate-500 border-slate-200',
  CANCELLED: 'bg-rose-50 text-rose-600 border-rose-200',
};

export const StatusBadge: React.FC<{ status?: string }> = ({ status = 'WAITING' }) => {
  const key = status.toUpperCase();
  const classes = STATUS_STYLES[key] || 'bg-slate-100 text-slate-700 border-slate-200';
  const label = HUMAN_LABELS[key] || key.replace(/_/g, ' ');
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${classes}`}>
      {label}
    </span>
  );
};
