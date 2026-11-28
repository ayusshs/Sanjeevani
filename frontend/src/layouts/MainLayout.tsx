import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { directoryApi } from '../services/api';

export const MainLayout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [demoMode, setDemoMode] = useState<boolean>(false);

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
      <div className="flex-1 flex flex-col">{children}</div>
      <footer className="border-t border-slate-200 bg-white py-4 px-4 text-center text-xs text-slate-500">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span>
            {demoMode
              ? 'Demo environment — sample patient records'
              : 'Sanjeevani — OPD Queue & Arrival Intelligence'}
          </span>
          <span aria-hidden="true">•</span>
          <Link to="/staff" className="text-slate-500 hover:text-teal-700 underline underline-offset-2">
            {demoMode ? 'Staff demo controls' : 'Staff queue console'}
          </Link>
        </div>
      </footer>
    </div>
  );
};
