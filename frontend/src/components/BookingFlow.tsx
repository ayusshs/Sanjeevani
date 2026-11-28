import React, { useEffect, useState } from 'react';
import { Calendar, Check, ChevronLeft, ChevronRight, Clock, Stethoscope, User as UserIcon } from 'lucide-react';
import { appointmentsApi, directoryApi } from '../services/api';
import { StatusBadge } from './StatusBadge';
import type { Department, Doctor, User } from '../types';

interface BookingFlowProps {
  user: User;
  onSuccess: () => void;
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

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    Promise.all([
      directoryApi.departments(),
      directoryApi.doctors(),
      appointmentsApi.slots().catch(() => ['09:30 AM', '10:30 AM', '11:30 AM', '12:15 PM']),
    ]).then(([depts, docs, slotList]) => {
      setDepartments(depts);
      setDoctors(docs);
      setSlots(slotList);
      if (depts[0]) setDepartmentId(depts[0].id);
      if (slotList[0]) setSlotLabel(slotList[0]);
    });
  }, []);

  const deptDoctors = doctors.filter((d) => !departmentId || d.department_id === departmentId);

  useEffect(() => {
    if (deptDoctors.length > 0 && !deptDoctors.some((d) => d.id === doctorId)) {
      setDoctorId(deptDoctors[0].id);
    }
  }, [departmentId, doctors]);

  const selectedDept = departments.find((d) => d.id === departmentId);
  const selectedDoc = doctors.find((d) => d.id === doctorId);
  const todayIst = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  const handleConfirm = async () => {
    setSubmitting(true);
    setError('');
    try {
      await appointmentsApi.create({
        doctor_id: doctorId,
        appointment_date: appointmentDate,
        slot_label: slotLabel,
        visit_type: visitType,
        visit_no: Math.max(1, visitNo),
      });
      onSuccess();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error;
      setError(msg || 'Could not confirm appointment. Please try again.');
    } finally {
      setSubmitting(false);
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
                const selected = doctorId === doc.id;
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
                disabled={!doctorId}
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
