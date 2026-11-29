import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, Cpu, Clock, Radio } from 'lucide-react';
import { liveSlideApi } from '../services/api';
import { getSocket } from '../services/socket';
import type { LiveSlideState } from '../types/liveSlide';

export const LiveSlidePage: React.FC = () => {
  const [data, setData] = useState<LiveSlideState | null>(null);
  const [selectedDoctorId, setSelectedDoctorId] = useState<string>('');
  const selectedDoctorIdRef = useRef<string>('');
  const [liveNotice, setLiveNotice] = useState<string>('Waiting for live system event...');
  const [socketConnected, setSocketConnected] = useState(true);
  const [error, setError] = useState('');
  const timerRef = useRef<number | null>(null);
  const debounceRef = useRef<number | null>(null);

  useEffect(() => {
    selectedDoctorIdRef.current = selectedDoctorId;
  }, [selectedDoctorId]);

  const loadSlide = useCallback(async (docId?: string) => {
    try {
      const activeId = docId ?? (selectedDoctorIdRef.current || undefined);
      const res: LiveSlideState = await liveSlideApi.getState(activeId);
      setData(res);
      setError('');
      if (!selectedDoctorIdRef.current && res.selected_doctor?.id) {
        selectedDoctorIdRef.current = res.selected_doctor.id;
        setSelectedDoctorId(res.selected_doctor.id);
      }
    } catch {
      setError('Unable to reach Sanjeevani telemetry endpoint.');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void loadSlide();
    });
    return () => {
      cancelled = true;
    };
  }, [loadSlide]);

  useEffect(() => {
    const socket = getSocket();
    const onConnect = () => {
      setSocketConnected(true);
      void loadSlide();
    };
    const onDisconnect = () => setSocketConnected(false);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void loadSlide();
      }
    };

    const handleEvent = (label: string) => () => {
      setLiveNotice(label);
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        void loadSlide();
      }, 250);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        setLiveNotice('Waiting for live system event...');
      }, 3000);
    };

    socket.on('connect', onConnect);
    socket.on('disconnect', onDisconnect);
    document.addEventListener('visibilitychange', onVisibilityChange);

    const hooks: Array<[string, () => void]> = [
      ['prediction_created', handleEvent('Live ML inference executed')],
      ['queue_updated', handleEvent('Queue wave & departure times recalculated')],
      ['eta_updated', handleEvent('Patient departure windows updated')],
      ['consultation_started', handleEvent('Doctor started consultation')],
      ['consultation_completed', handleEvent('Consultation completed — actual error updated')],
      ['doctor_paused', handleEvent('Doctor paused — queue horizon shifted')],
      ['doctor_resumed', handleEvent('Doctor resumed OPD')],
      ['doctor_status_changed', handleEvent('Doctor availability updated')],
    ];

    hooks.forEach(([ev, fn]) => socket.on(ev, fn));
    return () => {
      socket.off('connect', onConnect);
      socket.off('disconnect', onDisconnect);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      hooks.forEach(([ev, fn]) => socket.off(ev, fn));
      if (timerRef.current) window.clearTimeout(timerRef.current);
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [loadSlide]);

  if (!data) {
    return (
      <div className="min-h-screen bg-[#090E1A] text-slate-300 flex items-center justify-center p-6 text-sm">
        {error || 'Loading Sanjeevani Live Model Decoder...'}
      </div>
    );
  }

  const {
    system_status: sys,
    doctors,
    latest_pipeline_action: latest,
    queue_timeline: timeline,
    accuracy_series: accuracy,
    observed_metrics: obs,
    offline_evaluation: offline,
    feature_drivers: drivers,
  } = data;

  const latestPred = latest.prediction;
  const accuracyWithLabels = accuracy.map((pt) => ({
    ...pt,
    cqr_band: [pt.lower_bound_min, pt.upper_bound_min],
  }));

  const timelineWithSummary = timeline.map((t) => ({
    ...t,
    label_summary: `${t.token_label} (${t.estimated_start_ist || '—'} • Leave ${t.recommended_departure_ist || 'At Clinic'})`,
  }));

  return (
    <div className="min-h-screen bg-[#090E1A] text-slate-100 px-5 py-4 flex flex-col gap-3.5">
      {/* CLEAN SINGLE-BAR PRESENTATION HEADER */}
      <header className="rounded-xl bg-[#0F172A] border border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="text-base sm:text-lg font-extrabold tracking-tight text-white">
            Sanjeevani Model Decoder &amp; Live Queue
          </h1>
          <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-teal-500/15 text-teal-300 border border-teal-500/30">
            {sys.model_name} v{sys.model_version}
          </span>
          {latestPred?.prediction_id && (
            <span className="px-2 py-0.5 rounded-full text-[11px] font-mono bg-slate-800 text-slate-200 border border-slate-700">
              {latestPred.prediction_id} • {latestPred.predicted_duration_min}m
            </span>
          )}
          <span className="text-xs text-slate-400">{sys.environment_label}</span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <Radio className={`w-3.5 h-3.5 ${socketConnected ? 'text-teal-400' : 'text-rose-400'}`} />
            {liveNotice}
          </span>

          {doctors.length > 0 && (
            <select
              aria-label="Doctor Queue"
              value={selectedDoctorId}
              onChange={(e) => {
                const nextId = e.target.value;
                selectedDoctorIdRef.current = nextId;
                setSelectedDoctorId(nextId);
                void loadSlide(nextId);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-xs font-semibold text-white"
            >
              {doctors.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.status})
                </option>
              ))}
            </select>
          )}
        </div>
      </header>

      {error && (
        <div role="alert" className="rounded-lg bg-rose-950/70 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* TOP ROW: 2 LARGE MODEL DECODING GRAPHS */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
        {/* GRAPH 1: PREDICTED VS ACTUAL + 80% CONFIDENCE BAND */}
        <section className="lg:col-span-7 rounded-xl bg-[#0F172A] border border-slate-800 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5" /> 1. Model Accuracy: Predicted vs. Actual + 80% Confidence Interval
              </h2>
              <p className="text-[11px] text-slate-400">
                Shaded band = model uncertainty [low–high]; amber dot/bar = recorded actual duration after completion
              </p>
            </div>
            <div className="flex items-center gap-2 text-[11px]">
              <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-teal-300">
                Test MAE: <strong>{offline.mae ?? '—'}m</strong>
              </span>
              <span className="px-2 py-0.5 rounded bg-slate-950 border border-slate-800 text-amber-300">
                Live MAE: <strong>{obs.observed_mae !== null ? `${obs.observed_mae}m (${obs.completed_count})` : 'Pending'}</strong>
              </span>
            </div>
          </div>

          <div className="h-52 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={accuracyWithLabels} margin={{ top: 8, right: 12, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis dataKey="token_label" tick={{ fill: '#CBD5E1', fontSize: 11 }} />
                <YAxis unit="m" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#090E1A',
                    borderColor: '#334155',
                    fontSize: '11px',
                    color: '#F8FAFC',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Area
                  dataKey="upper_bound_min"
                  name="80% Upper Bound (m)"
                  stroke="none"
                  fill="#14B8A6"
                  fillOpacity={0.14}
                />
                <Line
                  type="monotone"
                  dataKey="predicted_duration_min"
                  name="ML Predicted (m)"
                  stroke="#14B8A6"
                  strokeWidth={2.5}
                  dot={{ r: 4, fill: '#14B8A6' }}
                />
                <Bar
                  dataKey="actual_duration_min"
                  name="Actual Recorded (m)"
                  fill="#F59E0B"
                  barSize={18}
                  radius={[3, 3, 0, 0]}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* GRAPH 2: INSIDE THE MODEL (FEATURE DRIVERS + BASELINE PROOF) */}
        <section className="lg:col-span-5 rounded-xl bg-[#0F172A] border border-slate-800 p-4 flex flex-col justify-between gap-3">
          <div className="space-y-1">
            <h2 className="text-xs font-bold uppercase tracking-wider text-sky-300 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" /> 2. Inside the Model: What Features Drive It
            </h2>
            <p className="text-[10px] text-slate-400">{drivers.source}</p>
            <div className="h-28 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={drivers.items} layout="vertical" margin={{ top: 2, right: 14, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis type="number" tick={{ fill: '#94A3B8', fontSize: 9 }} />
                  <YAxis type="category" dataKey="label" width={125} tick={{ fill: '#CBD5E1', fontSize: 10 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#090E1A',
                      borderColor: '#334155',
                      fontSize: '11px',
                      color: '#F8FAFC',
                    }}
                  />
                  <Bar dataKey="value" name="Feature Driver" fill="#38BDF8" radius={[0, 3, 3, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="space-y-1 pt-2 border-t border-slate-800">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
              Beats Baselines ({offline.label})
            </p>
            <div className="h-24 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={offline.baseline_comparison}
                  layout="vertical"
                  margin={{ top: 2, right: 14, left: 4, bottom: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                  <XAxis type="number" domain={[0, 'dataMax + 0.3']} tick={{ fill: '#94A3B8', fontSize: 9 }} />
                  <YAxis type="category" dataKey="model_name" width={105} tick={{ fill: '#CBD5E1', fontSize: 10 }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#090E1A',
                      borderColor: '#334155',
                      fontSize: '11px',
                      color: '#F8FAFC',
                    }}
                  />
                  <Bar dataKey="test_mae" name="Held-Out MAE (m)" radius={[0, 3, 3, 0]}>
                    {offline.baseline_comparison.map((b) => (
                      <Cell key={b.model_name} fill={b.is_selected ? '#14B8A6' : '#475569'} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </section>
      </div>

      {/* BOTTOM ROW: GRAPH 3 — LIVE OPD CASCADE (ML -> QUEUE WAIT -> LEAVE HOME TIME) */}
      <section className="rounded-xl bg-[#0F172A] border border-slate-800 p-4 space-y-2 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-xs font-bold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <Clock className="w-3.5 h-3.5" /> 3. Live Queue Cascade: How ML Durations Drive Patient Wait &amp; Leave-Home Times
            </h2>
            <p className="text-[11px] text-slate-400">
              Each bar stacks Wait Before Consult (amber) + ML Predicted Consult (teal) — updates instantly on booking, check-in, pause, or completion
            </p>
          </div>
          <span className="text-[11px] text-slate-300">
            Queue: <strong>{sys.queue_status}</strong> • OPD Clock: <strong>{sys.current_opd_time_ist || '—'}</strong>
          </span>
        </div>

        <div className="h-48 w-full">
          {timelineWithSummary.length === 0 ? (
            <div className="h-full flex items-center justify-center text-xs text-slate-400 border border-dashed border-slate-800 rounded-lg">
              No active tokens queued for this doctor right now.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={timelineWithSummary}
                layout="vertical"
                margin={{ top: 4, right: 24, left: 10, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#1E293B" />
                <XAxis type="number" unit="m" tick={{ fill: '#94A3B8', fontSize: 10 }} />
                <YAxis
                  type="category"
                  dataKey="label_summary"
                  width={205}
                  tick={{ fill: '#E2E8F0', fontSize: 10 }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#090E1A',
                    borderColor: '#334155',
                    fontSize: '11px',
                    color: '#F8FAFC',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar dataKey="wait_minutes" stackId="a" name="Wait Before Consult (m)" fill="#F59E0B" />
                <Bar
                  dataKey="consult_minutes"
                  stackId="a"
                  name="ML Consult Duration (m)"
                  fill="#14B8A6"
                  radius={[0, 4, 4, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>
    </div>
  );
};
