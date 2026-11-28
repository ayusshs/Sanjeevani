import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bell,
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
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('doctor_suddenly_unavailable');
  const [paramOverrides, setParamOverrides] = useState<
    Record<string, Record<string, string | number | boolean>>
  >({});
  const [selectedMultiIds, setSelectedMultiIds] = useState<string[]>([
    'doctor_suddenly_unavailable',
    'unexpected_traffic_congestion',
  ]);
  const [viewTab, setViewTab] = useState<'live' | 'timeline'>('live');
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
        text: `${scenario.name} handled (${res.comparison.event_id}) — ${res.comparison.affected_patients_count} queue item(s) updated.`,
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
        text: `Ran ${batch.length} simultaneous disruptions (${res.comparison.event_id}).`,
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
        setBanner({ type: 'ok', text: 'Simulation paused.' });
      } else if (action === 'resume') {
        const res = await chaosApi.resume();
        setState(res.state);
        setBanner({ type: 'ok', text: 'Simulation resumed.' });
      } else if (action === 'recover') {
        const res = await chaosApi.recover();
        setState(res.state);
        setComparison(res.comparison);
        setBanner({ type: 'ok', text: 'Recovery complete: doctors restored & queues stabilized.' });
      } else {
        const res = await chaosApi.reset();
        setState(res.state);
        setComparison(null);
        setBanner({ type: 'ok', text: 'Sandbox reset to clean baseline.' });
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
        Initializing OPD Chaos Lab sandbox...
      </div>
    );
  }

  const { session, metrics, doctors, queue, notifications, events } = state;
  const isPaused = session.status === 'PAUSED';
  const isDegraded = session.status === 'DEGRADED' || session.outage_mode;

  return (
    <div className="rounded-2xl bg-[#0B1220] text-slate-100 border border-slate-800 shadow-xl overflow-hidden">
      {/* HEADER + CONTROLS */}
      <div className="bg-gradient-to-r from-[#0F172A] via-[#0F2426] to-[#0B1220] border-b border-slate-800 px-5 sm:px-6 py-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                <ShieldCheck className="w-3.5 h-3.5" /> Isolated Sandbox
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
              <RefreshCw className="w-3.5 h-3.5" /> Recover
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

        {/* CLEAN 4-METRIC KPI STRIP */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Active Patients</p>
              <p className="text-lg font-extrabold text-white">{metrics.active_patients}</p>
            </div>
            <Users className="w-4 h-4 text-emerald-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Doctors Operational</p>
              <p className="text-lg font-extrabold text-white">
                {metrics.doctors_available}/{doctors.length || metrics.doctors_available}
              </p>
            </div>
            <Stethoscope className="w-4 h-4 text-teal-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Queue &amp; Avg Wait</p>
              <p className="text-sm font-bold text-white">
                {metrics.queue_status} • {metrics.estimated_waiting_time_min}m
              </p>
            </div>
            <Activity className="w-4 h-4 text-amber-400 shrink-0" />
          </div>

          <div className="rounded-xl bg-slate-900/90 border border-slate-800 px-3.5 py-2.5 flex items-center justify-between gap-2">
            <div>
              <p className="text-[11px] text-slate-400">Disruptions • Sim Alerts</p>
              <p className="text-sm font-bold text-white">
                {session.active_disruption_count} active • {metrics.notifications_total} alerts
              </p>
            </div>
            <Bell className="w-4 h-4 text-sky-400 shrink-0" />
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

        {/* FOCUSED SCENARIO LAUNCHER (SIMPLE FOR JUDGES) */}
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
                    simMode === id
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" /> {label}
                </button>
              ))}
            </div>

            <span className="text-[11px] text-slate-400">
              Engine: <strong className="text-slate-200">{metrics.live_prediction_status}</strong>
            </span>
          </div>

          {simMode === 'perfect_storm' ? (
            <div className="rounded-xl bg-rose-950/25 border border-rose-500/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <p className="text-sm font-bold text-white">5-Stage Hospital Cascade Stress Test</p>
                <p className="text-xs text-rose-200/90 flex flex-wrap items-center gap-1.5">
                  <span>1. Patient Surge (+3)</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>2. Doctor Unavailable</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>3. Traffic (+25m)</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>4. Overrun (+15m)</span>
                  <ArrowRight className="w-3 h-3" />
                  <span>5. Lab Delay (+12m)</span>
                </p>
              </div>
              <button
                type="button"
                disabled={busyId !== null || isPaused}
                onClick={handlePerfectStorm}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold shrink-0 disabled:opacity-40"
              >
                <Flame className="w-4 h-4" />
                {busyId === 'perfect_storm' ? 'Running...' : 'Unleash Perfect Storm (5 Stages)'}
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* LEFT: Clean Categorized Selector Pills */}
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
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${SEVERITY_DOT[scenario.severity]}`}
                            />
                            <span>{scenario.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* RIGHT: Single Focused Action Card */}
              <div className="lg:col-span-5 rounded-xl bg-slate-950/80 border border-slate-800 p-4 space-y-3">
                {simMode === 'single' && activeScenario ? (
                  <>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                          Selected Scenario
                        </p>
                        <h3 className="text-sm font-bold text-white mt-0.5">{activeScenario.name}</h3>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase border ${
                          SEVERITY_PILL[activeScenario.severity]
                        }`}
                      >
                        {activeScenario.severity}
                      </span>
                    </div>

                    <p className="text-xs text-slate-300 leading-relaxed">{activeScenario.description}</p>
                    <p className="text-[11px] text-emerald-300 bg-emerald-950/40 border border-emerald-900/50 rounded-lg px-2.5 py-2">
                      <strong>System Response:</strong> {activeScenario.expected_response}
                    </p>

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
                                onChange={(e) =>
                                  setScenarioParam(activeScenario.id, key, Number(e.target.value))
                                }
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
                      {busyId === activeScenario.id ? 'Executing...' : 'Trigger'}
                    </button>
                  </>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <p className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                        Multi-Failure Batch
                      </p>
                      <h3 className="text-sm font-bold text-white mt-0.5">
                        {selectedMultiIds.length} Disruption(s) Selected
                      </h3>
                    </div>
                    <p className="text-xs text-slate-400">
                      Toggle scenario pills on the left to test overlapping hospital failures simultaneously.
                    </p>
                    <button
                      type="button"
                      disabled={busyId !== null || isPaused || selectedMultiIds.length === 0}
                      onClick={handleRunMultiple}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold disabled:opacity-40"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      {busyId === 'multi'
                        ? 'Executing Batch...'
                        : `Execute Selected (${selectedMultiIds.length})`}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </section>

        {/* COMPACT BEFORE / AFTER COMPARISON */}
        {comparison && (
          <section
            aria-label="Live Response Comparison"
            className="rounded-2xl bg-slate-900/90 border border-emerald-500/35 p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-[11px] font-bold text-emerald-400">
                  {comparison.event_id}
                </span>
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
                  label: 'Consult Duration • Alerts',
                  before: `${comparison.before.predicted_consultation_time_min}m`,
                  after: `${comparison.after.predicted_consultation_time_min}m (+${comparison.generated_notifications.length})`,
                  changed:
                    comparison.before.predicted_consultation_time_min !==
                      comparison.after.predicted_consultation_time_min ||
                    comparison.generated_notifications.length > 0,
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
              <strong className="text-emerald-300">Impact:</strong> {comparison.why_changed.join(' ')}
            </p>
          </section>
        )}

        {/* CLEAN 2-TAB OBSERVABILITY (QUEUE + NOTIFICATIONS vs TIMELINE + LAYER LOG) */}
        <div className="space-y-3">
          <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800 gap-1">
            <button
              type="button"
              onClick={() => setViewTab('live')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'live' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Live Queue &amp; Patient Alerts ({notifications.length})
            </button>
            <button
              type="button"
              onClick={() => setViewTab('timeline')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                viewTab === 'timeline' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Event Timeline &amp; Architecture Trace ({events.length})
            </button>
          </div>

          {viewTab === 'live' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              <div className="lg:col-span-7 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Simulated Queue ({queue.length})
                  </h3>
                  <span className="text-[11px] text-slate-400">Real Queue Engine</span>
                </div>
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-950 text-slate-400 uppercase sticky top-0">
                      <tr>
                        <th className="px-3 py-2">Token</th>
                        <th className="px-3 py-2">Patient</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Wait</th>
                        <th className="px-3 py-2">ETA / Leave</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {queue.map((entry) => (
                        <tr key={entry.id}>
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
                            {entry.estimated_consultation_start_ist || '—'}
                            {entry.recommended_departure_ist ? ` (Leave ${entry.recommended_departure_ist})` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden flex flex-col">
                <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Patient Notification Preview
                  </h3>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-semibold">
                    Sandbox Only
                  </span>
                </div>
                <div className="p-3 space-y-2 overflow-y-auto max-h-64">
                  {notifications.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-6">
                      Trigger a scenario to preview generated patient notifications.
                    </p>
                  ) : (
                    notifications.map((n) => (
                      <div key={n.id} className="rounded-xl bg-slate-950/80 border border-slate-800 p-2.5 space-y-1">
                        <p className="text-xs font-bold text-white">{n.title}</p>
                        <p className="text-[11px] text-slate-300 leading-relaxed">{n.message}</p>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-slate-900/90 border border-slate-800 overflow-hidden divide-y divide-slate-800 max-h-72 overflow-y-auto">
              {events.map((ev) => (
                <div key={ev.event_id} className="p-3.5 space-y-1.5 text-xs">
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
                  <p className="text-[11px] text-slate-400">
                    ML: {ev.pipeline_breakdown?.ml_prediction} • Queue: {ev.pipeline_breakdown?.rule_based_queue_recalculation}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
