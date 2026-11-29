import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Flame,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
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

const SEVERITY_DOT: Record<ChaosSeverity, string> = {
  critical: 'bg-rose-500',
  high: 'bg-amber-400',
  medium: 'bg-sky-400',
  low: 'bg-emerald-400',
};

const SEVERITY_PILL: Record<ChaosSeverity, string> = {
  critical: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  high: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  medium: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  low: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
};

const CATEGORY_ORDER: Array<ChaosScenario['category']> = [
  'Doctor Availability',
  'Patient Arrival',
  'Hospital Capacity',
  'Technical Resilience',
];

const PARAM_LABELS: Record<
  string,
  { label: string; type: 'number' | 'select'; min?: number; max?: number; options?: string[] }
> = {
  duration_min: { label: 'Duration (min)', type: 'number', min: 5, max: 90 },
  overrun_minutes: { label: 'Overrun (min)', type: 'number', min: 5, max: 60 },
  extra_travel_minutes: { label: 'Traffic Delay (min)', type: 'number', min: 5, max: 90 },
  extra_workup_minutes: { label: 'Extra Workup (min)', type: 'number', min: 4, max: 45 },
  surge_count: { label: 'Surge Patients', type: 'number', min: 1, max: 8 },
  delay_minutes: { label: 'Lab Delay (min)', type: 'number', min: 5, max: 60 },
  mode: { label: 'Arrival Mode', type: 'select', options: ['NO_SHOW', 'DELAYED'] },
  reason: { label: 'Reason', type: 'select', options: ['Emergency', 'Meeting', 'Break'] },
};

function makeRequestId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export const ChaosLabPanel: React.FC = () => {
  const [state, setState] = useState<ChaosLabState | null>(null);
  const [comparison, setComparison] = useState<ChaosComparisonResult | null>(null);
  const [simMode, setSimMode] = useState<ChaosSimulationMode>('single');
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const selectedDoctorIdRef = useRef<string>('');
  const socketDebounceRef = useRef<number | null>(null);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('doctor_suddenly_unavailable');
  const [paramOverrides, setParamOverrides] = useState<
    Record<string, Record<string, string | number | boolean>>
  >({});
  const [selectedMultiIds, setSelectedMultiIds] = useState<string[]>([
    'doctor_suddenly_unavailable',
    'unexpected_traffic_congestion',
  ]);
  const [viewTab, setViewTab] = useState<'queue' | 'timeline'>('queue');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    selectedDoctorIdRef.current = selectedDoctorId;
  }, [selectedDoctorId]);

  const loadState = useCallback(async () => {
    try {
      const data: ChaosLabState = await chaosApi.getState();
      setState(data);
      if (data.session?.last_comparison) {
        setComparison(data.session.last_comparison);
      }
      if (!selectedDoctorIdRef.current && data.doctors.length > 0) {
        selectedDoctorIdRef.current = data.doctors[0].id;
        setSelectedDoctorId(data.doctors[0].id);
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setBanner({ type: 'err', text: msg || 'Failed to load OPD Chaos Lab sandbox state.' });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadState();
    });
    return () => {
      cancelled = true;
    };
  }, [loadState]);

  useEffect(() => {
    const socket = getSocket();
    const onChaosUpdate = () => {
      if (socketDebounceRef.current) window.clearTimeout(socketDebounceRef.current);
      socketDebounceRef.current = window.setTimeout(() => {
        void loadState();
      }, 250);
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void loadState();
      }
    };
    const events = [
      'chaos_lab_updated',
      'chaos_queue_updated',
      'queue_updated',
      'eta_updated',
      'doctor_status_changed',
      'doctor_paused',
      'doctor_resumed',
      'consultation_started',
      'consultation_completed',
      'connect',
    ];
    events.forEach((ev) => socket.on(ev, onChaosUpdate));
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      events.forEach((ev) => socket.off(ev, onChaosUpdate));
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (socketDebounceRef.current) window.clearTimeout(socketDebounceRef.current);
    };
  }, [loadState]);

  const getScenarioParams = (scenario: ChaosScenario): Record<string, string | number | boolean> => ({
    ...scenario.default_params,
    ...(paramOverrides[scenario.id] || {}),
    ...(selectedDoctorId ? { doctor_id: selectedDoctorId } : {}),
  });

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
        text: `${scenario.name} simulated — ${res.comparison.affected_patients_count} queue item(s) recalculated.`,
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
        text: `Ran ${batch.length} disruptions together — ${res.comparison.affected_patients_count} patient(s) updated.`,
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
        text: `Perfect Storm completed (${res.comparison.affected_patients_count} patient(s) updated).`,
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
        setBanner({ type: 'ok', text: 'Simulation paused.' });
      } else if (action === 'resume') {
        const res = await chaosApi.resume();
        setState(res.state);
        setBanner({ type: 'ok', text: 'Simulation resumed.' });
      } else if (action === 'recover') {
        const res = await chaosApi.recover();
        setState(res.state);
        setComparison(res.comparison);
        setBanner({ type: 'ok', text: 'Doctors restored and OPD queue stabilized.' });
      } else {
        const res = await chaosApi.reset();
        setState(res.state);
        setComparison(null);
        setBanner({ type: 'ok', text: 'Clinic queue & Chaos baseline reset cleanly.' });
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

  const activeScenario = useMemo(() => {
    const list = state?.scenarios || [];
    return list.find((s) => s.id === selectedScenarioId) || list[0] || null;
  }, [state?.scenarios, selectedScenarioId]);

  if (!state) {
    return (
      <div className="rounded-2xl bg-[#0B1220] border border-slate-800 p-8 text-center text-slate-300 text-sm">
        Loading OPD Chaos Lab...
      </div>
    );
  }

  const { session, metrics, doctors, queue, events } = state;
  const isPaused = session.status === 'PAUSED';
  const isDegraded = session.status === 'DEGRADED' || session.outage_mode;

  return (
    <div className="rounded-2xl bg-[#0B1220] text-slate-100 border border-slate-800 shadow-xl overflow-hidden">
      {/* HEADER + QUICK CONTROLS */}
      <div className="bg-gradient-to-r from-[#0F172A] via-[#0F2426] to-[#0B1220] border-b border-slate-800 px-5 sm:px-6 py-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <ShieldCheck className="w-3.5 h-3.5" /> Live Sync Active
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
                <span className="w-1.5 h-1.5 rounded-full bg-current" />
                {session.status}
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">OPD Chaos Lab</h2>
            <p className="text-xs text-slate-400">Hospital Failure &amp; Resilience Simulator</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {doctors.length > 0 && (
              <select
                aria-label="Target Doctor"
                value={selectedDoctorId}
                onChange={(e) => setSelectedDoctorId(e.target.value)}
                className="px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-xs font-semibold text-slate-100"
              >
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.status})
                  </option>
                ))}
              </select>
            )}

            {isPaused ? (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleLifecycleControl('resume')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5" /> Resume
              </button>
            ) : (
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => handleLifecycleControl('pause')}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-600/90 hover:bg-amber-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Pause className="w-3.5 h-3.5" /> Pause
              </button>
            )}

            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => handleLifecycleControl('recover')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-teal-700 hover:bg-teal-600 text-white text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" /> Recover All
            </button>

            <button
              type="button"
              disabled={busyId !== null}
              onClick={() => handleLifecycleControl('reset')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reset
            </button>
          </div>
        </div>

        {/* 4 SIMPLE KPI NUMBERS */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Patients in Queue</p>
              <p className="text-lg font-extrabold text-white">{metrics.active_patients}</p>
            </div>
            <Users className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Doctors Available</p>
              <p className="text-lg font-extrabold text-white">
                {metrics.doctors_available} / {doctors.length || metrics.doctors_available}
              </p>
            </div>
            <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Average Wait</p>
              <p className="text-lg font-extrabold text-white">{metrics.estimated_waiting_time_min} min</p>
            </div>
            <Activity className="w-4 h-4 text-amber-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Queue Status</p>
              <p className="text-sm font-bold text-white">{metrics.queue_status}</p>
            </div>
            <Zap className="w-4 h-4 text-sky-400 shrink-0" />
          </div>
        </div>
      </div>

      <div className="p-5 sm:p-6 space-y-5">
        {banner && (
          <div
            role="status"
            className={`rounded-xl px-4 py-2.5 text-xs font-semibold flex items-center gap-2 border ${
              banner.type === 'ok'
                ? 'bg-emerald-950/60 border-emerald-700/60 text-emerald-200'
                : 'bg-rose-950/60 border-rose-700/60 text-rose-200'
            }`}
          >
            {banner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* STEP 1: PICK & RUN A DISRUPTION */}
        <section className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-xl bg-slate-950 p-1 border border-slate-800 gap-1">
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
                    simMode === id ? 'bg-emerald-600 text-white' : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {label}
                </button>
              ))}
            </div>

            <span className="text-[11px] text-slate-400">
              Active Disruptions: <strong className="text-white">{session.active_disruption_count}</strong>
            </span>
          </div>

          {simMode === 'perfect_storm' ? (
            <div className="rounded-xl bg-rose-950/25 border border-rose-500/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <p className="text-sm font-bold text-white">Run Full 5-Stage Hospital Stress Test</p>
                <p className="text-xs text-rose-200/90 flex flex-wrap items-center gap-1.5">
                  <span>1. Patient Surge</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>2. Doctor Unavailable</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>3. Traffic Delay</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>4. Overrun</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>5. Lab Delay</span>
                </p>
              </div>
              <button
                type="button"
                disabled={busyId !== null || isPaused}
                onClick={handlePerfectStorm}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shrink-0 disabled:opacity-40"
              >
                <Flame className="w-4 h-4" />
                {busyId === 'perfect_storm' ? 'Running...' : 'Unleash Perfect Storm (5 Stages)'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* LEFT: Categorized Scenario Pills */}
              <div className="lg:col-span-7 space-y-3">
                {groupedScenarios.map((group) => (
                  <div key={group.category} className="space-y-1.5">
                    <h4 className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                      {group.category}
                    </h4>
                    <div className="flex flex-wrap gap-2">
                      {group.items.map((scenario) => {
                        const isSelected =
                          simMode === 'single'
                            ? activeScenario?.id === scenario.id
                            : selectedMultiIds.includes(scenario.id);
                        return (
                          <button
                            key={scenario.id}
                            type="button"
                            onClick={() => {
                              if (simMode === 'single') {
                                setSelectedScenarioId(scenario.id);
                              } else {
                                setSelectedMultiIds((prev) =>
                                  prev.includes(scenario.id)
                                    ? prev.filter((x) => x !== scenario.id)
                                    : [...prev, scenario.id]
                                );
                              }
                            }}
                            className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-xs font-semibold border text-left ${
                              isSelected
                                ? 'bg-emerald-600/25 border-emerald-500 text-white'
                                : 'bg-slate-950/70 border-slate-800 text-slate-300 hover:border-slate-700'
                            }`}
                          >
                            <span className={`w-2 h-2 rounded-full shrink-0 ${SEVERITY_DOT[scenario.severity]}`} />
                            <span>{scenario.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* RIGHT: Clean Action Card */}
              <div className="lg:col-span-5 rounded-xl bg-slate-950/80 border border-slate-800 p-4 space-y-3">
                {simMode === 'single' && activeScenario ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-sm font-bold text-white">{activeScenario.name}</h3>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border shrink-0 ${
                          SEVERITY_PILL[activeScenario.severity]
                        }`}
                      >
                        {activeScenario.severity}
                      </span>
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{activeScenario.description}</p>

                    <div className="space-y-2">
                      {Object.entries(activeScenario.default_params).map(([key]) => {
                        const cfg = PARAM_LABELS[key];
                        if (!cfg) return null;
                        const val = getScenarioParams(activeScenario)[key];
                        return (
                          <label
                            key={key}
                            className="flex items-center justify-between gap-2 text-xs text-slate-300"
                          >
                            <span>{cfg.label}</span>
                            {cfg.type === 'select' && cfg.options ? (
                              <select
                                value={String(val)}
                                onChange={(e) => setScenarioParam(activeScenario.id, key, e.target.value)}
                                className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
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
                                onChange={(e) => setScenarioParam(activeScenario.id, key, Number(e.target.value))}
                                className="w-20 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white text-right"
                              />
                            )}
                          </label>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      disabled={busyId !== null || isPaused}
                      onClick={() => handleTriggerSingle(activeScenario)}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-40"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      {busyId === activeScenario.id ? 'Running...' : 'Trigger'}
                    </button>
                  </>
                ) : (
                  <div className="space-y-3">
                    <h3 className="text-sm font-bold text-white">
                      {selectedMultiIds.length} Disruption(s) Selected
                    </h3>
                    <p className="text-xs text-slate-400">
                      Pick scenarios on the left and run them together to see combined queue impact.
                    </p>
                    <button
                      type="button"
                      disabled={busyId !== null || isPaused || selectedMultiIds.length === 0}
                      onClick={handleRunMultiple}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-40"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      {busyId === 'multi' ? 'Running...' : `Run Selected (${selectedMultiIds.length})`}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* STEP 2: BEFORE & AFTER IMPACT */}
        {comparison && (
          <section
            aria-label="Live Response Comparison"
            className="rounded-2xl bg-slate-900/90 border border-emerald-500/35 p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] font-bold text-emerald-400">{comparison.event_id}</span>
                <h3 className="text-sm font-bold text-white">{comparison.scenario_name}</h3>
              </div>
              <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {comparison.affected_patients_count} Affected Patient(s)
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              {[
                {
                  label: 'Avg Wait Time',
                  before: `${comparison.before.estimated_waiting_time_min}m`,
                  after: `${comparison.after.estimated_waiting_time_min}m`,
                  changed:
                    comparison.before.estimated_waiting_time_min !==
                    comparison.after.estimated_waiting_time_min,
                },
                {
                  label: 'Next Consultation ETA',
                  before: comparison.before.patient_arrival_eta_ist,
                  after: comparison.after.patient_arrival_eta_ist,
                  changed:
                    comparison.before.patient_arrival_eta_ist !==
                    comparison.after.patient_arrival_eta_ist,
                },
                {
                  label: 'Recommended Departure',
                  before: comparison.before.recommended_departure_ist || '—',
                  after: comparison.after.recommended_departure_ist || '—',
                  changed:
                    comparison.before.recommended_departure_ist !==
                    comparison.after.recommended_departure_ist,
                },
                {
                  label: 'Avg Consult Duration',
                  before: `${comparison.before.predicted_consultation_time_min}m`,
                  after: `${comparison.after.predicted_consultation_time_min}m`,
                  changed:
                    comparison.before.predicted_consultation_time_min !==
                    comparison.after.predicted_consultation_time_min,
                },
              ].map((m) => (
                <div
                  key={m.label}
                  className={`rounded-xl p-2.5 border ${
                    m.changed
                      ? 'bg-amber-950/25 border-amber-500/40'
                      : 'bg-slate-950/60 border-slate-800'
                  }`}
                >
                  <p className="text-[11px] text-slate-400">{m.label}</p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1 font-bold">
                    <span className="text-slate-400">{m.before}</span>
                    <ArrowRight className="w-3 h-3 text-emerald-400 shrink-0" />
                    <span className={m.changed ? 'text-amber-300' : 'text-white'}>{m.after}</span>
                  </div>
                </div>
              ))}
            </div>

            <p className="text-xs text-slate-300">
              <strong className="text-emerald-300">Result:</strong> {comparison.why_changed.join(' ')}
            </p>

            {comparison.affected_patients && comparison.affected_patients.length > 0 && (
              <div className="rounded-xl bg-slate-950/75 border border-slate-800 overflow-hidden">
                <div className="px-3.5 py-2 border-b border-slate-800 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Affected Patient Records ({comparison.affected_patients.length})
                  </span>
                  <span className="text-[11px] text-slate-400">Before → After</span>
                </div>
                <div className="overflow-x-auto max-h-48">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-900 text-slate-400 uppercase text-[10px]">
                      <tr>
                        <th className="px-3 py-1.5">Token</th>
                        <th className="px-3 py-1.5">Patient</th>
                        <th className="px-3 py-1.5">Wait Change</th>
                        <th className="px-3 py-1.5">ETA Change</th>
                        <th className="px-3 py-1.5">What Changed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {comparison.affected_patients.map((ap) => (
                        <tr key={ap.queue_entry_id}>
                          <td className="px-3 py-1.5 font-bold text-white">#{ap.token_number ?? '—'}</td>
                          <td className="px-3 py-1.5 text-slate-200">{ap.patient_name || 'Patient'}</td>
                          <td className="px-3 py-1.5 text-amber-300">
                            {ap.wait_before !== null && ap.wait_before !== undefined ? `${ap.wait_before}m` : 'New'} →{' '}
                            {ap.wait_after !== null && ap.wait_after !== undefined ? `${ap.wait_after}m` : '—'}
                          </td>
                          <td className="px-3 py-1.5 text-slate-300">
                            {ap.eta_before || 'New'} → {ap.eta_after || '—'}
                          </td>
                          <td className="px-3 py-1.5 text-emerald-300">
                            {ap.change_summary || ap.change_type}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
        )}

        {/* STEP 3: FULL-WIDTH SIMULATED QUEUE OR TIMELINE */}
        <div className="space-y-3">
          <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800 gap-1">
            <button
              type="button"
              onClick={() => setViewTab('queue')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'queue' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Live Queue ({queue.length})
            </button>
            <button
              type="button"
              onClick={() => setViewTab('timeline')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'timeline' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Event Log ({events.length})
            </button>
          </div>

          {viewTab === 'queue' ? (
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
              <div className="overflow-x-auto max-h-72">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                    <tr>
                      <th className="px-4 py-2.5">Token</th>
                      <th className="px-4 py-2.5">Patient</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Est. Wait</th>
                      <th className="px-4 py-2.5">Consultation ETA</th>
                      <th className="px-4 py-2.5">Leave Home</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {queue.map((entry) => (
                      <tr key={entry.id}>
                        <td className="px-4 py-2.5 font-bold text-white">#{entry.token_number}</td>
                        <td className="px-4 py-2.5 text-slate-200">
                          <div>{entry.patient_name}</div>
                          <div className="text-[10px] text-slate-400">{entry.doctor_name}</div>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-800 text-slate-200">
                            {entry.status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-amber-300 font-semibold">
                          {entry.estimated_wait_minutes !== null && entry.estimated_wait_minutes !== undefined
                            ? `${Math.round(entry.estimated_wait_minutes)} min`
                            : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-slate-200">
                          {entry.estimated_consultation_start_ist || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-emerald-300">
                          {entry.recommended_departure_ist || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden divide-y divide-slate-800 max-h-72 overflow-y-auto">
              {events.map((ev) => (
                <div key={ev.event_id} className="p-3.5 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] font-bold text-emerald-400">{ev.event_id}</span>
                      <span className="font-bold text-white">{ev.scenario_name}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border border-slate-700 text-slate-300">
                        {ev.status}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3" /> {new Date(ev.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <p className="text-slate-300">{ev.why_changed?.[0]}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
