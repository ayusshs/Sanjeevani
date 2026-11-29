import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  MapPin,
  Navigation,
  RefreshCw,
  ShieldCheck,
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

const TRAVEL_PRESETS = [15, 30, 40, 60];

export const PatientHomePage: React.FC = () => {
  const { user, login } = useAuth();
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [selectedApptId, setSelectedApptId] = useState<string>('');
  const selectedApptIdRef = useRef<string>('');
  const refreshDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    selectedApptIdRef.current = selectedApptId;
  }, [selectedApptId]);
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
  const [demoMode, setDemoMode] = useState(false);
  const [liveConnected, setLiveConnected] = useState(true);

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
          appointmentsApi.list(true),
          notificationsApi.list(),
        ]);
        setAppointments(appts);
        setNotifications(notifRes.notifications || []);
        setUnreadCount(notifRes.unread_count || 0);

        const preferred =
          appts.find((a: Appointment) => a.id === selectedApptIdRef.current) ||
          appts.find(
            (a: Appointment) =>
              a.queue_entry && !['COMPLETED', 'CANCELLED', 'NO_SHOW'].includes(a.queue_entry.status)
          ) ||
          appts[0];
        if (preferred?.queue_entry?.travel_duration_min) {
          setManualTravelInput(String(preferred.queue_entry.travel_duration_min));
        }
      } else {
        selectedApptIdRef.current = '';
        setSelectedApptId('');
        setAppointments([]);
        setNotifications([]);
        setUnreadCount(0);
        setShowBooking(false);
        setShowTravelOptions(false);
        setConfirmingCancel(false);
      }
    } catch {
      setApiError('Unable to reach the Sanjeevani server right now. Please try again shortly.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    selectedApptIdRef.current = '';
    Promise.resolve().then(() => {
      setSelectedApptId('');
      setAppointments([]);
      setNotifications([]);
      setUnreadCount(0);
      setShowBooking(false);
      setShowTravelOptions(false);
      setConfirmingCancel(false);
    });
  }, [user?.id]);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadData();
    });
    const socket = getSocket();
    const refresh = () => {
      if (refreshDebounceRef.current) window.clearTimeout(refreshDebounceRef.current);
      refreshDebounceRef.current = window.setTimeout(() => {
        void loadData();
      }, 250);
    };
    const onConnect = () => {
      setLiveConnected(true);
      if (user?.id) {
        socket.emit('join_user', { user_id: user.id });
      }
      refresh();
    };
    const onDisconnect = () => setLiveConnected(false);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void loadData();
      }
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    document.addEventListener('visibilitychange', onVisibilityChange);

    const events = [
      'queue_updated',
      'eta_updated',
      'doctor_status_changed',
      'doctor_paused',
      'doctor_resumed',
      'consultation_started',
      'consultation_completed',
      'notification_created',
      'chaos_lab_updated',
    ];
    events.forEach((ev) => socket.on(ev, refresh));

    // Auto-refresh home page every 10s while visible and not inside booking wizard so wait/departure countdowns stay real-time
    const pollInterval = window.setInterval(() => {
      if (!document.hidden) {
        void loadData();
      }
    }, 10000);

    return () => {
      cancelled = true;
      window.clearInterval(pollInterval);
      if (refreshDebounceRef.current) window.clearTimeout(refreshDebounceRef.current);
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      events.forEach((ev) => socket.off(ev, refresh));
    };
  }, [loadData, user?.id]);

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

  const journeyStage = isWithDoctor ? 4 : isCheckedIn ? 3 : 2;

  return (
    <>
      <Navbar
        unreadCount={unreadCount}
        showBookButton={!!user && !hasActiveAppointment && !showBooking}
        liveConnected={liveConnected}
        onOpenNotifications={() => setDrawerOpen(true)}
        onStartBooking={() => setShowBooking(true)}
      />

      {!user ? (
        <div className="flex-1 flex flex-col">
          {/* Full-bleed calm clinical band so zooming out looks expansive and intentional */}
          <section className="bg-gradient-to-b from-teal-50/70 via-white to-slate-50 border-b border-slate-200/80 py-8 sm:py-12">
            <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
              {apiError && (
                <div
                  role="alert"
                  className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-sm shadow-xs"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <AlertCircle className="w-5 h-5 shrink-0" />
                    <span>{apiError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={loadData}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-rose-200 text-xs font-semibold text-rose-800 hover:bg-rose-100/50 shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-stretch">
                <div className="lg:col-span-7 bg-white border border-slate-200/90 rounded-2xl p-6 sm:p-8 shadow-sm flex flex-col justify-between gap-6">
                  <div className="space-y-4">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-800 bg-teal-50 border border-teal-200/80 px-3 py-1 rounded-full">
                      <ShieldCheck className="w-3.5 h-3.5 shrink-0" /> OPD Arrival Intelligence
                    </span>
                    <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-slate-900 tracking-tight leading-snug">
                      When should I leave home so I don&apos;t spend hours waiting at the hospital?
                    </h1>
                    <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-2xl">
                      Sanjeevani estimates consultation lengths using our trained outpatient model, tracks the live
                      doctor queue, and tells you when to leave home based on your travel time.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    {demoMode && (
                      <button
                        onClick={handleOpenDemo}
                        disabled={actionBusy}
                        className="inline-flex items-center gap-2 px-5 py-3 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 shadow-sm disabled:opacity-50"
                      >
                        {actionBusy ? 'Opening demo...' : "Open Ananya's Demo (Token #10)"}
                        <ArrowRight className="w-4 h-4 shrink-0" />
                      </button>
                    )}
                    <Link
                      to="/register"
                      className={`inline-flex items-center gap-2 px-5 py-3 rounded-xl text-sm font-semibold ${
                        demoMode
                          ? 'border border-slate-300 text-slate-800 bg-white hover:bg-slate-50'
                          : 'bg-teal-700 text-white hover:bg-teal-800 shadow-sm'
                      }`}
                    >
                      Register &amp; Book Appointment
                      {!demoMode && <ArrowRight className="w-4 h-4 shrink-0" />}
                    </Link>
                    {!demoMode && (
                      <Link
                        to="/login"
                        className="inline-flex items-center px-5 py-3 rounded-xl text-sm font-semibold border border-slate-300 text-slate-700 bg-white hover:bg-slate-50"
                      >
                        Sign in
                      </Link>
                    )}
                  </div>
                </div>

                {/* Live Clinic Availability Snapshot — stacked rows prevent badge/text collisions at any zoom */}
                <div className="lg:col-span-5 bg-slate-900 text-white rounded-2xl p-6 shadow-sm flex flex-col justify-between gap-5">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-teal-300">
                        Live Clinic Status
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-300">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" /> Real-time
                      </span>
                    </div>
                    <h2 className="text-lg font-bold">Doctors on OPD Duty</h2>
                  </div>

                  <div className="space-y-3">
                    {doctors.length === 0 ? (
                      <p className="text-xs text-slate-400">Loading clinic availability...</p>
                    ) : (
                      doctors.map((d) => (
                        <div
                          key={d.id}
                          className="bg-slate-800/90 border border-slate-700/80 rounded-xl p-4 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-white">{d.name}</p>
                              <p className="text-xs text-slate-300 mt-0.5">{d.department_name}</p>
                            </div>
                            <StatusBadge status={d.status} />
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1 border-t border-slate-700/60">
                            <span>{d.room}</span>
                            <span className="font-medium text-teal-300">{d.waiting_count ?? 0} in queue</span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>

                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Book an OPD visit to receive your live token, estimated waiting time, and departure recommendation.
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* 3-Step Value Cards */}
          <section className="max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-2">
                <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center">
                  <Clock className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">1. Predict Consultation Time</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Estimates each consultation ahead of you using our saved clinical duration model.
                </p>
              </div>
              <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-2">
                <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center">
                  <Navigation className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">2. Time Your Departure</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Subtracts your travel time and 5-minute buffer so you arrive right near your turn.
                </p>
              </div>
              <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-2">
                <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-100 text-teal-700 flex items-center justify-center">
                  <RefreshCw className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">3. Adapt on Doctor Delays</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Automatically recalculates and notifies you if the doctor pauses or consultations run long.
                </p>
              </div>
            </div>
          </section>
        </div>
      ) : (
        <main className="max-w-6xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
          {apiError && (
            <div
              role="alert"
              className="bg-rose-50 border border-rose-200 text-rose-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 text-sm shadow-xs"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <AlertCircle className="w-5 h-5 shrink-0" />
                <span>{apiError}</span>
              </div>
              <button
                type="button"
                onClick={loadData}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-rose-200 text-xs font-semibold text-rose-800 hover:bg-rose-100/50 shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Retry
              </button>
            </div>
          )}

          {showBooking ? (
            <BookingFlow
              user={user}
              onCancel={() => setShowBooking(false)}
              onSuccess={async (created) => {
                if (created?.appointment?.id) {
                  selectedApptIdRef.current = created.appointment.id;
                  setSelectedApptId(created.appointment.id);
                }
                setShowBooking(false);
                setShowTravelOptions(true);
                await loadData();
              }}
            />
          ) : loading && !activeAppt ? (
            <div className="max-w-2xl mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500">
              Loading your appointment details...
            </div>
          ) : !activeAppt || !q ? (
            <div className="max-w-xl mx-auto bg-white border border-slate-200/90 rounded-2xl p-8 sm:p-10 text-center space-y-4 shadow-sm">
              <div className="w-12 h-12 rounded-2xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center mx-auto">
                <CalendarPlus className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h1 className="text-xl font-bold text-slate-900">No active OPD appointment</h1>
                <p className="text-sm text-slate-500 max-w-md mx-auto">
                  Book an OPD consultation to receive your token number, estimated waiting time, and when to leave home.
                </p>
              </div>
              <button
                onClick={() => setShowBooking(true)}
                className="inline-flex items-center gap-2 px-6 py-3 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 shadow-sm"
              >
                <CalendarPlus className="w-4 h-4" /> Book Appointment
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Multi-Appointment Switcher */}
              {appointments.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  {appointments.slice(0, 5).map((appt) => (
                    <button
                      key={appt.id}
                      type="button"
                      onClick={() => setSelectedApptId(appt.id)}
                      className={`px-3.5 py-1.5 rounded-full text-xs font-semibold border transition ${
                        appt.id === activeAppt.id
                          ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      Token #{appt.token_number} • {appt.doctor_name}
                    </button>
                  ))}
                </div>
              )}

              {/* Responsive 2-column grid at desktop, single clean column when zoomed / mobile */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                {/* LEFT COLUMN: Primary Departure & Queue Cards */}
                <div className="lg:col-span-7 space-y-5 min-w-0">
                  {/* E. WHEN TO LEAVE HERO CARD */}
                  {isWaitingTravel && (
                    <section className="rounded-2xl overflow-hidden shadow-sm border border-slate-200/90 bg-white">
                      {isDoctorPaused ? (
                        <div className="bg-amber-50 border-b border-amber-200 px-6 py-5 flex items-start gap-3">
                          <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-bold uppercase tracking-wider text-amber-800">
                              Recommended time to leave
                            </p>
                            <p className="text-base font-bold text-amber-950 mt-1">
                              Your doctor is temporarily unavailable. We are updating your estimated time.
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="bg-gradient-to-br from-teal-800 to-teal-900 text-white px-6 py-6 space-y-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wider text-teal-200">
                              Recommended time to leave
                            </span>
                            {q.should_leave_now || q.is_late ? (
                              <span className="px-3 py-1 rounded-full text-xs font-bold bg-rose-500 text-white shadow-xs shrink-0">
                                Leave now
                              </span>
                            ) : q.minutes_until_departure !== null && q.minutes_until_departure !== undefined ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-white/15 text-white border border-white/20">
                                <Clock className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  You can leave in approximately {Math.max(1, Math.round(q.minutes_until_departure))} minutes.
                                </span>
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-start sm:items-center gap-3.5">
                            <div className="w-12 h-12 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center shrink-0">
                              <Navigation className="w-6 h-6 text-white" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                                {q.should_leave_now || q.is_late
                                  ? 'Leave now'
                                  : `Leave around ${q.recommended_departure_ist}`}
                              </p>
                              <p className="text-xs text-teal-100 mt-1 leading-relaxed">
                                Estimated travel time: <strong>{q.travel_duration_min} minutes</strong> • Arrival
                                buffer: <strong>{q.arrival_buffer_min} minutes</strong>
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      <div className="px-6 py-4 bg-white space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                          <span>Travel source: {travelLabel}</span>
                          {!showTravelOptions && (
                            <div className="flex flex-wrap items-center gap-3">
                              <button
                                type="button"
                                onClick={() => setShowTravelOptions(true)}
                                className="inline-flex items-center gap-1 text-teal-700 font-semibold hover:underline"
                              >
                                <MapPin className="w-3.5 h-3.5 shrink-0" /> Use location or update travel time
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
                                className="text-xs text-slate-500 hover:text-slate-900 shrink-0"
                              >
                                Close
                              </button>
                            </div>
                            <p className="text-xs text-slate-500 leading-relaxed">
                              Your location is checked once only after you tap below to estimate distance to the
                              hospital. We do not continuously track or store raw coordinates.
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={handleUseCurrentLocation}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800 shadow-xs"
                              >
                                <MapPin className="w-3.5 h-3.5 shrink-0" /> Use my current location
                              </button>
                              <button
                                type="button"
                                onClick={() => setShowManualForm(true)}
                                className="px-3.5 py-2 bg-white border border-slate-300 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-100"
                              >
                                Enter travel time manually
                              </button>
                            </div>

                            {locationNotice && (
                              <p className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2">
                                {locationNotice}
                              </p>
                            )}

                            {showManualForm && (
                              <form onSubmit={handleSaveManualTravel} className="space-y-2.5 pt-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] text-slate-500 mr-1">Quick select:</span>
                                  {TRAVEL_PRESETS.map((m) => (
                                    <button
                                      key={m}
                                      type="button"
                                      onClick={() => {
                                        setManualTravelInput(String(m));
                                        setTravelValidationError('');
                                      }}
                                      className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                                        Number(manualTravelInput) === m
                                          ? 'bg-slate-900 text-white border-slate-900'
                                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                                      }`}
                                    >
                                      {m} min
                                    </button>
                                  ))}
                                </div>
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
                                      className="w-36 px-3 py-1.5 bg-white border border-slate-300 rounded-xl text-sm"
                                    />
                                  </div>
                                  <button
                                    type="submit"
                                    disabled={actionBusy}
                                    className="px-4 py-2 bg-slate-900 text-white rounded-xl text-xs font-semibold hover:bg-slate-800 disabled:opacity-50"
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

                  {isCheckedIn && (
                    <section className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 flex items-start gap-3.5 shadow-xs">
                      <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                        <CheckCircle2 className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-emerald-950">You are checked in at the hospital</p>
                        <p className="text-xs text-emerald-800 mt-1 leading-relaxed">
                          {isDoctorPaused
                            ? 'Your doctor is temporarily unavailable. We are updating your estimated time.'
                            : `Please stay near ${activeDoctor?.room || 'the OPD waiting area'}. We will notify you as soon as ${activeAppt.doctor_name} calls your token.`}
                        </p>
                      </div>
                    </section>
                  )}

                  {isWithDoctor && (
                    <section className="bg-teal-900 text-white rounded-2xl p-6 flex items-center gap-4 shadow-sm">
                      <div className="w-11 h-11 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                        <Stethoscope className="w-6 h-6 text-teal-200" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold uppercase tracking-wider text-teal-200">
                          Consultation Active
                        </p>
                        <p className="text-base font-bold mt-0.5">
                          You are currently with {activeAppt.doctor_name}.
                        </p>
                      </div>
                    </section>
                  )}

                  {/* C & D. LIVE QUEUE & APPROXIMATE CONSULTATION TIME */}
                  {!isTerminal && !isWithDoctor && (
                    <section className="bg-white border border-slate-200/90 rounded-2xl p-5 sm:p-6 shadow-xs space-y-5">
                      {/* Separate stat tiles so they stack cleanly on zoom without overlapping dividers */}
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 text-center">
                          <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">Your token</p>
                          <p className="text-2xl font-extrabold text-slate-900 mt-0.5 whitespace-nowrap">
                            #{q.token_number}
                          </p>
                        </div>
                        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5 text-center">
                          <p className="text-[11px] uppercase tracking-wide text-slate-500 font-semibold">
                            Patients ahead
                          </p>
                          <p className="text-2xl font-extrabold text-slate-900 mt-0.5 whitespace-nowrap">
                            {patientsAhead}
                          </p>
                        </div>
                        <div className="bg-teal-50/60 border border-teal-200/80 rounded-xl p-3.5 text-center">
                          <p className="text-[11px] uppercase tracking-wide text-teal-800 font-semibold">
                            Approx. wait
                          </p>
                          <p className="text-2xl font-extrabold text-teal-800 mt-0.5 whitespace-nowrap">
                            {Math.round(q.estimated_wait_minutes ?? 0)} min
                          </p>
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-base font-bold text-slate-900">
                            Your consultation may begin around {q.estimated_consultation_start_ist || 'Pending'}.
                          </p>
                          {q.eta_lower_start_ist && q.eta_upper_start_ist && (
                            <span className="text-xs text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full shrink-0">
                              Window: {q.eta_lower_start_ist} – {q.eta_upper_start_ist}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-700 pt-0.5">
                          <span className="font-medium">
                            Estimated consultation duration:{' '}
                            <strong>{Math.round(q.predicted_duration_min)} minutes</strong>
                          </span>
                          {q.prediction_label && (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 text-[11px]">
                              {q.prediction_label}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 leading-relaxed">
                          This is an estimate and can change if consultations take longer or the doctor becomes
                          unavailable.
                        </p>
                      </div>

                      {/* Progress Bar + Clean 2x2 / 4-col Stepper */}
                      <div className="space-y-3 pt-1">
                        <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-teal-600 rounded-full transition-all duration-500"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                          <span
                            className={`px-2 py-1 rounded-md text-center ${
                              journeyStage >= 1 ? 'bg-teal-50 text-teal-800 font-semibold' : 'text-slate-400'
                            }`}
                          >
                            1. Confirmed
                          </span>
                          <span
                            className={`px-2 py-1 rounded-md text-center ${
                              journeyStage >= 2 ? 'bg-teal-50 text-teal-800 font-semibold' : 'text-slate-400'
                            }`}
                          >
                            2. Waiting
                          </span>
                          <span
                            className={`px-2 py-1 rounded-md text-center ${
                              journeyStage >= 3 ? 'bg-teal-50 text-teal-800 font-semibold' : 'text-slate-400'
                            }`}
                          >
                            3. Checked in
                          </span>
                          <span
                            className={`px-2 py-1 rounded-md text-center ${
                              journeyStage >= 4 ? 'bg-teal-50 text-teal-800 font-semibold' : 'text-slate-400'
                            }`}
                          >
                            4. With doctor
                          </span>
                        </div>
                      </div>
                    </section>
                  )}
                </div>

                {/* RIGHT COLUMN: Active Appointment Card & Actions */}
                <div className="lg:col-span-5 space-y-5 min-w-0">
                  <section className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-xs space-y-5">
                    <div className="flex flex-col sm:flex-row lg:flex-col sm:items-start sm:justify-between gap-3 pb-4 border-b border-slate-100">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-lg font-bold text-slate-900">Token #{q.token_number}</h2>
                          <StatusBadge status={q.status} />
                        </div>
                        <p className="text-sm font-semibold text-slate-800">{activeAppt.doctor_name}</p>
                        <p className="text-xs text-slate-500">
                          {activeAppt.department_name || activeDoctor?.department_name || 'Outpatient Department'}
                        </p>
                      </div>

                      <div className="text-xs text-slate-500 space-y-1 sm:text-right lg:text-left">
                        <p className="font-semibold text-slate-800">{activeAppt.appointment_date}</p>
                        <p>{activeAppt.hospital_name || 'Sanjeevani Outpatient Clinic'}</p>
                        <p>{activeAppt.hospital_address || '100 Feet Road, Indiranagar, Bengaluru'}</p>
                      </div>
                    </div>

                    {(activeAppt.confirmed_symptom_text || q.confirmed_symptom_text) && (
                      <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3 space-y-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Your shared symptoms
                        </p>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          {activeAppt.confirmed_symptom_text || q.confirmed_symptom_text}
                        </p>
                      </div>
                    )}

                    {!isTerminal && !isWithDoctor ? (
                      <div className="flex flex-col gap-2.5">
                        {q.status === 'WAITING' ? (
                          <button
                            type="button"
                            disabled={actionBusy}
                            onClick={handleCheckIn}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800 shadow-xs disabled:opacity-50"
                          >
                            <Check className="w-3.5 h-3.5 shrink-0" /> I have arrived (Check in)
                          </button>
                        ) : (
                          <div className="text-center py-2 px-3 rounded-xl bg-emerald-50 text-xs text-emerald-800 font-semibold border border-emerald-200">
                            Checked in at hospital
                          </div>
                        )}

                        {!confirmingCancel ? (
                          <button
                            type="button"
                            onClick={() => setConfirmingCancel(true)}
                            className="w-full px-4 py-2.5 border border-rose-200 text-rose-700 rounded-xl text-xs font-semibold hover:bg-rose-50"
                          >
                            Cancel appointment
                          </button>
                        ) : (
                          <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium text-rose-900">Cancel this visit?</span>
                            <div className="flex items-center gap-2">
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
                                className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 rounded-lg text-xs font-medium"
                              >
                                Keep
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      isTerminal && (
                        <div className="space-y-3">
                          <p className="text-xs text-slate-600">
                            {q.status === 'CANCELLED'
                              ? 'This appointment was cancelled.'
                              : q.status === 'COMPLETED'
                              ? `This consultation is completed${
                                  q.actual_duration_min ? ` (${q.actual_duration_min} min)` : ''
                                }.`
                              : 'This appointment is no longer active.'}
                          </p>
                          <button
                            type="button"
                            onClick={() => setShowBooking(true)}
                            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 bg-teal-700 text-white rounded-xl text-xs font-semibold hover:bg-teal-800 shadow-xs"
                          >
                            <CalendarPlus className="w-3.5 h-3.5 shrink-0" /> Book Appointment
                          </button>
                        </div>
                      )
                    )}
                  </section>
                </div>
              </div>
            </div>
          )}
        </main>
      )}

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
