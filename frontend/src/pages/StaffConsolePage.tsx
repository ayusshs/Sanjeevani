import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PauseCircle, PlayCircle, RotateCcw } from 'lucide-react';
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

  useEffect(() => {
    if (!selectedDoctorId && doctors.length > 0) {
      setSelectedDoctorId(doctors[0].id);
    }
  }, [doctors, selectedDoctorId]);

  const activeDoctor = doctors.find((d) => d.id === selectedDoctorId);
  const isStaff = user?.role === 'doctor' || user?.role === 'admin';
  const isPaused = activeDoctor?.status === 'PAUSED' || activeDoctor?.status === 'EMERGENCY';
  const hasInConsult = queue.some((q) => q.status === 'IN_CONSULTATION');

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
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Staff Queue Controls (Demo)</h1>
            <p className="text-xs text-slate-500">
              Use this screen during a live demo to pause, resume, or complete consultations while watching Patient Home update.
            </p>
          </div>
          <Link to="/" className="text-xs text-teal-700 font-medium hover:underline">
            &larr; Back to Patient Home
          </Link>
        </div>

        {!isStaff ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
            <p className="text-sm text-slate-700">Sign in as demo doctor or admin to control the queue.</p>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => login('doctor.kavita@sanjeevani.demo', 'Demo@123')}
                className="px-4 py-2 bg-teal-700 text-white rounded-lg text-xs font-medium hover:bg-teal-800"
              >
                Sign in as Dr. Kavita (Doctor)
              </button>
              <button
                onClick={() => login('admin@sanjeevani.demo', 'Demo@123')}
                className="px-4 py-2 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium hover:bg-slate-50"
              >
                Sign in as Admin
              </button>
            </div>
          </div>
        ) : (
          <>
            {message && (
              <div className="bg-teal-50 border border-teal-200 text-teal-900 rounded-lg p-3 text-sm">{message}</div>
            )}

            {activeDoctor && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <select
                      value={selectedDoctorId}
                      onChange={(e) => setSelectedDoctorId(e.target.value)}
                      className="text-sm font-semibold text-slate-900 border border-slate-300 rounded-lg px-3 py-1.5"
                    >
                      {doctors.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.department_name})
                        </option>
                      ))}
                    </select>
                  </div>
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
                      className="px-3.5 py-2 bg-teal-700 text-white rounded-lg text-xs font-medium hover:bg-teal-800"
                    >
                      Complete consultation
                    </button>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => doctorActionsApi.startConsultation(activeDoctor.id),
                          'Started next consultation.'
                        )
                      }
                      className="px-3.5 py-2 bg-slate-900 text-white rounded-lg text-xs font-medium hover:bg-slate-800"
                    >
                      Start consultation
                    </button>
                  )}

                  {!isPaused ? (
                    <>
                      <select
                        value={pauseReason}
                        onChange={(e) => setPauseReason(e.target.value)}
                        className="px-2.5 py-2 border border-slate-300 rounded-lg text-xs"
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
                        className="w-16 px-2 py-2 border border-slate-300 rounded-lg text-xs"
                      />
                      <button
                        disabled={busy}
                        onClick={() =>
                          runAction(
                            () => doctorActionsApi.pause(activeDoctor.id, pauseReason, pauseMinutes),
                            `Doctor paused (${pauseReason}). Patients notified.`
                          )
                        }
                        className="inline-flex items-center gap-1 px-3 py-2 bg-amber-600 text-white rounded-lg text-xs font-medium hover:bg-amber-700"
                      >
                        <PauseCircle className="w-3.5 h-3.5" /> Pause doctor
                      </button>
                    </>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => doctorActionsApi.resume(activeDoctor.id),
                          'Doctor resumed. Queue and departure estimates updated.'
                        )
                      }
                      className="inline-flex items-center gap-1 px-3.5 py-2 bg-teal-700 text-white rounded-lg text-xs font-medium hover:bg-teal-800"
                    >
                      <PlayCircle className="w-3.5 h-3.5" /> Resume doctor
                    </button>
                  )}

                  <button
                    disabled={busy}
                    onClick={() => runAction(() => directoryApi.resetDemo(), 'Demo scenario reset.')}
                    className="inline-flex items-center gap-1 px-3 py-2 border border-slate-300 text-slate-700 rounded-lg text-xs font-medium hover:bg-slate-50 ml-auto"
                  >
                    <RotateCcw className="w-3.5 h-3.5" /> Reset Demo
                  </button>
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-sm text-left">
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
                  {queue.map((q) => (
                    <tr key={q.id}>
                      <td className="px-4 py-2.5 font-semibold">#{q.token_number}</td>
                      <td className="px-4 py-2.5">{q.patient_name}</td>
                      <td className="px-4 py-2.5">
                        <StatusBadge status={q.status} />
                      </td>
                      <td className="px-4 py-2.5">{q.estimated_consultation_start_ist || '—'}</td>
                      <td className="px-4 py-2.5 text-right space-x-2">
                        {['WAITING', 'CHECKED_IN', 'DELAYED'].includes(q.status) && (
                          <>
                            {q.status === 'WAITING' && (
                              <button
                                onClick={() =>
                                  runAction(
                                    () => queueApi.checkIn(q.id),
                                    `Token #${q.token_number} checked in.`
                                  )
                                }
                                className="text-xs text-teal-700 hover:underline"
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
                              className="text-xs text-rose-700 hover:underline"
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
                              className="text-xs text-amber-700 hover:underline"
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
                              className="text-xs text-slate-500 hover:underline"
                            >
                              No-show
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </>
  );
};
