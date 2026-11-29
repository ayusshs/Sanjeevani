import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Mic,
  Square,
  Stethoscope,
  Trash2,
  User as UserIcon,
} from 'lucide-react';
import { appointmentsApi, directoryApi, predictionsApi } from '../services/api';
import { StatusBadge } from './StatusBadge';
import type { Department, Doctor, User } from '../types';

interface BrowserSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

interface BookingFlowProps {
  user: User;
  onSuccess: (created?: { appointment?: { id?: string } }) => void | Promise<void>;
  onCancel: () => void;
}

const STEP_LABELS = ['Department', 'Doctor', 'Date & Slot', 'Details', 'Confirm'];

export const BookingFlow: React.FC<BookingFlowProps> = ({ user, onSuccess, onCancel }) => {
  const [step, setStep] = useState(1);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [slots, setSlots] = useState<string[]>(['09:30 AM', '10:30 AM', '11:30 AM', '12:15 PM']);

  const [departmentId, setDepartmentId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [appointmentDate, setAppointmentDate] = useState(() =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  );
  const [slotLabel, setSlotLabel] = useState('11:30 AM');
  const [visitNo, setVisitNo] = useState(1);
  const [visitType, setVisitType] = useState('appointment');

  // Feature 1: Patient Problem Description (Text + Optional Audio Recording)
  const [problemDescription, setProblemDescription] = useState('');
  const [confirmedSymptomText, setConfirmedSymptomText] = useState('');
  const [symptomConfirmed, setSymptomConfirmed] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [audioNotice, setAudioNotice] = useState('');
  const [audioError, setAudioError] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const speechRecognitionRef = useRef<BrowserSpeechRecognition | null>(null);
  const audioChunksRef = useRef<BlobPart[]>([]);

  // Live pre-booking prediction preview
  const [durationPreview, setDurationPreview] = useState<{
    predicted_duration_min?: number;
    estimated_wait_minutes?: number;
    patients_ahead?: number;
    prediction_label?: string;
    prediction_source?: string;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      directoryApi.departments(),
      directoryApi.doctors(),
      appointmentsApi.slots().catch(() => ['09:30 AM', '10:30 AM', '11:30 AM', '12:15 PM']),
    ])
      .then(([depts, docs, slotList]) => {
        setDepartments(depts);
        setDoctors(docs);
        setSlots(slotList);
        if (depts[0]) setDepartmentId(depts[0].id);
        if (slotList[0]) setSlotLabel(slotList[0]);
      })
      .catch(() => {
        setError('Could not load departments or doctors from the server.');
      });
  }, []);

  const [todayIst] = useState(() =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date())
  );

  const deptDoctors = doctors.filter((d) => !departmentId || d.department_id === departmentId);
  const resolvedDoctorId = deptDoctors.some((d) => d.id === doctorId)
    ? doctorId
    : (deptDoctors[0]?.id ?? '');

  const selectedDept = departments.find((d) => d.id === departmentId);
  const selectedDoc = doctors.find((d) => d.id === resolvedDoctorId);

  const activeProblemText = (confirmedSymptomText || problemDescription).trim();

  useEffect(() => {
    return () => {
      if (audioUrl && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(audioUrl);
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      try {
        speechRecognitionRef.current?.stop();
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [audioUrl]);

  useEffect(() => {
    if (step !== 5 || !resolvedDoctorId) return;
    let cancelled = false;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setLoadingPreview(true);
      predictionsApi
        .waitTime({
          doctor_id: resolvedDoctorId,
          visit_type: visitType,
          visit_no: Math.max(1, visitNo),
          confirmed_symptom_text: activeProblemText,
          problem_description: problemDescription.trim(),
        })
        .then((res) => {
          if (!cancelled) setDurationPreview(res);
        })
        .catch(() => {
          if (!cancelled) setDurationPreview(null);
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
    });
    return () => {
      cancelled = true;
    };
  }, [step, resolvedDoctorId, visitType, visitNo, activeProblemText, problemDescription]);

  const handleStartRecording = async () => {
    setAudioError('');
    setAudioNotice('');
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setAudioError('Voice recording is not supported in this browser. Please type your problem below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };
      recorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (audioUrl && typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(audioUrl);
        }
        const nextUrl = typeof URL.createObjectURL === 'function' ? URL.createObjectURL(blob) : null;
        setAudioBlob(blob);
        setAudioUrl(nextUrl);
        stream.getTracks().forEach((t) => t.stop());
        mediaStreamRef.current = null;
      };
      mediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecording(true);

      // Optional browser speech recognition for immediate draft transcription
      const SpeechRecCtor =
        (window as unknown as { SpeechRecognition?: new () => BrowserSpeechRecognition; webkitSpeechRecognition?: new () => BrowserSpeechRecognition })
          .SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => BrowserSpeechRecognition }).webkitSpeechRecognition;
      if (SpeechRecCtor) {
        try {
          const rec = new SpeechRecCtor();
          rec.continuous = true;
          rec.interimResults = false;
          rec.lang = 'en-IN';
          rec.onresult = (ev) => {
            const parts: string[] = [];
            for (let i = 0; i < ev.results.length; i += 1) {
              const seg = ev.results[i]?.[0]?.transcript;
              if (seg) parts.push(seg.trim());
            }
            const transcript = parts.join(' ').trim();
            if (transcript) {
              setConfirmedSymptomText(transcript);
              setProblemDescription((prev) => prev || transcript);
              setSymptomConfirmed(false);
              setAudioNotice('Live browser transcription captured. Please review and confirm below.');
            }
          };
          rec.onerror = () => {
            // Silently keep MediaRecorder audio even if SpeechRecognition fails offline
          };
          speechRecognitionRef.current = rec;
          rec.start();
        } catch {
          // Ignore SpeechRecognition init issues
        }
      }
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name;
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setAudioError('Microphone permission was denied. You can still type your problem description below.');
      } else {
        setAudioError('Could not access microphone. Please type your problem description below.');
      }
    }
  };

  const handleStopRecording = () => {
    try {
      mediaRecorderRef.current?.stop();
    } catch {
      // Ignore stop error
    }
    try {
      speechRecognitionRef.current?.stop();
    } catch {
      // Ignore stop error
    }
    setIsRecording(false);
  };

  const handleDeleteRecording = () => {
    if (audioUrl && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(audioUrl);
    }
    setAudioBlob(null);
    setAudioUrl(null);
    setAudioNotice('');
    setAudioError('');
  };

  const handleTranscribeRecording = async () => {
    if (!audioBlob) return;
    setTranscribing(true);
    setAudioError('');
    setAudioNotice('');
    try {
      const res = await appointmentsApi.transcribeAudio(audioBlob);
      if (res?.transcription_available && res?.transcript) {
        setConfirmedSymptomText(res.transcript);
        setProblemDescription((prev) => prev || res.transcript);
        setSymptomConfirmed(false);
        setAudioNotice('Audio transcribed. Please review, edit if needed, and confirm below.');
      } else {
        setAudioNotice(
          res?.message ||
            'Server speech-to-text is not configured right now. Please type or edit your problem description below.'
        );
      }
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { message?: string; error?: string } } })?.response?.data?.message;
      setAudioError(msg || 'Could not transcribe audio automatically. Please enter your symptoms in text.');
    } finally {
      setTranscribing(false);
    }
  };

  const handleConfirm = async () => {
    if (!resolvedDoctorId) {
      setError('Please select a doctor before confirming.');
      return;
    }
    setSubmitting(true);
    setError('');
    const finalText = (confirmedSymptomText || problemDescription).trim();
    const safeVisitNo = Number.isFinite(visitNo) ? Math.max(1, Math.round(visitNo)) : 1;
    let createdRes: { appointment?: { id?: string } } | undefined;
    try {
      createdRes = await appointmentsApi.create({
        doctor_id: resolvedDoctorId,
        appointment_date: appointmentDate,
        slot_label: slotLabel,
        visit_type: visitType,
        visit_no: safeVisitNo,
        problem_description: problemDescription.trim() || finalText,
        confirmed_symptom_text: finalText,
      });
    } catch (err: unknown) {
      const respData = (err as { response?: { data?: { error?: string; msg?: string } } })?.response?.data;
      const fallbackMsg = err instanceof Error ? err.message : '';
      setError(respData?.error || respData?.msg || fallbackMsg || 'Could not confirm appointment. Please try again.');
      setSubmitting(false);
      return;
    }

    setSubmitting(false);
    try {
      await onSuccess(createdRes);
    } catch {
      // Appointment already saved; ignore post-confirm list refresh hiccups cleanly
    }
  };

  return (
    <div className="max-w-2xl mx-auto bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      {/* Header + Non-Colliding 5-Step Progress */}
      <div className="bg-slate-50 border-b border-slate-200 px-5 sm:px-6 py-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Book OPD Appointment</h2>
            <p className="text-xs text-slate-500">
              Step {step} of 5: <strong className="text-teal-800">{STEP_LABELS[step - 1]}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="text-xs font-semibold text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
          >
            Cancel
          </button>
        </div>

        <div className="grid grid-cols-5 gap-2">
          {STEP_LABELS.map((label, idx) => {
            const num = idx + 1;
            const active = num === step;
            const done = num < step;
            return (
              <div key={label} className="space-y-1 min-w-0">
                <div className={`h-1.5 rounded-full ${done || active ? 'bg-teal-700' : 'bg-slate-200'}`} />
                <p
                  className={`hidden sm:block text-[11px] truncate ${
                    active ? 'font-bold text-teal-800' : done ? 'text-slate-700 font-medium' : 'text-slate-400'
                  }`}
                >
                  {num}. {label}
                </p>
              </div>
            );
          })}
        </div>
      </div>

      <div className="p-5 sm:p-6">
        {step === 1 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-900">1. Choose department</label>
            {departments.length === 0 ? (
              <p className="text-sm text-slate-500">Loading available departments...</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {departments.map((dept) => {
                  const selected = departmentId === dept.id;
                  return (
                    <button
                      key={dept.id}
                      type="button"
                      onClick={() => setDepartmentId(dept.id)}
                      className={`text-left p-4 rounded-xl border-2 transition ${
                        selected
                          ? 'border-teal-700 bg-teal-50/70 shadow-xs'
                          : 'border-slate-200 hover:border-slate-300 bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-semibold text-sm text-slate-900 leading-snug">{dept.name}</p>
                        {selected && (
                          <span className="w-5 h-5 rounded-full bg-teal-700 text-white flex items-center justify-center shrink-0">
                            <Check className="w-3 h-3" />
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-slate-500 mt-1">{dept.floor}</p>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="pt-2 flex justify-end">
              <button
                type="button"
                disabled={!departmentId}
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1 px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 disabled:opacity-50"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-900">2. Choose doctor</label>
            <div className="space-y-3">
              {deptDoctors.map((doc) => {
                const selected = resolvedDoctorId === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => setDoctorId(doc.id)}
                    className={`w-full text-left p-4 rounded-xl border-2 transition flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${
                      selected ? 'border-teal-700 bg-teal-50/70 shadow-xs' : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 flex items-center justify-center shrink-0">
                        <Stethoscope className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold text-sm text-slate-900 truncate">{doc.name}</p>
                        <p className="text-xs text-slate-500 truncate">
                          {doc.specialization} • {doc.room}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <StatusBadge status={doc.status} />
                      <span className="text-xs font-medium text-slate-600 bg-slate-100 px-2.5 py-1 rounded-full">
                        {doc.waiting_count ?? 0} waiting
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
            <div className="pt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
              <button
                type="button"
                disabled={!resolvedDoctorId}
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1 px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-900">3. Choose date and slot</label>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">Appointment Date</label>
              <div className="relative inline-flex items-center w-full sm:w-auto">
                <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
                <input
                  type="date"
                  min={todayIst}
                  value={appointmentDate}
                  onChange={(e) => setAppointmentDate(e.target.value)}
                  className="w-full sm:w-auto pl-9 pr-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-2">Available OPD Slots</label>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {slots.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSlotLabel(s)}
                    className={`inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-semibold border transition ${
                      slotLabel === s
                        ? 'bg-teal-700 text-white border-teal-700 shadow-xs'
                        : 'border-slate-200 text-slate-700 hover:border-slate-300 bg-white'
                    }`}
                  >
                    <Clock className="w-3.5 h-3.5 shrink-0" /> {s}
                  </button>
                ))}
              </div>
            </div>
            <div className="pt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-slate-600"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
              <button
                type="button"
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-1 px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800"
              >
                Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-900">4. Confirm patient details</label>
            <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-4 flex items-center gap-3">
              <div className="w-10 h-10 rounded-full bg-teal-700 text-white flex items-center justify-center shrink-0">
                <UserIcon className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="font-semibold text-sm text-slate-900 truncate">{user.name}</p>
                <p className="text-xs text-slate-500 truncate">{user.email}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Visit Type</label>
                <select
                  value={visitType}
                  onChange={(e) => setVisitType(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                >
                  <option value="appointment">Scheduled Appointment</option>
                  <option value="walk_in">Walk-in</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Visit Number (1 = First visit)</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={visitNo}
                  onChange={(e) => setVisitNo(Math.max(1, Number(e.target.value)))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white"
                />
              </div>
            </div>

            {/* Patient Problem Description (Text + Optional Voice Input) */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="patient-problem-input" className="text-xs font-semibold text-slate-800">
                  Describe your symptoms or medical concern (Optional)
                </label>
                <span className="text-[11px] text-slate-500">Private to you and your doctor</span>
              </div>
              <textarea
                id="patient-problem-input"
                rows={3}
                maxLength={1000}
                value={problemDescription}
                onChange={(e) => {
                  const val = e.target.value;
                  setProblemDescription(val);
                  if (!confirmedSymptomText || confirmedSymptomText === problemDescription) {
                    setConfirmedSymptomText(val);
                  }
                  setSymptomConfirmed(false);
                }}
                placeholder="e.g., Since yesterday I have been experiencing fever, headache, and weakness."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm bg-white focus:outline-none focus:ring-2 focus:ring-teal-600/30"
              />

              <div className="flex flex-wrap items-center gap-2">
                {!isRecording ? (
                  <button
                    type="button"
                    onClick={handleStartRecording}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <Mic className="w-3.5 h-3.5 text-teal-700 shrink-0" /> Record voice
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleStopRecording}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                  >
                    <Square className="w-3.5 h-3.5 shrink-0" /> Stop recording
                  </button>
                )}

                {audioBlob && !isRecording && (
                  <>
                    <button
                      type="button"
                      disabled={transcribing}
                      onClick={handleTranscribeRecording}
                      className="px-3 py-1.5 rounded-lg bg-teal-700 text-white text-xs font-semibold hover:bg-teal-800 disabled:opacity-50"
                    >
                      {transcribing ? 'Transcribing...' : 'Transcribe audio'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteRecording}
                      aria-label="Delete recording"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-rose-700 hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5 shrink-0" /> Delete
                    </button>
                  </>
                )}
              </div>

              {audioUrl && (
                <div className="pt-1">
                  <audio controls src={audioUrl} className="w-full h-9" />
                </div>
              )}

              {audioNotice && (
                <p className="text-xs text-teal-800 bg-teal-50 border border-teal-200 rounded-lg px-3 py-2">
                  {audioNotice}
                </p>
              )}

              {audioError && (
                <p role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {audioError}
                </p>
              )}

              {(confirmedSymptomText.trim() || problemDescription.trim()) && (
                <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                  <label htmlFor="confirmed-symptom-input" className="block text-[11px] font-semibold text-slate-700">
                    Review &amp; confirm problem summary shared with your doctor
                  </label>
                  <input
                    id="confirmed-symptom-input"
                    type="text"
                    maxLength={1000}
                    value={confirmedSymptomText}
                    onChange={(e) => {
                      setConfirmedSymptomText(e.target.value);
                      setSymptomConfirmed(false);
                    }}
                    placeholder="Edit confirmed symptom text"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={symptomConfirmed}
                      onChange={(e) => setSymptomConfirmed(e.target.checked)}
                      className="rounded border-slate-300 text-teal-700"
                    />
                    <span>I confirm this symptom description is accurate</span>
                  </label>
                </div>
              )}
            </div>

            <div className="pt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-slate-600"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
              <button
                type="button"
                onClick={() => setStep(5)}
                className="inline-flex items-center gap-1 px-5 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800"
              >
                Review &amp; Confirm <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {step === 5 && (
          <div className="space-y-4">
            <label className="block text-sm font-semibold text-slate-900">5. Confirm appointment</label>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-3 text-sm">
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5">
                <span className="text-slate-500">Department</span>
                <strong className="text-slate-900">{selectedDept?.name}</strong>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5">
                <span className="text-slate-500">Doctor</span>
                <strong className="text-slate-900">{selectedDoc?.name}</strong>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5">
                <span className="text-slate-500">Date &amp; Slot</span>
                <strong className="text-slate-900">{appointmentDate} • {slotLabel}</strong>
              </div>
              <div className="flex flex-col sm:flex-row sm:justify-between gap-0.5">
                <span className="text-slate-500">Patient</span>
                <strong className="text-slate-900">{user.name}</strong>
              </div>
              {activeProblemText && (
                <div className="flex flex-col sm:flex-row sm:justify-between gap-1 pt-2 border-t border-slate-200">
                  <span className="text-slate-500 shrink-0">Symptoms</span>
                  <span className="text-slate-800 text-xs sm:text-right">{activeProblemText}</span>
                </div>
              )}
            </div>

            {/* Estimated Consultation Duration & Waiting Time Preview */}
            <div className="bg-teal-50/70 border border-teal-200/80 rounded-xl p-4 space-y-2">
              {loadingPreview ? (
                <p className="text-xs text-teal-800">Calculating consultation &amp; queue estimate...</p>
              ) : durationPreview ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500 font-medium">Estimated consultation duration</p>
                      <p className="text-base font-bold text-slate-900">
                        ~{Math.round(durationPreview.predicted_duration_min ?? 12)} minutes
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500 font-medium">Estimated waiting time</p>
                      <p className="text-base font-bold text-teal-800">
                        ~{Math.round(durationPreview.estimated_wait_minutes ?? 0)} minutes
                        {typeof durationPreview.patients_ahead === 'number'
                          ? ` (${durationPreview.patients_ahead} ahead)`
                          : ''}
                      </p>
                    </div>
                  </div>
                  {durationPreview.prediction_label && (
                    <p className="text-[11px] text-teal-900/80">{durationPreview.prediction_label}</p>
                  )}
                </>
              ) : (
                <p className="text-xs text-slate-600">
                  Consultation and queue wait times will be calculated upon confirmation.
                </p>
              )}
            </div>

            {error && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 px-3.5 py-2.5 rounded-xl">
                {error}
              </p>
            )}

            <div className="pt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-1 px-3 py-2 text-sm font-medium text-slate-600"
              >
                <ChevronLeft className="w-4 h-4" /> Back
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirm}
                className="px-6 py-2.5 bg-teal-700 text-white rounded-xl text-sm font-semibold hover:bg-teal-800 shadow-sm disabled:opacity-50"
              >
                {submitting ? 'Confirming...' : 'Confirm Appointment'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
