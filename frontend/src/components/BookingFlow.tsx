import React, { useEffect, useState } from 'react';
import { appointmentsApi, directoryApi } from '../services/api';
import type { Department, Doctor, User } from '../types';

interface BookingFlowProps {
  user: User;
  onSuccess: () => void;
  onCancel: () => void;
}

export const BookingFlow: React.FC<BookingFlowProps> = ({ user, onSuccess, onCancel }) => {
  const [step, setStep] = useState(1);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [slots, setSlots] = useState<string[]>(['10:30 AM', '11:30 AM', '12:15 PM']);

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

  const handleConfirm = async () => {
    setSubmitting(true);
    setError('');
    try {
      await appointmentsApi.create({
        doctor_id: doctorId,
        appointment_date: appointmentDate,
        slot_label: slotLabel,
        visit_type: visitType,
        visit_no: visitNo,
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
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Book OPD Appointment</h2>
          <p className="text-xs text-slate-500">Step {step} of 5</p>
        </div>
        <button type="button" onClick={onCancel} className="text-xs text-slate-500 hover:text-slate-900">
          Cancel
        </button>
      </div>

      {step === 1 && (
        <div className="space-y-3">
          <label className="block text-sm font-medium text-slate-800">1. Choose department</label>
          <div className="grid sm:grid-cols-2 gap-3">
            {departments.map((dept) => (
              <button
                key={dept.id}
                type="button"
                onClick={() => setDepartmentId(dept.id)}
                className={`text-left p-4 rounded-xl border transition ${
                  departmentId === dept.id
                    ? 'border-teal-600 bg-teal-50/60'
                    : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <p className="font-semibold text-sm text-slate-900">{dept.name}</p>
                <p className="text-xs text-slate-500 mt-0.5">{dept.floor}</p>
              </button>
            ))}
          </div>
          <div className="pt-2 flex justify-end">
            <button
              type="button"
              disabled={!departmentId}
              onClick={() => setStep(2)}
              className="px-4 py-2 bg-teal-700 text-white rounded-lg text-sm font-medium hover:bg-teal-800 disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="space-y-3">
          <label className="block text-sm font-medium text-slate-800">2. Choose doctor</label>
          <div className="space-y-2.5">
            {deptDoctors.map((doc) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => setDoctorId(doc.id)}
                className={`w-full text-left p-4 rounded-xl border transition flex items-center justify-between ${
                  doctorId === doc.id ? 'border-teal-600 bg-teal-50/60' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                <div>
                  <p className="font-semibold text-sm text-slate-900">{doc.name}</p>
                  <p className="text-xs text-slate-500">{doc.specialization} • {doc.room}</p>
                </div>
                <span className="text-xs text-slate-600">{doc.waiting_count ?? 0} waiting</span>
              </button>
            ))}
          </div>
          <div className="pt-2 flex justify-between">
            <button type="button" onClick={() => setStep(1)} className="px-3 py-2 text-sm text-slate-600">
              Back
            </button>
            <button
              type="button"
              disabled={!doctorId}
              onClick={() => setStep(3)}
              className="px-4 py-2 bg-teal-700 text-white rounded-lg text-sm font-medium hover:bg-teal-800"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-4">
          <label className="block text-sm font-medium text-slate-800">3. Choose date and slot</label>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Appointment Date</label>
            <input
              type="date"
              value={appointmentDate}
              onChange={(e) => setAppointmentDate(e.target.value)}
              className="w-full sm:w-56 px-3 py-2 border border-slate-300 rounded-lg text-sm"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1.5">Available Slots</label>
            <div className="flex flex-wrap gap-2">
              {slots.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSlotLabel(s)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border ${
                    slotLabel === s ? 'bg-teal-700 text-white border-teal-700' : 'border-slate-300 text-slate-700'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="pt-2 flex justify-between">
            <button type="button" onClick={() => setStep(2)} className="px-3 py-2 text-sm text-slate-600">
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(4)}
              className="px-4 py-2 bg-teal-700 text-white rounded-lg text-sm font-medium hover:bg-teal-800"
            >
              Next
            </button>
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="space-y-4">
          <label className="block text-sm font-medium text-slate-800">4. Confirm patient details</label>
          <div className="bg-slate-50 rounded-lg p-3.5 text-sm space-y-1">
            <p className="font-medium text-slate-900">{user.name}</p>
            <p className="text-xs text-slate-500">{user.email}</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-600 mb-1">Visit Type</label>
              <select
                value={visitType}
                onChange={(e) => setVisitType(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              >
                <option value="appointment">Scheduled Appointment</option>
                <option value="walk_in">Walk-in</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-600 mb-1">Visit Number (1 = First visit)</label>
              <input
                type="number"
                min={1}
                max={100}
                value={visitNo}
                onChange={(e) => setVisitNo(Number(e.target.value))}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
              />
            </div>
          </div>
          <div className="pt-2 flex justify-between">
            <button type="button" onClick={() => setStep(3)} className="px-3 py-2 text-sm text-slate-600">
              Back
            </button>
            <button
              type="button"
              onClick={() => setStep(5)}
              className="px-4 py-2 bg-teal-700 text-white rounded-lg text-sm font-medium hover:bg-teal-800"
            >
              Review &amp; Confirm
            </button>
          </div>
        </div>
      )}

      {step === 5 && (
        <div className="space-y-4">
          <label className="block text-sm font-medium text-slate-800">5. Confirm appointment</label>
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5 text-sm">
            <p><span className="text-slate-500">Department:</span> <strong>{selectedDept?.name}</strong></p>
            <p><span className="text-slate-500">Doctor:</span> <strong>{selectedDoc?.name}</strong></p>
            <p><span className="text-slate-500">Date &amp; Slot:</span> <strong>{appointmentDate} • {slotLabel}</strong></p>
            <p><span className="text-slate-500">Patient:</span> <strong>{user.name}</strong></p>
          </div>

          {error && <p className="text-xs text-rose-700 bg-rose-50 px-3 py-2 rounded-lg">{error}</p>}

          <div className="pt-2 flex justify-between">
            <button type="button" onClick={() => setStep(4)} className="px-3 py-2 text-sm text-slate-600">
              Back
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleConfirm}
              className="px-5 py-2.5 bg-teal-700 text-white rounded-lg text-sm font-medium hover:bg-teal-800 disabled:opacity-50"
            >
              {submitting ? 'Confirming...' : 'Confirm Appointment'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
