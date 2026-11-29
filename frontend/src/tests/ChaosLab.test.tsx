import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../context/AuthContext';
import { StaffConsolePage } from '../pages/StaffConsolePage';
import * as apiModule from '../services/api';
import type { ChaosLabState } from '../types/chaos';

vi.mock('../services/socket', () => ({
  getSocket: () => ({
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
  }),
}));

const mockAdmin = {
  id: 'admin-1',
  name: 'Dr. Arvind Kulkarni (Admin)',
  email: 'admin@sanjeevani.demo',
  role: 'admin' as const,
};

const baseChaosState: ChaosLabState = {
  session: {
    status: 'ACTIVE',
    mode: 'single',
    outage_mode: false,
    active_disruption_count: 0,
    active_disruptions: [],
    baseline_snapshot: {
      active_patients: 6,
      waiting_patients: 5,
      in_consultation: 1,
      predicted_consultation_time_min: 12.0,
      estimated_waiting_time_min: 28.0,
      max_waiting_time_min: 54.0,
      patient_arrival_eta_ist: '10:15 AM',
      recommended_departure_ist: '09:40 AM',
      doctor_availability: '2/2 Operational (0 Paused/Unavailable)',
      doctors_available: 2,
      doctors_paused: 0,
      prediction_sources: ['ml_model_research'],
      live_prediction_status: 'ml_model_research',
      queue_status: 'Nominal',
      notifications_total: 0,
      captured_at: '2026-11-29T04:00:00Z',
    },
    last_comparison: null,
  },
  metrics: {
    active_patients: 6,
    waiting_patients: 5,
    in_consultation: 1,
    predicted_consultation_time_min: 12.0,
    estimated_waiting_time_min: 28.0,
    max_waiting_time_min: 54.0,
    patient_arrival_eta_ist: '10:15 AM',
    recommended_departure_ist: '09:40 AM',
    doctor_availability: '2/2 Operational (0 Paused/Unavailable)',
    doctors_available: 2,
    doctors_paused: 0,
    prediction_sources: ['ml_model_research'],
    live_prediction_status: 'ml_model_research',
    queue_status: 'Nominal',
    notifications_total: 0,
    captured_at: '2026-11-29T04:00:00Z',
  },
  doctors: [
    {
      id: 'd1',
      user_id: 'du1',
      hospital_id: 'h1',
      department_id: 'dep1',
      department_name: 'Oncology & Internal Medicine',
      name: 'Dr. Kavita Deshmukh',
      specialization: 'Oncology',
      room: 'OPD Room 204',
      status: 'AVAILABLE',
    },
  ],
  queue: [
    {
      id: 'q1',
      appointment_id: 'a1',
      patient_id: 'p1',
      patient_name: 'Arjun Nair (Sim)',
      doctor_id: 'd1',
      doctor_name: 'Dr. Kavita Deshmukh',
      appointment_date: '2026-11-29',
      slot_label: '10:30 AM',
      token_number: 3,
      visit_type: 'appointment',
      visit_no: 1,
      status: 'WAITING',
      queue_position: 1,
      predicted_duration_min: 12.0,
      lower_bound_min: 8.0,
      upper_bound_min: 17.0,
      model_version: '1.0.0-hangu-cqr',
      estimated_wait_minutes: 15,
      estimated_consultation_start_ist: '10:15 AM',
      recommended_departure_ist: '09:40 AM',
    },
  ],
  notifications: [],
  events: [
    {
      event_id: 'SIM-INIT0001',
      scenario_id: 'sandbox_reset',
      scenario_name: 'Sandbox Initialized / Reset',
      category: 'System Control',
      severity: 'low',
      status: 'RECOVERED',
      params: {},
      affected_patients_count: 0,
      notifications_generated: 0,
      why_changed: ['Isolated Chaos Lab sandbox synchronized cleanly from clinic state.'],
      pipeline_breakdown: {
        ml_prediction: 'Ready',
        rule_based_queue_recalculation: 'Baseline queue calculated cleanly',
        operational_event_processing: 'Sandbox initialized',
        notification_delivery: 'Zero patient notifications sent',
      },
      timestamp: '2026-11-29T04:00:00Z',
    },
  ],
  scenarios: [
    {
      id: 'doctor_suddenly_unavailable',
      category: 'Doctor Availability',
      name: 'Doctor Suddenly Unavailable',
      description: 'Doctor is pulled away for emergency.',
      severity: 'critical',
      default_params: { duration_min: 25, reason: 'Emergency' },
      expected_response: 'Recalculates queue & notifies patients.',
    },
    {
      id: 'unexpected_traffic_congestion',
      category: 'Patient Arrival',
      name: 'Unexpected Traffic Congestion',
      description: 'Road slowdown delays arrival.',
      severity: 'high',
      default_params: { extra_travel_minutes: 25 },
      expected_response: 'Flags at-risk arrivals.',
    },
    {
      id: 'unexpected_patient_surge',
      category: 'Hospital Capacity',
      name: 'Unexpected Patient Surge',
      description: 'Sudden influx of walk-in patients.',
      severity: 'critical',
      default_params: { surge_count: 4 },
      expected_response: 'Enqueues surge patients with ML durations.',
    },
    {
      id: 'server_network_failure',
      category: 'Technical Resilience',
      name: 'Hospital Server / Network Failure',
      description: 'Simulates ML/network outage.',
      severity: 'critical',
      default_params: { simulate_outage: true },
      expected_response: 'Uses fallback duration safely.',
    },
  ],
  perfect_storm_sequence: [{ scenario_id: 'unexpected_patient_surge', params: { surge_count: 3 } }],
};

describe('OPD Chaos Lab Command Center UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    sessionStorage.setItem('sanjeevani_token', 'fake-admin-jwt');
    vi.spyOn(apiModule.authApi, 'me').mockResolvedValue({ user: mockAdmin, doctor: null });
    vi.spyOn(apiModule.directoryApi, 'health').mockResolvedValue({ status: 'ok', demo_mode: true });
    vi.spyOn(apiModule.directoryApi, 'doctors').mockResolvedValue(baseChaosState.doctors);
    vi.spyOn(apiModule.queueApi, 'list').mockResolvedValue({ queue: [] });
    vi.spyOn(apiModule.predictionsApi, 'modelStatus').mockResolvedValue({
      adaptive_model: { model_available: false, valid_completed_records: 0, min_records_required: 20 },
    });
    vi.spyOn(apiModule.chaosApi, 'getState').mockResolvedValue(baseChaosState);
  });

  it('renders command center header, telemetry, all 4 scenario categories, and before/after response on trigger', async () => {
    const afterState: ChaosLabState = {
      ...baseChaosState,
      session: {
        ...baseChaosState.session,
        active_disruption_count: 1,
        active_disruptions: ['doctor_suddenly_unavailable'],
      },
      metrics: {
        ...baseChaosState.metrics,
        estimated_waiting_time_min: 53.0,
        queue_status: 'Paused / Disrupted',
      },
      notifications: [
        {
          id: 'n-sim-1',
          user_id: 'p1',
          type: 'doctor_paused',
          title: 'Doctor Temporarily Unavailable',
          message: 'Dr. Kavita Deshmukh is temporarily unavailable (Emergency, ~25 min). Token #3 consultation moved to 10:40 AM.',
          is_simulated: true,
          delivery_mode: 'simulated_sandbox_delivery',
          created_at: '2026-11-29T04:01:00Z',
        },
      ],
    };

    const triggerSpy = vi.spyOn(apiModule.chaosApi, 'trigger').mockResolvedValue({
      comparison: {
        event_id: 'SIM-9999AAAA',
        scenario_id: 'doctor_suddenly_unavailable',
        scenario_name: 'Doctor Suddenly Unavailable',
        before: baseChaosState.metrics,
        after: afterState.metrics,
        affected_patients_count: 5,
        affected_patients: [
          {
            queue_entry_id: 'q1',
            token_number: 3,
            patient_name: 'Arjun Nair (Sim)',
            change_type: 'shifted_or_updated',
            wait_before: 15,
            wait_after: 40,
            eta_before: '10:15 AM',
            eta_after: '10:40 AM',
            change_summary: 'Wait 15m -> 40m',
          },
        ],
        why_changed: ['Dr. Kavita Deshmukh transitioned to EMERGENCY, adding 25 min overhead.'],
        notification_status: 'Generated 5 simulated patient notifications',
        pipeline_breakdown: {
          ml_prediction: 'Not triggered by this scenario',
          rule_based_queue_recalculation: 'Added +25 min overhead',
          operational_event_processing: 'Doctor marked EMERGENCY',
          notification_delivery: 'Generated 5 simulated alerts',
        },
        generated_notifications: afterState.notifications,
      },
      state: afterState,
    });

    const user = userEvent.setup();
    render(
      <AuthProvider>
        <MemoryRouter>
          <StaffConsolePage initialTab="chaos-lab" />
        </MemoryRouter>
      </AuthProvider>
    );

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'OPD Chaos Lab' })).toBeInTheDocument()
    );
    expect(screen.getByText(/Hospital Failure & Resilience Simulator/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Doctor Availability' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Patient Arrival' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hospital Capacity' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Technical Resilience' })).toBeInTheDocument();

    // Trigger first scenario
    const triggerButtons = screen.getAllByText('Trigger');
    await user.click(triggerButtons[0]);

    await waitFor(() => expect(triggerSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByLabelText('Live Response Comparison')).toBeInTheDocument());
    expect(screen.getByText(/5 Affected Patient\(s\)/)).toBeInTheDocument();
    expect(screen.getByText(/Affected Patient Records/)).toBeInTheDocument();
    expect(screen.getByText('Wait 15m -> 40m')).toBeInTheDocument();
    expect(screen.queryByText('Patient Notification Preview')).not.toBeInTheDocument();
  });

  it('supports switching to Perfect Storm mode and triggering the 5-stage sequence', async () => {
    const stormSpy = vi.spyOn(apiModule.chaosApi, 'perfectStorm').mockResolvedValue({
      comparison: {
        event_id: 'BATCH-STORM1',
        scenario_id: 'perfect_storm',
        scenario_name: 'Perfect Storm Sequence',
        before: baseChaosState.metrics,
        after: { ...baseChaosState.metrics, active_patients: 9, estimated_waiting_time_min: 72.0 },
        affected_patients_count: 8,
        affected_patients: [],
        why_changed: ['Combined surge, unavailability, traffic, overrun, and lab delay applied.'],
        notification_status: 'Generated 12 isolated notifications',
        pipeline_breakdown: {
          ml_prediction: 'Scored 3 surge patients',
          rule_based_queue_recalculation: 'Full cascade recalculated',
          operational_event_processing: 'Multi-stage completed',
          notification_delivery: 'Generated 12 sandbox notifications',
        },
        generated_notifications: [],
      },
      state: baseChaosState,
    });

    const user = userEvent.setup();
    render(
      <AuthProvider>
        <MemoryRouter>
          <StaffConsolePage initialTab="chaos-lab" />
        </MemoryRouter>
      </AuthProvider>
    );

    await waitFor(() => expect(screen.getByText('C. Perfect Storm')).toBeInTheDocument());
    await user.click(screen.getByText('C. Perfect Storm'));
    await user.click(screen.getByText('Unleash Perfect Storm (5 Stages)'));

    await waitFor(() => expect(stormSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText(/Perfect Storm Sequence/)).toBeInTheDocument());
  });
});
