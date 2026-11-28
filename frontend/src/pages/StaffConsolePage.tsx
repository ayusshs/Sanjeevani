import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PauseCircle, PlayCircle, RotateCcw, Shield } from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import { useLiveQueue } from '../hooks/useLiveQueue';
import { directoryApi, doctorActionsApi, queueApi } from '../services/api';

export const StaffConsolePage: React.FC = () => {
  const { user, login } = useAuth();
  const [selectedDoctorId, setSelectedDoctorId] = useState('');
  const { doctors, queue, refresh } = useLiveQueue(selectedDoctorId || undefined);
  const [pauseReason, setPauseReason] = useState('Meeting');
  const [pauseMinutes, setPauseMinutes] = useState(20);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [demoMode, setDemoMode] = useState(false);

  const [email, setEmail] = useState('doctor.kavita@sanjeevani.demo');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');

  useEffect(() => {
    directoryApi
      .health()
      .then((res) => setDemoMode(Boolean(res?.demo_mode)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedDoctorId && doctors.length > 0) {
      setSelectedDoctorId(doctors[0].id);
    }
  }, [doctors, selectedDoctorId]);

  const activeDoctor = doctors.find((d) => d.id === selectedDoctorId);
  const isStaff = user?.role === 'doctor' || user?.role === 'admin';
  const isPaused = activeDoctor?.status === 'PAUSED' || activeDoctor?.status === 'EMERGENCY';
  const hasInConsult = queue.some((q) => q.status === 'IN_CONSULTATION');

  const handleStaffLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    try {
      await login(email, password);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setLoginError(msg || 'Invalid staff credentials');
    }
  };

  const runAction = async (fn: () => Promise<unknown>, text: string) => {
    setBusy(true);
    setMessage('');
    try {
      await fn();
      await refresh();
      setMessage(text);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Navbar />
      <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Staff Queue Console</h1>
            <p className="text-xs text-slate-500">
              Start or complete consultations, pause/resume OPD, and manage patient queue statuses in real time.
            </p>
          </div>
          <Link to="/" className="text-xs text-teal-700 font-semibold hover:underline">
            &larr; Back to Patient Home
          </Link>
        </div>

        {!isStaff ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 max-w-md space-y-4 shadow-xs">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-teal-700" />
              <h2 className="text-sm font-bold text-slate-900">Staff Sign In</h2>
            </div>

            {demoMode && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => login('doctor.kavita@sanjeevani.demo', 'Demo@123')}
                  className="px-3 py-1.5 bg-teal-700 text-white rounded-lg text-xs font-semibold hover:bg-teal-800"
                >
                  Quick Demo: Dr. Kavita
                </button>
                <button
                  type="button"
                  onClick={() => login('admin@sanjeevani.demo', 'Demo@123')}
                  className="px-3 py-1.5 border border-slate-300 text-slate-700 rounded-lg text-xs font-semibold hover:bg-slate-50"
                >
                  Quick Demo: Admin
                </button>
              </div>
            )}

            <form onSubmit={handleStaffLogin} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Staff Email</label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Password</label>
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Enter staff password"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
              </div>
              {loginError && <p className="text-xs text-rose-700">{loginError}</p>}
              <button
                type="submit"
                className="w-full py-2.5 bg-slate-900 text-white rounded-xl text-xs font-semibold hover:bg-slate-800"
              >
                Sign in to Staff Console
              </button>
            </form>
          </div>
        ) : (
          <>
            {message && (
              <div className="bg-teal-50 border border-teal-200 text-teal-900 rounded-xl p-3.5 text-sm font-medium">
                {message}
              </div>
            )}

            {activeDoctor && (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <select
                    value={selectedDoctorId}
                    onChange={(e) => setSelectedDoctorId(e.target.value)}
                    className="w-full sm:w-auto text-sm font-semibold text-slate-900 border border-slate-300 rounded-xl px-3 py-2 bg-white"
                  >
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.department_name})
                      </option>
                    ))}
                  </select>
                  <StatusBadge status={activeDoctor.status} />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {hasInConsult ? (
                    <button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => doctorActionsApi.completeConsultation(activeDoctor.id),
                          'Completed current consultation and recalculated queue.'
                        )
                      }
                      className="px-4 py-2 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800"
                    >
                      Complete consultation
                    </button>
                  ) : (
                    <button
                      disabled={busy || queue.length === 0}
                      onClick={() =>
                        runAction(
                          () => doctorActionsApi.startConsultation(activeDoctor.id),
                          'Started next consultation.'
                        )
                      }
                      className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
                    >
                      Start consultation
                    </button>
                  )}

                  {!isPaused ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        value={pauseReason}
                        onChange={(e) => setPauseReason(e.target.value)}
                        className="px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white"
                      >
                        <option value="Meeting">Meeting</option>
                        <option value="Emergency">Emergency</option>
                        <option value="Break">Break</option>
                      </select>
                      <input
                        type="number"
                        min={5}
                        max={90}
                        value={pauseMinutes}
                        onChange={(e) => setPauseMinutes(Number(e.target.value))}
                        className="w-16 px-2.5 py-2 border border-slate-300 rounded-xl text-xs"
                      />
                      <button
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => doctorActionsApi.pause(activeDoctor.id, pauseReason, pauseMinutes),
                            `Doctor paused (${pauseReason}). Patients notified.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-3.5 py-2 bg-amber-600 text-white rounded-xl text-xs font-semibold hover:bg-amber-700"
                      >
                        <PauseCircle className="w-3.5 h-3.5 shrink-0" /> Pause doctor
                      </button>
                    </div>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => doctorActionsApi.resume(activeDoctor.id),
                          'Doctor resumed. Queue and departure estimates updated.'
                        )
                      }
                      className="inline-flex items-center gap-1 px-3.5 py-2 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800"
                    >
                      <PlayCircle className="w-3.5 h-3.5 shrink-0" /> Resume doctor
                    </button>
                  )}

                  {demoMode && (
                    <button
                      disabled={busy}
                      onClick={() => runAction(() => directoryApi.resetDemo(), 'Demo scenario reset.')}
                      className="inline-flex items-center gap-1 px-3 py-2 border border-slate-300 text-slate-700 rounded-xl text-xs font-medium hover:bg-slate-50 sm:ml-auto"
                    >
                      <RotateCcw className="w-3.5 h-3.5 shrink-0" /> Reset Demo
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-600 uppercase border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3">Token</th>
                      <th className="px-4 py-3">Patient</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Est. Consultation</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {queue.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                          No appointments queued for this doctor today.
                        </td>
                      </tr>
                    ) : (
                      queue.map((q) => (
                        <tr key={q.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-bold whitespace-nowrap">#{q.token_number}</td>
                          <td className="px-4 py-3 font-medium text-slate-900 whitespace-nowrap">
                            {q.patient_name}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <StatusBadge status={q.status} />
                          </td>
                          <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                            {q.estimated_consultation_start_ist || '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {['WAITING', 'CHECKED_IN', 'DELAYED'].includes(q.status) && (
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                {q.status === 'WAITING' && (
                                  <button
                                    onClick={() =>
                                      runAction(() => queueApi.checkIn(q.id), `Token #${q.token_number} checked in.`)
                                    }
                                    className="px-2 py-1 rounded-md border border-teal-200 bg-teal-50 text-xs font-medium text-teal-800 hover:bg-teal-100"
                                  >
                                    Check in
                                  </button>
                                )}
                                <button
                                  onClick={() =>
                                    runAction(
                                      () => queueApi.updateStatus(q.id, 'EMERGENCY'),
                                      `Token #${q.token_number} prioritized as Emergency.`
                                    )
                                  }
                                  className="px-2 py-1 rounded-md border border-rose-200 bg-rose-50 text-xs font-medium text-rose-700 hover:bg-rose-100"
                                >
                                  Emergency
                                </button>
                                <button
                                  onClick={() =>
                                    runAction(
                                      () => queueApi.updateStatus(q.id, 'DELAYED'),
                                      `Token #${q.token_number} marked Delayed.`
                                    )
                                  }
                                  className="px-2 py-1 rounded-md border border-amber-200 bg-amber-50 text-xs font-medium text-amber-800 hover:bg-amber-100"
                                >
                                  Delayed
                                </button>
                                <button
                                  onClick={() =>
                                    runAction(
                                      () => queueApi.updateStatus(q.id, 'NO_SHOW'),
                                      `Token #${q.token_number} marked No-show.`
                                    )
                                  }
                                  className="px-2 py-1 rounded-md border border-slate-200 bg-slate-50 text-xs font-medium text-slate-600 hover:bg-slate-100"
                                >
                                  No-show
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
      </main>
    </>
  );
};
