import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCircle2,
  Clock,
  Cpu,
  Flame,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ServerCrash,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Users,
  Zap,
} from 'lucide-react';
import { chaosApi } from '../services/api';
import { getSocket } from '../services/socket';
import type {
  ChaosComparisonResult,
  ChaosLabState,
  ChaosScenario,
  ChaosSeverity,
  ChaosSimulationMode,
} from '../types/chaos';

const SEVERITY_BADGE: Record<ChaosSeverity, string> = {
  critical: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  high: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  medium: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  low: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
};

const CATEGORY_ORDER: Array<ChaosScenario['category']> = [
  'Doctor Availability',
  'Patient Arrival',
  'Hospital Capacity',
  'Technical Resilience',
];

const PARAM_LABELS: Record<string, { label: string; type: 'number' | 'select'; min?: number; max?: number; options?: string[] }> = {
  duration_min: { label: 'Outage / Pause (min)', type: 'number', min: 5, max: 90 },
  overrun_minutes: { label: 'Overrun (min)', type: 'number', min: 5, max: 60 },
  extra_travel_minutes: { label: 'Extra Commute (min)', type: 'number', min: 5, max: 90 },
  extra_workup_minutes: { label: 'Extra Workup (min)', type: 'number', min: 4, max: 45 },
  surge_count: { label: 'Surge Patients', type: 'number', min: 1, max: 8 },
  delay_minutes: { label: 'Lab Delay (min)', type: 'number', min: 5, max: 60 },
  mode: { label: 'Arrival Mode', type: 'select', options: ['NO_SHOW', 'DELAYED'] },
  reason: { label: 'Pause Reason', type: 'select', options: ['Emergency', 'Meeting', 'Break'] },
};

function makeRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const ChaosLabPanel: React.FC = () => {
  const [state, setState] = useState<ChaosLabState | null>(null);
  const [comparison, setComparison] = useState<ChaosComparisonResult | null>(null);
  const [simMode, setSimMode] = useState<ChaosSimulationMode>('single');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const [paramOverrides, setParamOverrides] = useState<Record<string, Record<string, string | number | boolean>>>({});
  const [selectedMultiIds, setSelectedMultiIds] = useState<string[]>([
    'doctor_suddenly_unavailable',
    'unexpected_traffic_congestion',
  ]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadState = useCallback(async () => {
    try {
      const data: ChaosLabState = await chaosApi.getState();
      setState(data);
      if (data.session?.last_comparison) {
        setComparison(data.session.last_comparison);
      }
      if (!selectedDoctorId && data.doctors.length > 0) {
        setSelectedDoctorId(data.doctors[0].id);
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || 'Failed to load OPD Chaos Lab sandbox state.' });
    }
  }, [selectedDoctorId]);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useEffect(() => {
    const socket = getSocket();
    const onChaosUpdate = () => {
      loadState();
    };
    socket.on('chaos_lab_updated', onChaosUpdate);
    socket.on('chaos_notification_generated', onChaosUpdate);
    socket.on('chaos_queue_updated', onChaosUpdate);
    return () => {
      socket.off('chaos_lab_updated', onChaosUpdate);
      socket.off('chaos_notification_generated', onChaosUpdate);
      socket.off('chaos_queue_updated', onChaosUpdate);
    };
  }, [loadState]);

  const getScenarioParams = (scenario: ChaosScenario): Record<string, string | number | boolean> => {
    return {
      ...scenario.default_params,
      ...(paramOverrides[scenario.id] || {}),
      ...(selectedDoctorId ? { doctor_id: selectedDoctorId } : {}),
    };
  };

  const setScenarioParam = (scenarioId: string, key: string, value: string | number | boolean) => {
    setParamOverrides((prev) => ({
      ...prev,
      [scenarioId]: {
        ...(prev[scenarioId] || {}),
        [key]: value,
      },
    }));
  };

  const handleTriggerSingle = async (scenario: ChaosScenario) => {
    setBusyId(scenario.id);
    setBanner(null);
    try {
      const res = await chaosApi.trigger(scenario.id, getScenarioParams(scenario), makeRequestId(scenario.id));
      setState(res.state);
      setComparison(res.comparison);
      setBanner({
        type: 'ok',
        text: `${scenario.name} executed (${res.comparison.event_id}). ${res.comparison.affected_patients_count} queue item(s) updated.`,
      });
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || `Could not run ${scenario.name}.` });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunMultiple = async () => {
    if (!state || selectedMultiIds.length === 0) return;
    setBusyId('multi');
    setBanner(null);
    try {
      const batch = selectedMultiIds
        .map((sid) => state.scenarios.find((s) => s.id === sid))
        .filter((s): s is ChaosScenario => Boolean(s))
        .map((s) => ({ scenario_id: s.id, params: getScenarioParams(s) }));
      const res = await chaosApi.runMultiple(batch, makeRequestId('multi'));
      setState(res.state);
      setComparison(res.comparison);
      setBanner({
        type: 'ok',
        text: `Executed ${batch.length} concurrent disruptions (${res.comparison.event_id}).`,
      });
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || 'Multiple scenario run failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handlePerfectStorm = async () => {
    setBusyId('perfect_storm');
    setBanner(null);
    try {
      const res = await chaosApi.perfectStorm(makeRequestId('storm'));
      setState(res.state);
      setComparison(res.comparison);
      setBanner({
        type: 'ok',
        text: `Perfect Storm 5-stage sequence completed (${res.comparison.event_id}).`,
      });
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || 'Perfect Storm execution failed.' });
    } finally {
      setBusyId(null);
    }
  };

  const handleLifecycleControl = async (action: 'pause' | 'resume' | 'recover' | 'reset') => {
    setBusyId(action);
    setBanner(null);
    try {
      if (action === 'pause') {
        const res = await chaosApi.pause();
        setState(res.state);
        setBanner({ type: 'ok', text: 'Simulation paused cleanly for metric inspection.' });
      } else if (action === 'resume') {
        const res = await chaosApi.resume();
        setState(res.state);
        setBanner({ type: 'ok', text: 'Simulation resumed cleanly.' });
      } else if (action === 'recover') {
        const res = await chaosApi.recover();
        setState(res.state);
        setComparison(res.comparison);
        setBanner({ type: 'ok', text: 'Hospital recovery executed: doctors restored & queues stabilized.' });
      } else {
        const res = await chaosApi.reset();
        setState(res.state);
        setComparison(null);
        setBanner({ type: 'ok', text: 'Sandbox reset to clean baseline state.' });
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || `Action '${action}' failed.` });
    } finally {
      setBusyId(null);
    }
  };

  const groupedScenarios = useMemo(() => {
    const scenarios = state?.scenarios || [];
    return CATEGORY_ORDER.map((cat) => ({
      category: cat,
      items: scenarios.filter((s) => s.category === cat),
    }));
  }, [state?.scenarios]);

  const activeDisruptionsSet = useMemo(
    () => new Set(state?.session.active_disruptions || []),
    [state?.session.active_disruptions]
  );

  if (!state) {
    return (
      <div className="rounded-2xl bg-[#0B1220] border border-slate-800 p-8 text-center text-slate-300 text-sm">
        Initializing isolated OPD Chaos Lab command center...
      </div>
    );
  }

  const { session, metrics, doctors, queue, notifications, events } = state;
  const isPaused = session.status === 'PAUSED';
  const isDegraded = session.status === 'DEGRADED' || session.outage_mode;

  return (
    <div className="rounded-2xl bg-[#0B1220] text-slate-100 border border-slate-800 shadow-xl overflow-hidden">
      {/* 1. COMMAND CENTER HEADER */}
      <div className="bg-gradient-to-r from-[#0F172A] via-[#0F2426] to-[#0B1220] border-b border-slate-800 px-5 sm:px-6 py-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold tracking-wider uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <ShieldCheck className="w-3.5 h-3.5" /> Isolated Sandbox Active
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase border ${
                  isPaused
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                    : isDegraded
                    ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                    : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                }`}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" />
                Status: {session.status}
              </span>
            </div>
            <h2 className="text-2xl font-extrabold tracking-tight text-white">OPD Chaos Lab</h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Hospital Failure &amp; Resilience Simulator — Real queue, ML duration, and notification stress testing
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {doctors.length > 0 && (
              <select
                aria-label="Target Sandbox Doctor"
                value={selectedDoctorId}
                onChange={(e) => setSelectedDoctorId(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-100"
              >
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    Target: {d.name} ({d.status})
                  </option>
                ))}
              </select>
            )}

            {isPaused ? (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleLifecycleControl('resume')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" /> Resume Simulation
              </button>
            ) : (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleLifecycleControl('pause')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600/90 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Pause className="w-3.5 h-3.5" /> Pause Simulation
              </button>
            )}

            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => handleLifecycleControl('recover')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Recover Disruptions
            </button>

            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => handleLifecycleControl('reset')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset Sandbox
            </button>
          </div>
        </div>

        {/* TELEMETRY STRIP */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
              <Users className="w-3 h-3 text-emerald-400" /> Active Patients
            </p>
            <p className="text-lg font-extrabold text-white mt-0.5">{metrics.active_patients}</p>
            <p className="text-[11px] text-slate-400">{metrics.waiting_patients} waiting</p>
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
              <Stethoscope className="w-3 h-3 text-teal-400" /> Doctor Availability
            </p>
            <p className="text-sm font-bold text-white mt-1 leading-tight">{metrics.doctor_availability}</p>
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
              <AlertOctagon className="w-3 h-3 text-rose-400" /> Active Disruptions
            </p>
            <p className="text-lg font-extrabold text-white mt-0.5">{session.active_disruption_count}</p>
            <p className="text-[11px] text-slate-400">Events logged: {events.length}</p>
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
              <Activity className="w-3 h-3 text-amber-400" /> Queue Status
            </p>
            <p className="text-sm font-bold text-white mt-1">{metrics.queue_status}</p>
            <p className="text-[11px] text-slate-400">Avg wait: {metrics.estimated_waiting_time_min} min</p>
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1">
              <Cpu className="w-3 h-3 text-sky-400" /> Live Prediction
            </p>
            <p className="text-xs font-bold text-slate-100 mt-1 break-words">{metrics.live_prediction_status}</p>
            <p className="text-[11px] text-slate-400">Avg dur: {metrics.predicted_consultation_time_min} min</p>
          </div>

          <div className="rounded-xl bg-emerald-950/50 border border-emerald-800/50 p-3">
            <p className="text-[10px] uppercase tracking-wider text-emerald-300 font-semibold flex items-center gap-1">
              <Bell className="w-3 h-3 text-emerald-400" /> Notification Guard
            </p>
            <p className="text-xs font-bold text-emerald-200 mt-1">Sandbox Isolated</p>
            <p className="text-[11px] text-emerald-300/80">{metrics.notifications_total} sim alerts (0 live)</p>
          </div>
        </div>

        {/* THREE SIMULATION MODES */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="inline-flex flex-wrap rounded-xl bg-slate-900 p-1 border border-slate-800 gap-1">
            {[
              { id: 'single', label: 'A. Single Failure', icon: Zap },
              { id: 'multiple', label: 'B. Multiple Failures', icon: Layers },
              { id: 'perfect_storm', label: 'C. Perfect Storm', icon: Flame },
            ].map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setSimMode(id as ChaosSimulationMode)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  simMode === id
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}
          </div>

          {simMode === 'multiple' && (
            <button
              type="button"
              disabled={busyId !== null || selectedMultiIds.length === 0}
              onClick={handleRunMultiple}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-50"
            >
              <Layers className="w-3.5 h-3.5" />
              {busyId === 'multi'
                ? 'Running Multi-Failure Batch...'
                : `Execute Selected Failures (${selectedMultiIds.length})`}
            </button>
          )}

          {simMode === 'perfect_storm' && (
            <button
              type="button"
              disabled={busyId !== null}
              onClick={handlePerfectStorm}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shadow-sm disabled:opacity-50"
            >
              <Flame className="w-3.5 h-3.5" />
              {busyId === 'perfect_storm' ? 'Running Perfect Storm...' : 'Unleash Perfect Storm (5 Stages)'}
            </button>
          )}
        </div>

        {simMode === 'perfect_storm' && (
          <div className="bg-rose-950/30 border border-rose-500/30 rounded-xl p-3 text-xs text-rose-200 flex flex-wrap items-center gap-2">
            <span className="font-bold uppercase tracking-wider text-rose-300">Sequence:</span>
            <span>1. Patient Surge (+3)</span>
            <ArrowRight className="w-3 h-3" />
            <span>2. Doctor Suddenly Unavailable</span>
            <ArrowRight className="w-3 h-3" />
            <span>3. Traffic Congestion (+25m)</span>
            <ArrowRight className="w-3 h-3" />
            <span>4. Consultation Overrun (+15m)</span>
            <ArrowRight className="w-3 h-3" />
            <span>5. Diagnostic Delay (+12m)</span>
          </div>
        )}
      </div>

      <div className="p-5 sm:p-6 space-y-6">
        {banner && (
          <div
            role="status"
            className={`rounded-xl px-4 py-3 text-xs font-semibold flex items-center gap-2 border ${
              banner.type === 'ok'
                ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-200'
                : 'bg-rose-950/60 border-rose-700/60 text-rose-200'
            }`}
          >
            {banner.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
            <span>{banner.text}</span>
          </div>
        )}

        {/* 2. LIVE RESPONSE BEFORE/AFTER DASHBOARD */}
        {comparison && (
          <section
            aria-label="Live Response Comparison"
            className="rounded-2xl bg-slate-900/80 border border-emerald-500/30 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                  Live Response Dashboard • Event {comparison.event_id}
                </p>
                <h3 className="text-base font-bold text-white">{comparison.scenario_name}</h3>
              </div>
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                {comparison.affected_patients_count} Affected Patient(s)
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              {[
                {
                  label: 'Predicted Consultation Time',
                  before: `${comparison.before.predicted_consultation_time_min} min`,
                  after: `${comparison.after.predicted_consultation_time_min} min`,
                  changed:
                    comparison.before.predicted_consultation_time_min !==
                    comparison.after.predicted_consultation_time_min,
                },
                {
                  label: 'Estimated Waiting Time (Avg)',
                  before: `${comparison.before.estimated_waiting_time_min} min`,
                  after: `${comparison.after.estimated_waiting_time_min} min`,
                  changed:
                    comparison.before.estimated_waiting_time_min !== comparison.after.estimated_waiting_time_min,
                },
                {
                  label: 'Next Patient Arrival ETA',
                  before: comparison.before.patient_arrival_eta_ist,
                  after: comparison.after.patient_arrival_eta_ist,
                  changed: comparison.before.patient_arrival_eta_ist !== comparison.after.patient_arrival_eta_ist,
                },
                {
                  label: 'Recommended Departure Time',
                  before: comparison.before.recommended_departure_ist || '—',
                  after: comparison.after.recommended_departure_ist || '—',
                  changed:
                    comparison.before.recommended_departure_ist !== comparison.after.recommended_departure_ist,
                },
                {
                  label: 'Doctor Availability',
                  before: comparison.before.doctor_availability,
                  after: comparison.after.doctor_availability,
                  changed: comparison.before.doctor_availability !== comparison.after.doctor_availability,
                },
                {
                  label: 'Notification Status',
                  before: `${comparison.before.notifications_total} total`,
                  after: `${comparison.after.notifications_total} total (${comparison.generated_notifications.length} new)`,
                  changed: comparison.generated_notifications.length > 0,
                },
              ].map((m) => (
                <div
                  key={m.label}
                  className={`rounded-xl p-3 border ${
                    m.changed
                      ? 'bg-amber-950/30 border-amber-500/40'
                      : 'bg-slate-950/60 border-slate-800'
                  }`}
                >
                  <p className="text-[11px] text-slate-400 font-medium">{m.label}</p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 font-bold">
                    <span className="text-slate-400">{m.before}</span>
                    <ArrowRight className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span className={m.changed ? 'text-amber-300' : 'text-white'}>{m.after}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3.5 space-y-1.5">
                <p className="font-bold text-slate-200">Why Metrics Changed</p>
                <ul className="space-y-1 text-slate-300 list-disc pl-4">
                  {comparison.why_changed.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>

              <div className="rounded-xl bg-slate-950/70 border border-slate-800 p-3.5 space-y-1.5">
                <p className="font-bold text-slate-200">Execution Layer Attribution</p>
                <div className="space-y-1 text-[11px] text-slate-300">
                  <p>
                    <strong className="text-sky-300">ML Prediction:</strong> {comparison.pipeline_breakdown.ml_prediction}
                  </p>
                  <p>
                    <strong className="text-emerald-300">Rule-Based Queue Engine:</strong>{' '}
                    {comparison.pipeline_breakdown.rule_based_queue_recalculation}
                  </p>
                  <p>
                    <strong className="text-amber-300">Operational Processing:</strong>{' '}
                    {comparison.pipeline_breakdown.operational_event_processing}
                  </p>
                  <p>
                    <strong className="text-teal-300">Notification Delivery:</strong>{' '}
                    {comparison.pipeline_breakdown.notification_delivery}
                  </p>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* 3. GROUPED SCENARIO CATEGORIES */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-300">
              Disruption Scenarios ({state.scenarios.length} Scenarios across 4 Domains)
            </h3>
          </div>

          <div className="space-y-5">
            {groupedScenarios.map((group) => (
              <div key={group.category} className="space-y-2.5">
                <h4 className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> {group.category}
                </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                  {group.items.map((scenario) => {
                    const currentParams = getScenarioParams(scenario);
                    const wasTriggered = activeDisruptionsSet.has(scenario.id);
                    const isChecked = selectedMultiIds.includes(scenario.id);
                    return (
                      <div
                        key={scenario.id}
                        className="rounded-xl bg-slate-900/90 border border-slate-800 hover:border-slate-700 p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-white leading-snug">{scenario.name}</p>
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border shrink-0 ${
                                SEVERITY_BADGE[scenario.severity]
                              }`}
                            >
                              {scenario.severity}
                            </span>
                          </div>
                          <p className="text-xs text-slate-400 leading-relaxed">{scenario.description}</p>
                          <p className="text-[11px] text-emerald-300/90 bg-emerald-950/40 border border-emerald-900/60 rounded-lg px-2.5 py-1.5">
                            <strong>Expected:</strong> {scenario.expected_response}
                          </p>

                          {/* Configurable parameters */}
                          <div className="space-y-1.5 pt-1">
                            {Object.entries(scenario.default_params).map(([key]) => {
                              const cfg = PARAM_LABELS[key];
                              if (!cfg) return null;
                              const val = currentParams[key];
                              return (
                                <label key={key} className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
                                  <span>{cfg.label}</span>
                                  {cfg.type === 'select' && cfg.options ? (
                                    <select
                                      value={String(val)}
                                      onChange={(e) => setScenarioParam(scenario.id, key, e.target.value)}
                                      className="px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white"
                                    >
                                      {cfg.options.map((opt) => (
                                        <option key={opt} value={opt}>
                                          {opt}
                                        </option>
                                      ))}
                                    </select>
                                  ) : (
                                    <input
                                      type="number"
                                      min={cfg.min}
                                      max={cfg.max}
                                      value={Number(val)}
                                      onChange={(e) => setScenarioParam(scenario.id, key, Number(e.target.value))}
                                      className="w-20 px-2 py-1 rounded-lg bg-slate-950 border border-slate-700 text-xs text-white text-right"
                                    />
                                  )}
                                </label>
                              );
                            })}
                          </div>
                        </div>

                        <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2">
                          <span
                            className={`text-[10px] font-semibold uppercase ${
                              wasTriggered ? 'text-amber-300' : 'text-slate-400'
                            }`}
                          >
                            {busyId === scenario.id
                              ? 'Executing...'
                              : wasTriggered
                              ? 'Triggered in Session'
                              : 'Ready'}
                          </span>

                          {simMode === 'multiple' ? (
                            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedMultiIds((prev) => [...prev, scenario.id]);
                                  } else {
                                    setSelectedMultiIds((prev) => prev.filter((x) => x !== scenario.id));
                                  }
                                }}
                                className="rounded border-slate-600 text-emerald-500"
                              />
                              Select
                            </label>
                          ) : (
                            <button
                              type="button"
                              disabled={busyId !== null || isPaused}
                              onClick={() => handleTriggerSingle(scenario)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40"
                            >
                              {scenario.id === 'server_network_failure' ? (
                                <ServerCrash className="w-3.5 h-3.5" />
                              ) : (
                                <Zap className="w-3.5 h-3.5" />
                              )}
                              Trigger
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 4. SIMULATED QUEUE & PATIENT NOTIFICATION PREVIEW */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Simulated OPD Queue ({queue.length} entries)
              </h3>
              <span className="text-[11px] text-slate-400">Driven by Sanjeevani Queue Engine</span>
            </div>
            <div className="overflow-x-auto max-h-80">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                  <tr>
                    <th className="px-3 py-2">Token</th>
                    <th className="px-3 py-2">Patient</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Wait</th>
                    <th className="px-3 py-2">ETA / Leave</th>
                    <th className="px-3 py-2">ML Dur</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80">
                  {queue.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-800/40">
                      <td className="px-3 py-2 font-bold text-white">#{entry.token_number}</td>
                      <td className="px-3 py-2 text-slate-200">{entry.patient_name}</td>
                      <td className="px-3 py-2">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-800 text-slate-200">
                          {entry.status}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-amber-300 font-semibold">
                        {entry.estimated_wait_minutes !== null && entry.estimated_wait_minutes !== undefined
                          ? `${Math.round(entry.estimated_wait_minutes)}m`
                          : '—'}
                      </td>
                      <td className="px-3 py-2 text-slate-300">
                        <div>{entry.estimated_consultation_start_ist || '—'}</div>
                        {entry.recommended_departure_ist && (
                          <div className="text-[10px] text-emerald-400">
                            Leave {entry.recommended_departure_ist}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-slate-300">
                        {Math.round(entry.predicted_duration_min)}m
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
                <Bell className="w-3.5 h-3.5 text-emerald-400" /> Patient Notification Preview
              </h3>
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                Simulated Only
              </span>
            </div>
            <div className="p-3 space-y-2.5 overflow-y-auto max-h-80">
              {notifications.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-8">
                  Trigger a scenario to observe real generated patient notifications here.
                </p>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="rounded-xl bg-slate-950/80 border border-slate-800 p-3 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-white">{n.title}</span>
                      <span className="text-[10px] uppercase font-semibold text-emerald-400">
                        {n.delivery_mode === 'simulated_sandbox_delivery' ? 'Sandbox' : n.type}
                      </span>
                    </div>
                    <p className="text-xs text-slate-300 leading-relaxed">{n.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* 5. EVENT HISTORY & RECOVERY TIMELINE */}
        <section className="rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5 text-sky-400" /> Event History &amp; Recovery Timeline
            </h3>
            <span className="text-[11px] text-slate-400">{events.length} logged event(s)</span>
          </div>
          <div className="divide-y divide-slate-800 max-h-72 overflow-y-auto">
            {events.map((ev) => (
              <div key={ev.event_id} className="p-3.5 flex flex-wrap items-start justify-between gap-3 text-xs">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[11px] font-bold text-emerald-400">{ev.event_id}</span>
                    <span className="font-bold text-white">{ev.scenario_name}</span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${SEVERITY_BADGE[ev.severity] || SEVERITY_BADGE.low}`}>
                      {ev.status}
                    </span>
                  </div>
                  <p className="text-slate-300">{ev.why_changed?.[0]}</p>
                </div>
                <div className="text-right text-[11px] text-slate-400 shrink-0">
                  <p>{new Date(ev.timestamp).toLocaleTimeString()}</p>
                  <p>
                    {ev.affected_patients_count} affected • {ev.notifications_generated} alerts
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
