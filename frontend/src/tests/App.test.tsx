import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { PatientHomePage } from '../pages/PatientHomePage';
import * as apiModule from '../services/api';

vi.mock('../services/socket', () => ({
  getSocket: () => ({
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
  }),
}));

const mockUser = {
  id: 'u1',
  name: 'Ananya Sharma',
  email: 'patient@sanjeevani.demo',
  role: 'patient' as const,
};

const mockDepartments = [
  {
    id: 'dep1',
    hospital_id: 'h1',
    name: 'Oncology & Internal Medicine',
    code: 'ONC',
    floor: '2nd Floor, Wing A',
  },
];

const mockDoctors = [
  {
    id: 'd1',
    user_id: 'du1',
    hospital_id: 'h1',
    department_id: 'dep1',
    department_name: 'Oncology & Internal Medicine',
    name: 'Dr. Kavita Deshmukh',
    specialization: 'Medical Oncology & Complex OPD',
    room: 'OPD Room 204',
    status: 'BUSY' as const,
    pause_reason: null,
    waiting_count: 8,
  },
];

const mockActiveAppointment = {
  id: 'a1',
  patient_id: 'u1',
  patient_name: 'Ananya Sharma',
  hospital_id: 'h1',
  hospital_name: 'Sanjeevani Apex Multispeciality Hospital (Demo)',
  hospital_address: '100 Feet Road, Indiranagar, Bengaluru',
  department_id: 'dep1',
  department_name: 'Oncology & Internal Medicine',
  doctor_id: 'd1',
  doctor_name: 'Dr. Kavita Deshmukh',
  appointment_date: '2026-11-29',
  slot_label: '11:45 AM',
  visit_type: 'appointment',
  token_number: 10,
  status: 'CONFIRMED',
  predicted_duration_min: 12.4,
  lower_bound_min: 7.5,
  upper_bound_min: 18.2,
  travel_duration_min: 40,
  travel_source: 'patient_provided',
  arrival_buffer_min: 5,
  queue_entry: {
    id: 'q1',
    appointment_id: 'a1',
    patient_id: 'u1',
    patient_name: 'Ananya Sharma',
    doctor_id: 'd1',
    doctor_name: 'Dr. Kavita Deshmukh',
    appointment_date: '2026-11-29',
    slot_label: '11:45 AM',
    token_number: 10,
    visit_type: 'appointment',
    visit_no: 2,
    status: 'WAITING' as const,
    queue_position: 9,
    patients_ahead: 8,
    predicted_duration_min: 12.4,
    lower_bound_min: 7.5,
    upper_bound_min: 18.2,
    model_version: '1.0.0-hangu-cqr',
    estimated_wait_minutes: 105,
    estimated_consultation_start_ist: '11:45 AM',
    travel_duration_min: 40,
    travel_source: 'patient_provided',
    arrival_buffer_min: 5,
    recommended_departure_ist: '11:00 AM',
    minutes_until_departure: 20,
    should_leave_now: false,
    is_late: false,
  },
};

function renderHome() {
  return render(
    <AuthProvider>
      <MemoryRouter>
        <PatientHomePage />
      </MemoryRouter>
    </AuthProvider>
  );
}

describe('Sanjeevani Patient Home Experience', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    sessionStorage.setItem('sanjeevani_token', 'fake-jwt');
    vi.spyOn(apiModule.authApi, 'me').mockResolvedValue({ user: mockUser, doctor: null });
    vi.spyOn(apiModule.directoryApi, 'doctors').mockResolvedValue(mockDoctors);
    vi.spyOn(apiModule.directoryApi, 'health').mockResolvedValue({
      status: 'ok',
      demo_mode: false,
      ml: { model_available: true },
    });
    vi.spyOn(apiModule.directoryApi, 'departments').mockResolvedValue(mockDepartments);
    vi.spyOn(apiModule.appointmentsApi, 'slots').mockResolvedValue(['10:30 AM', '11:30 AM']);
    vi.spyOn(apiModule.notificationsApi, 'list').mockResolvedValue({ notifications: [], unread_count: 0 });
    vi.spyOn(apiModule.predictionsApi, 'waitTime').mockResolvedValue({
      predicted_duration_min: 14,
      estimated_wait_minutes: 28,
      patients_ahead: 2,
      prediction_source: 'doctor_historical_average',
      prediction_label: "Estimated from doctor's recent appointments",
    });
  });

  it('displays token, patients ahead, consultation estimate, and departure recommendation without requesting location automatically', async () => {
    const geoSpy = vi.fn();
    Object.defineProperty(globalThis.navigator, 'geolocation', {
      value: { getCurrentPosition: geoSpy },
      configurable: true,
    });
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([mockActiveAppointment]);

    renderHome();

    await waitFor(() => expect(screen.getByText('Your consultation may begin around 11:45 AM.')).toBeInTheDocument());
    expect(screen.getByText('#10')).toBeInTheDocument();
    expect(screen.getByText('8')).toBeInTheDocument();
    expect(screen.getByText('105 min')).toBeInTheDocument();
    expect(screen.getByText('Leave around 11:00 AM')).toBeInTheDocument();
    expect(screen.getByText(/You can leave in approximately 20 minutes\./)).toBeInTheDocument();
    expect(geoSpy).not.toHaveBeenCalled();
  });

  it('requests geolocation only after user clicks "Use my current location" and handles unconfigured routing honestly', async () => {
    const getCurrentPosition = vi.fn((success) =>
      success({ coords: { latitude: 12.97, longitude: 77.75 } })
    );
    Object.defineProperty(globalThis.navigator, 'geolocation', {
      value: { getCurrentPosition },
      configurable: true,
    });
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([mockActiveAppointment]);
    vi.spyOn(apiModule.travelApi, 'estimateFromLocation').mockResolvedValue({
      routing_available: false,
      uses_live_traffic: false,
      travel_duration_min: null,
      distance_km: 14.2,
      travel_source: 'patient_provided',
      condition_label: 'Approximate straight-line distance is 14.2 km. No live routing service is configured—please enter your travel time manually.',
    });

    const user = userEvent.setup();
    renderHome();

    await waitFor(() => expect(screen.getByText('Use location or update travel time')).toBeInTheDocument());
    await user.click(screen.getByText('Use location or update travel time'));
    expect(getCurrentPosition).not.toHaveBeenCalled();

    await user.click(screen.getByText('Use my current location'));
    await waitFor(() => expect(getCurrentPosition).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/No live routing service is configured—please enter your travel time manually\./)).toBeInTheDocument()
    );
  });

  it('shows pause message when doctor is temporarily unavailable', async () => {
    vi.spyOn(apiModule.directoryApi, 'doctors').mockResolvedValue([
      { ...mockDoctors[0], status: 'PAUSED', pause_reason: 'Meeting' },
    ]);
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([mockActiveAppointment]);

    renderHome();

    await waitFor(() => {
      expect(
        screen.getByText(/Your doctor is temporarily unavailable\. We are updating your estimated time\./)
      ).toBeInTheDocument();
    });
  });

  it('hides departure recommendation when appointment is cancelled', async () => {
    const cancelledAppt = {
      ...mockActiveAppointment,
      status: 'CANCELLED',
      queue_entry: {
        ...mockActiveAppointment.queue_entry,
        status: 'CANCELLED' as const,
        recommended_departure_ist: null,
        estimated_consultation_start_ist: null,
      },
    };
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([cancelledAppt]);

    renderHome();

    await waitFor(() => expect(screen.getByText(/This appointment was cancelled\./)).toBeInTheDocument());
    expect(screen.queryByText(/Recommended time to leave/)).not.toBeInTheDocument();
  });

  it('supports 5-step appointment booking flow and asks about location afterwards', async () => {
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([]);
    const createSpy = vi.spyOn(apiModule.appointmentsApi, 'create').mockResolvedValue({
      appointment: mockActiveAppointment,
      queue_entry: mockActiveAppointment.queue_entry,
      prediction: { predicted_duration_min: 12.4 },
    });

    const user = userEvent.setup();
    renderHome();

    await waitFor(() => expect(screen.getAllByText('Book Appointment').length).toBeGreaterThan(0));
    await user.click(screen.getAllByText('Book Appointment')[0]);

    // Step 1 -> Step 2 -> Step 3 -> Step 4 -> Step 5 -> Confirm
    await waitFor(() => expect(screen.getByText('1. Choose department')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));
    await waitFor(() => expect(screen.getByText('2. Choose doctor')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));
    await waitFor(() => expect(screen.getByText('3. Choose date and slot')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));
    await waitFor(() => expect(screen.getByText('4. Confirm patient details')).toBeInTheDocument());
    await user.click(screen.getByText('Review & Confirm'));
    await waitFor(() => expect(screen.getByText('5. Confirm appointment')).toBeInTheDocument());

    // Simulate list now returning the booked appointment after creation
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([mockActiveAppointment]);
    await user.click(screen.getByText('Confirm Appointment'));

    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/Would you like to use your current location to estimate when to leave\?/)).toBeInTheDocument()
    );
  });

  it('opens notification drawer and refreshes latest appointment when a notification is clicked', async () => {
    const listSpy = vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([mockActiveAppointment]);
    const markReadSpy = vi.spyOn(apiModule.notificationsApi, 'markRead').mockResolvedValue({});
    vi.spyOn(apiModule.notificationsApi, 'list').mockResolvedValue({
      unread_count: 1,
      notifications: [
        {
          id: 'n1',
          user_id: 'u1',
          type: 'doctor_paused',
          title: 'Doctor Temporarily Unavailable',
          message: 'Consultation moved to 12:15 PM.',
          is_read: false,
          created_at: '2026-11-29T05:00:00Z',
        },
      ],
    });

    const user = userEvent.setup();
    renderHome();

    await waitFor(() => expect(screen.getByLabelText('Open notifications')).toBeInTheDocument());
    await user.click(screen.getByLabelText('Open notifications'));
    await waitFor(() => expect(screen.getByText('Doctor Temporarily Unavailable')).toBeInTheDocument());

    await user.click(screen.getByText('Doctor Temporarily Unavailable'));
    await waitFor(() => expect(markReadSpy).toHaveBeenCalledWith('n1'));
    expect(listSpy).toHaveBeenCalledTimes(2);
  });

  it('shows checked-in hospital arrival card and hides departure recommendation once checked in', async () => {
    const checkedInAppt = {
      ...mockActiveAppointment,
      queue_entry: {
        ...mockActiveAppointment.queue_entry,
        status: 'CHECKED_IN' as const,
        recommended_departure_ist: null,
      },
    };
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([checkedInAppt]);

    renderHome();

    await waitFor(() => expect(screen.getByText('You are checked in at the hospital')).toBeInTheDocument());
    expect(screen.queryByText(/Recommended time to leave/)).not.toBeInTheDocument();
  });

  it('shows active consultation state when patient is with doctor and hides departure advice', async () => {
    const inConsultAppt = {
      ...mockActiveAppointment,
      queue_entry: {
        ...mockActiveAppointment.queue_entry,
        status: 'IN_CONSULTATION' as const,
        recommended_departure_ist: null,
      },
    };
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([inConsultAppt]);

    renderHome();

    await waitFor(() =>
      expect(screen.getByText(/You are currently with Dr\. Kavita Deshmukh\./)).toBeInTheDocument()
    );
    expect(screen.queryByText(/Recommended time to leave/)).not.toBeInTheDocument();
  });

  it('shows clear error banner when backend is unreachable', async () => {
    vi.spyOn(apiModule.directoryApi, 'doctors').mockRejectedValue(new Error('Network Error'));

    renderHome();

    await waitFor(() =>
      expect(screen.getByText(/Unable to reach the Sanjeevani server right now/)).toBeInTheDocument()
    );
  });

  it('captures text symptoms, handles microphone permission denial gracefully, and previews consultation duration & wait time', async () => {
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([]);
    const createSpy = vi.spyOn(apiModule.appointmentsApi, 'create').mockResolvedValue({
      appointment: {
        ...mockActiveAppointment,
        confirmed_symptom_text: 'Fever and headache since yesterday',
        prediction_label: "Estimated from doctor's recent appointments",
      },
      queue_entry: {
        ...mockActiveAppointment.queue_entry,
        confirmed_symptom_text: 'Fever and headache since yesterday',
        prediction_label: "Estimated from doctor's recent appointments",
      },
      prediction: { predicted_duration_min: 14 },
    });

    // Mock MediaRecorder + denied getUserMedia
    Object.defineProperty(globalThis, 'MediaRecorder', {
      value: vi.fn(),
      configurable: true,
    });
    const deniedErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      value: { getUserMedia: vi.fn().mockRejectedValue(deniedErr) },
      configurable: true,
    });

    const user = userEvent.setup();
    renderHome();

    await waitFor(() => expect(screen.getAllByText('Book Appointment').length).toBeGreaterThan(0));
    await user.click(screen.getAllByText('Book Appointment')[0]);

    // Step 1 -> 2 -> 3 -> 4
    await waitFor(() => expect(screen.getByText('1. Choose department')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));
    await waitFor(() => expect(screen.getByText('2. Choose doctor')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));
    await waitFor(() => expect(screen.getByText('3. Choose date and slot')).toBeInTheDocument());
    await user.click(screen.getByText('Next'));

    // Step 4: try voice recording -> graceful permission error, then type problem text
    await waitFor(() => expect(screen.getByText('Record voice')).toBeInTheDocument());
    await user.click(screen.getByText('Record voice'));
    await waitFor(() =>
      expect(screen.getByText(/Microphone permission was denied\. You can still type your problem description below\./)).toBeInTheDocument()
    );

    const textarea = screen.getByLabelText(/Describe your symptoms or medical concern/i);
    await user.type(textarea, 'Fever and headache since yesterday');
    await user.click(screen.getByText('I confirm this symptom description is accurate'));

    // Step 5: verify estimated duration and waiting time preview from backend
    await user.click(screen.getByText('Review & Confirm'));
    await waitFor(() => expect(screen.getByText('~14 minutes')).toBeInTheDocument());
    expect(screen.getByText(/~28 minutes \(2 ahead\)/)).toBeInTheDocument();
    expect(screen.getByText("Estimated from doctor's recent appointments")).toBeInTheDocument();

    // Confirm -> verify symptom text sent to appointmentsApi.create
    vi.spyOn(apiModule.appointmentsApi, 'list').mockResolvedValue([
      {
        ...mockActiveAppointment,
        confirmed_symptom_text: 'Fever and headache since yesterday',
        prediction_label: "Estimated from doctor's recent appointments",
        queue_entry: {
          ...mockActiveAppointment.queue_entry,
          confirmed_symptom_text: 'Fever and headache since yesterday',
          prediction_label: "Estimated from doctor's recent appointments",
        },
      },
    ]);
    await user.click(screen.getByText('Confirm Appointment'));
    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          problem_description: 'Fever and headache since yesterday',
          confirmed_symptom_text: 'Fever and headache since yesterday',
        })
      )
    );

    // Home card shows shared symptoms and estimated consultation duration
    await waitFor(() => expect(screen.getByText('Your shared symptoms')).toBeInTheDocument());
    expect(screen.getByText('Fever and headache since yesterday')).toBeInTheDocument();
    expect(screen.getByText('12 minutes')).toBeInTheDocument();
  });
});
