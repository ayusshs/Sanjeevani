import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { directoryApi } from '../services/api';

export const MainLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [demoMode, setDemoMode] = useState<boolean>(true);

  useEffect(() => {
    directoryApi
      .health()
      .then((res) => {
        if (typeof res?.demo_mode === 'boolean') {
          setDemoMode(res.demo_mode);
        }
      })
      .catch(() => {});
  }, []);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <div className="flex-1">{children}</div>
      <footer className="border-t border-slate-200 bg-white py-3 px-4 text-center text-xs text-slate-500 flex flex-wrap items-center justify-center gap-3">
        <span>
          {demoMode
            ? 'Demo environment — sample patient records'
            : 'Sanjeevani OPD Arrival Intelligence'}
        </span>
        <span>•</span>
        <Link to="/staff" className="text-slate-400 hover:text-slate-600 underline">
          {demoMode ? 'Staff demo controls' : 'Staff queue console'}
        </Link>
      </footer>
    </div>
  );
};
