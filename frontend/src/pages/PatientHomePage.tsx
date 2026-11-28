import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  Navigation,
  RefreshCw,
  Stethoscope,
} from 'lucide-react';
import { BookingFlow } from '../components/BookingFlow';
import { Navbar } from '../components/Navbar';
import { NotificationDrawer } from '../components/NotificationDrawer';
import { StatusBadge } from '../components/StatusBadge';
import { useAuth } from '../context/AuthContext';
import {
  appointmentsApi,
  directoryApi,
  notificationsApi,
  queueApi,
  travelApi,
} from '../services/api';
import { getSocket } from '../services/socket';
import type { Appointment, AppNotification, Doctor } from '../types';

export const PatientHomePage: React.FC = () => {
  const { user, login } = useAuth();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [selectedApptId, setSelectedApptId] = useState<string>('');
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [showBooking, setShowBooking] = useState(false);
  const [showTravelOptions, setShowTravelOptions] = useState(false);
  const [manualTravelInput, setManualTravelInput] = useState<string>('40');
  const [travelValidationError, setTravelValidationError] = useState('');
  const [showManualForm, setShowManualForm] = useState(false);
  const [locationNotice, setLocationNotice] = useState('');
  const [locationEnabled, setLocationEnabled] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState('');
  const [demoMode, setDemoMode] = useState(true);

  const loadData = useCallback(async () => {
    setApiError('');
    try {
      const [docs, health] = await Promise.all([
        directoryApi.doctors(),
        directoryApi.health().catch(() => null),
      ]);
      setDoctors(docs);
      if (health && typeof health.demo_mode === 'boolean') {
        setDemoMode(health.demo_mode);
      }
      if (health && health.ml && health.ml.model_available === false) {
        setApiError('Duration prediction model is currently unavailable on the server.');
      }

      if (user) {
        const [appts, notifRes] = await Promise.all([
          appointmentsApi.list(),
          notificationsApi.list(),
        ]);
        setAppointments(appts);
        setNotifications(notifRes.notifications || []);
        setUnreadCount(notifRes.unread_count || 0);

        const preferred =
          appts.find((a: Appointment) => a.id === selectedApptId) ||
          appts.find(
            (a: Appointment) =>
              a.queue_entry && !['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.queue_entry.status)
          ) ||
          appts[0];
        if (preferred?.queue_entry?.travel_duration_min) {
          setManualTravelInput(String(preferred.queue_entry.travel_duration_min));
        }
      }
    } catch {
      setApiError('Unable to reach the Sanjeevani server right now. Please try again shortly.');
    } finally {
      setLoading(false);
    }
  }, [user, selectedApptId]);

  useEffect(() => {
    setLoading(true);
    loadData();
    const socket = getSocket();
    const refresh = () => loadData();
    const events = [
      'queue_updated',
      'doctor_status_changed',
      'doctor_paused',
      'doctor_resumed',
      'consultation_started',
      'consultation_completed',
      'notification_created',
    ];
    events.forEach((ev) => socket.on(ev, refresh));
    return () => {
      events.forEach((ev) => socket.off(ev, refresh));
    };
  }, [loadData]);

  const activeAppt =
    appointments.find((a) => a.id === selectedApptId) ||
    appointments.find(
      (a) => a.queue_entry && !['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.queue_entry.status)
    ) ||
    appointments[0];
  const q = activeAppt?.queue_entry;
  const activeDoctor = doctors.find((d) => d.id === activeAppt?.doctor_id);

  const activeAppointments = appointments.filter(
    (a) => a.queue_entry && !['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.queue_entry.status)
  );
  const hasActiveAppointment = activeAppointments.length > 0;
  const isTerminal = !q || ['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(q.status);
  const isWithDoctor = q?.status === 'IN_CONSULTATION';
  const isCheckedIn = q?.status === 'CHECKED_IN';
  const isWaitingTravel = !!q && !isTerminal && !isWithDoctor && !isCheckedIn;
  const isDoctorPaused =
    !!activeDoctor && (activeDoctor.status === 'PAUSED' || activeDoctor.status === 'EMERGENCY');

  const handleOpenDemo = async () => {
    setApiError('');
    setActionBusy(true);
    try {
      await login('patient@sanjeevani.demo', 'Demo@123');
    } catch {
      setApiError('Unable to connect to the demo server.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleUseCurrentLocation = () => {
    if (!activeAppt) return;
    setLocationNotice('');
    setTravelValidationError('');
    if (!navigator.geolocation) {
      setLocationNotice('Location is unavailable in this browser. Please enter your travel time manually.');
      setShowManualForm(true);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const est = await travelApi.estimateFromLocation(
            pos.coords.latitude,
            pos.coords.longitude,
            activeAppt.hospital_id
          );
          setLocationEnabled(true);
          if (est.routing_available && est.travel_duration_min) {
            await appointmentsApi.update(activeAppt.id, {
              travel_duration_min: est.travel_duration_min,
              travel_source: est.travel_source,
            });
            setLocationNotice(est.condition_label);
            setShowManualForm(false);
            await loadData();
          } else {
            setLocationNotice(est.condition_label);
            setShowManualForm(true);
          }
        } catch {
          setLocationNotice('Could not check route distance. Please enter your travel time manually.');
          setShowManualForm(true);
        }
      },
      () => {
        setLocationNotice('Location permission was declined. You can enter your travel time manually below.');
        setShowManualForm(true);
      },
      { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
    );
  };

  const handleSaveManualTravel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAppt) return;
    const mins = Number(manualTravelInput);
    if (!Number.isFinite(mins) || mins < 1 || mins > 240) {
      setTravelValidationError('Please enter a travel time between 1 and 240 minutes.');
      return;
    }
    setTravelValidationError('');
    setActionBusy(true);
    try {
      await appointmentsApi.update(activeAppt.id, {
        travel_duration_min: mins,
        travel_source: 'patient_provided',
      });
      setLocationEnabled(false);
      setLocationNotice('Updated with patient-provided travel time.');
      setShowTravelOptions(false);
      setShowManualForm(false);
      await loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleDisableLocation = () => {
    setLocationEnabled(false);
    setLocationNotice('Location use disabled. Enter your travel time manually anytime.');
    setShowManualForm(true);
  };

  const handleSelectNotification = async (n: AppNotification) => {
    if (!n.is_read) {
      await notificationsApi.markRead(n.id);
    }
    setDrawerOpen(false);
    await loadData();
  };

  const handleCheckIn = async () => {
    if (!q) return;
    setActionBusy(true);
    try {
      await queueApi.checkIn(q.id);
      setShowTravelOptions(false);
      await loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelAppointment = async () => {
    if (!activeAppt) return;
    setActionBusy(true);
    try {
      await appointmentsApi.cancel(activeAppt.id);
      setConfirmingCancel(false);
      setShowTravelOptions(false);
      await loadData();
    } finally {
      setActionBusy(false);
    }
  };

  const travelLabel =
    q?.travel_source === 'routing_service'
      ? 'Normal travel conditions (routing service, no live traffic)'
      : q?.travel_source === 'consented_history'
      ? 'Saved patient commute estimate'
      : 'Patient-provided travel time';

  const patientsAhead = q?.patients_ahead ?? (q?.queue_position ? Math.max(0, q.queue_position - 1) : 0);
  const totalInSession = Math.max(q?.token_number || 1, patientsAhead + 1);
  const progressPct = isWithDoctor
    ? 100
    : Math.max(8, Math.min(95, Math.round(((totalInSession - patientsAhead) / totalInSession) * 100)));

  const journeyStage = isWithDoctor ? 3 : isCheckedIn ? 2 : 1;

  return (
    <>
      <Navbar
        unreadCount={unreadCount}
        showBookButton={!!user && !hasActiveAppointment && !showBooking}
        onOpenNotifications={() => setDrawerOpen(true)}
        onStartBooking={() => setShowBooking(true)}
      />

      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-6 space-y-5">
        {apiError && (
          <div
            role="alert"
            className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-4 flex items-center justify-between gap-3 text-sm"
          >
            <div className="flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{apiError}</span>
            </div>
            <button
              type="button"
              onClick={loadData}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white border border-rose-200 text-xs font-medium text-rose-800 hover:bg-rose-100/50 shrink-0"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Retry
            </button>
          </div>
        )}

        {!user ? (
          <div className="bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 shadow-xs space-y-6">
            <div className="space-y-2.5">
              <span className="inline-block text-[11px] font-semibold uppercase tracking-wider text-teal-800 bg-teal-50 px-2.5 py-1 rounded-full">
                OPD Arrival Assistant
              </span>
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight leading-snug">
                When should I leave home so I don&apos;t spend hours waiting at the hospital?
              </h1>
              <p className="text-sm text-slate-600 leading-relaxed max-w-2xl">
                Sanjeevani estimates how long consultations ahead of you may take, tracks the live clinic queue, and
                tells you when to leave based on your travel time.
              </p>
            </div>

            {/* Clean static illustration of the flow (clearly labelled sample preview) */}
            <div className="grid grid-cols-3 gap-3 bg-slate-50 border border-slate-200/80 rounded-xl p-4 text-center">
              <div>
                <p className="text-[11px] text-slate-500">1. Token &amp; Queue</p>
                <p className="text-sm font-semibold text-slate-900 mt-0.5">Live position</p>
              </div>
              <div className="border-x border-slate-200">
                <p className="text-[11px] text-slate-500">2. Consultation</p>
                <p className="text-sm font-semibold text-slate-900 mt-0.5">Predicted start</p>
              </div>
              <div>
                <p className="text-[11px] text-slate-500">3. Leave Home</p>
                <p className="text-sm font-semibold text-teal-800 mt-0.5">Timed to arrival</p>
              </div>
            </div>

            <div className="flex flex-wrap gap-3">
              {demoMode && (
                <button
                  onClick={handleOpenDemo}
                  disabled={actionBusy}
                  className="px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 shadow-xs transition disabled:opacity-50"
                >
                  {actionBusy ? 'Opening demo...' : "Open Ananya's Demo (Token #10)"}
                </button>
              )}
              <Link
                to="/register"
                className={`px-5 py-2.5 rounded-xl text-sm transition ${
                  demoMode
                    ? 'border border-slate-300 text-slate-800 font-medium hover:bg-slate-50'
                    : 'bg-teal-700 text-white font-semibold hover:bg-teal-800 shadow-xs'
                }`}
              >
                Register &amp; Book Appointment
              </Link>
            </div>
          </div>
        ) : showBooking ? (
          <BookingFlow
            user={user}
            onCancel={() => setShowBooking(false)}
            onSuccess={async () => {
              setShowBooking(false);
              setShowTravelOptions(true);
              await loadData();
            }}
          />
        ) : loading && !activeAppt ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-6 text-sm text-slate-500">
            Loading your appointment...
          </div>
        ) : !activeAppt || !q ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3 shadow-xs">
            <h1 className="text-lg font-semibold text-slate-900">No active OPD appointment</h1>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Book an appointment to receive your token, approximate waiting time, and when to leave home.
            </p>
            <button
              onClick={() => setShowBooking(true)}
              className="px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 shadow-xs"
            >
              Book Appointment
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Switcher if patient has multiple appointments */}
            {appointments.length > 1 && (
              <div className="flex flex-wrap items-center gap-2">
                {appointments.slice(0, 4).map((appt) => (
                  <button
                    key={appt.id}
                    type="button"
                    onClick={() => setSelectedApptId(appt.id)}
                    className={`px-3 py-1 rounded-full text-xs font-medium border transition ${
                      appt.id === activeAppt.id
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    Token #{appt.token_number} • {appt.doctor_name.replace('Dr. ', 'Dr. ')}
                  </button>
                ))}
              </div>
            )}

            {/* E. WHEN TO LEAVE (Hero Card — Only while patient has not yet arrived) */}
            {isWaitingTravel && (
              <section className="bg-white border border-slate-200/90 border-l-4 border-l-teal-700 rounded-2xl overflow-hidden shadow-xs">
                <div className="bg-teal-50/50 px-6 py-4 border-b border-teal-100/80 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-teal-900">
                    Recommended time to leave
                  </span>
                  {!isDoctorPaused && (q.should_leave_now || q.is_late) ? (
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-rose-100 text-rose-800">
                      Leave now
                    </span>
                  ) : !isDoctorPaused &&
                    q.minutes_until_departure !== null &&
                    q.minutes_until_departure !== undefined ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-teal-100/80 text-teal-900">
                      <Clock className="w-3 h-3" />
                      You can leave in approximately {Math.max(1, Math.round(q.minutes_until_departure))} minutes.
                    </span>
                  ) : null}
                </div>

                <div className="p-6 space-y-4">
                  {isDoctorPaused ? (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-950 font-medium">
                      Your doctor is temporarily unavailable. We are updating your estimated time.
                    </div>
                  ) : (
                    <div className="flex items-center gap-3">
                      <div className="w-11 h-11 rounded-xl bg-teal-700 text-white flex items-center justify-center shrink-0">
                        <Navigation className="w-5 h-5" />
                      </div>
                      <div>
                        <p className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">
                          {q.should_leave_now || q.is_late
                            ? 'Leave now'
                            : `Leave around ${q.recommended_departure_ist}`}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          Estimated travel time: <strong className="text-slate-700">{q.travel_duration_min} minutes</strong>{' '}
                          • Arrival buffer: <strong className="text-slate-700">{q.arrival_buffer_min} minutes</strong>
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1">
                    <span>Source: {travelLabel}</span>
                    {!showTravelOptions && (
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setShowTravelOptions(true)}
                          className="inline-flex items-center gap-1 text-teal-700 font-semibold hover:underline"
                        >
                          <MapPin className="w-3.5 h-3.5" /> Use location or update travel time
                        </button>
                        {locationEnabled && (
                          <button
                            type="button"
                            onClick={handleDisableLocation}
                            className="text-slate-500 hover:underline"
                          >
                            Disable location use
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {showTravelOptions && (
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-900">
                          Would you like to use your current location to estimate when to leave?
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowTravelOptions(false)}
                          className="text-xs text-slate-500 hover:text-slate-800"
                        >
                          Close
                        </button>
                      </div>
                      <p className="text-xs text-slate-500 leading-relaxed">
                        Your location is checked once only after you tap below to estimate distance to the hospital. We
                        do not continuously track or store raw coordinates.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={handleUseCurrentLocation}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-teal-700 text-white rounded-lg text-xs font-semibold hover:bg-teal-800"
                        >
                          <MapPin className="w-3.5 h-3.5" /> Use my current location
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowManualForm(true)}
                          className="px-3.5 py-2 bg-white border border-slate-300 text-slate-700 rounded-lg text-xs font-medium hover:bg-slate-100"
                        >
                          Enter travel time manually
                        </button>
                      </div>

                      {locationNotice && <p className="text-xs text-slate-700">{locationNotice}</p>}

                      {showManualForm && (
                        <form onSubmit={handleSaveManualTravel} className="space-y-2 pt-1">
                          <div className="flex flex-wrap items-end gap-2">
                            <div>
                              <label className="block text-xs text-slate-600 mb-1">
                                Patient-provided travel time (minutes)
                              </label>
                              <input
                                type="number"
                                min={1}
                                max={240}
                                value={manualTravelInput}
                                onChange={(e) => {
                                  setManualTravelInput(e.target.value);
                                  setTravelValidationError('');
                                }}
                                className="w-36 px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-sm"
                              />
                            </div>
                            <button
                              type="submit"
                              disabled={actionBusy}
                              className="px-4 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
                            >
                              Save travel time
                            </button>
                          </div>
                          {travelValidationError && (
                            <p className="text-xs text-rose-700">{travelValidationError}</p>
                          )}
                        </form>
                      )}
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* Checked-In Hospital Arrival Confirmation */}
            {isCheckedIn && (
              <section className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-5 flex items-start gap-3 shadow-xs">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold text-emerald-950">You are checked in at the hospital</p>
                  <p className="text-xs text-emerald-800 mt-0.5">
                    {isDoctorPaused
                      ? 'Your doctor is temporarily unavailable. We are updating your estimated time.'
                      : `Please stay near ${activeDoctor?.room || 'the OPD waiting area'}. We will notify you when the doctor is ready.`}
                  </p>
                </div>
              </section>
            )}

            {/* In Consultation Banner */}
            {isWithDoctor && (
              <section className="bg-teal-50 border border-teal-200 rounded-2xl p-5 flex items-center gap-3 shadow-xs">
                <Stethoscope className="w-5 h-5 text-teal-800 shrink-0" />
                <p className="text-sm font-semibold text-teal-950">
                  You are currently with {activeAppt.doctor_name}.
                </p>
              </section>
            )}

            {/* C & D. LIVE QUEUE & APPROXIMATE CONSULTATION TIME (Only while active pre-consultation) */}
            {!isTerminal && !isWithDoctor && (
              <section className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-5">
                <div className="grid grid-cols-3 gap-3 text-center bg-slate-50 rounded-xl p-3.5 border border-slate-100">
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-medium">Your token</p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">#{q.token_number}</p>
                  </div>
                  <div className="border-x border-slate-200">
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-medium">Patients ahead</p>
                    <p className="text-xl font-bold text-slate-900 mt-0.5">{patientsAhead}</p>
                  </div>
                  <div>
                    <p className="text-[11px] uppercase tracking-wide text-slate-500 font-medium">Approx. wait</p>
                    <p className="text-xl font-bold text-teal-800 mt-0.5">
                      {Math.round(q.estimated_wait_minutes ?? 0)} min
                    </p>
                  </div>
                </div>

                <div>
                  <p className="text-base font-semibold text-slate-900">
                    Your consultation may begin around {q.estimated_consultation_start_ist || 'Pending'}.
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    This is an estimate and can change if consultations take longer or the doctor becomes unavailable.
                  </p>
                </div>

                {/* Simple queue progress indicator & 4-stage journey */}
                <div className="space-y-2 pt-1">
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-teal-600 rounded-full transition-all duration-300"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span className={journeyStage >= 1 ? 'text-teal-800 font-medium' : ''}>Confirmed</span>
                    <span className={journeyStage >= 1 ? 'text-teal-800 font-medium' : ''}>Waiting</span>
                    <span className={journeyStage >= 2 ? 'text-teal-800 font-medium' : ''}>Checked in</span>
                    <span className={journeyStage >= 3 ? 'text-teal-800 font-medium' : ''}>With doctor</span>
                  </div>
                </div>
              </section>
            )}

            {/* B. ACTIVE APPOINTMENT CARD */}
            <section className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-base font-semibold text-slate-900">Token #{q.token_number}</h2>
                    <StatusBadge status={q.status} />
                  </div>
                  <p className="text-sm font-medium text-slate-800">{activeAppt.doctor_name}</p>
                  <p className="text-xs text-slate-500">
                    {activeAppt.department_name || activeDoctor?.department_name || 'Outpatient Department'}
                  </p>
                </div>
                <div className="text-right text-xs text-slate-500 space-y-0.5">
                  <p className="font-medium text-slate-700">{activeAppt.appointment_date}</p>
                  <p>{activeAppt.hospital_name || 'Sanjeevani Apex Multispeciality Hospital (Demo)'}</p>
                  <p>{activeAppt.hospital_address || '100 Feet Road, Indiranagar, Bengaluru'}</p>
                </div>
              </div>

              {!isTerminal && !isWithDoctor ? (
                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  {q.status === 'WAITING' ? (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={handleCheckIn}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800 disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" /> I have arrived (Check in)
                    </button>
                  ) : (
                    <span className="text-xs text-emerald-700 font-medium">Checked in at hospital</span>
                  )}

                  {!confirmingCancel ? (
                    <button
                      type="button"
                      onClick={() => setConfirmingCancel(true)}
                      className="px-3.5 py-2 border border-rose-200 text-rose-700 rounded-xl text-xs font-medium hover:bg-rose-50"
                    >
                      Cancel appointment
                    </button>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-slate-600">Cancel this visit?</span>
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={handleCancelAppointment}
                        className="px-3 py-1.5 bg-rose-600 text-white rounded-lg text-xs font-semibold hover:bg-rose-700"
                      >
                        Yes, cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingCancel(false)}
                        className="px-3 py-1.5 border border-slate-200 text-slate-600 rounded-lg text-xs"
                      >
                        Keep
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                isTerminal && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <p className="text-xs text-slate-600">
                      {q.status === 'CANCELLED'
                        ? 'This appointment was cancelled.'
                        : q.status === 'COMPLETED'
                        ? 'This consultation is completed.'
                        : 'This appointment is no longer active.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setShowBooking(true)}
                      className="px-4 py-2 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800"
                    >
                      Book Appointment
                    </button>
                  </div>
                )
              )}
            </section>
          </div>
        )}
      </main>

      <NotificationDrawer
        open={drawerOpen}
        notifications={notifications}
        onClose={() => setDrawerOpen(false)}
        onSelectNotification={handleSelectNotification}
        onMarkAllRead={() => notificationsApi.markAllRead().then(loadData)}
      />
    </>
  );
};
