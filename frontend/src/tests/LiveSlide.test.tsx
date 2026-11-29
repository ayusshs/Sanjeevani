import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveSlidePage } from '../pages/LiveSlidePage';
import * as apiModule from '../services/api';
import type { LiveSlideState } from '../types/liveSlide';

vi.mock('../services/socket', () => ({
  getSocket: () => ({
    on: vi.fn(),
    off: vi.fn(),
    emit: vi.fn(),
  }),
}));

vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BarChart: ({ children }: { children: ReactNode }) => <div data-testid="live-bar-chart">{children}</div>,
  ComposedChart: ({ children }: { children: ReactNode }) => <div data-testid="accuracy-chart">{children}</div>,
  Area: () => <div />,
  Line: () => <div />,
  Bar: () => <div />,
  Cell: () => <div />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  Legend: () => <div />,
}));

const mockSlideState: LiveSlideState = {
  system_status: {
    model_status: 'Loaded',
    model_name: 'Random_Forest',
    model_version: '1.0.0-hangu-cqr',
    active_strategy: 'hangu_research_ml_model',
    dataset_name: 'Hangu Open Data (Data.csv)',
    last_inference_at: '2026-11-29T04:40:00Z',
    last_prediction_id: 'PRED-1234ABCD',
    inference_latency_ms: 8.4,
    demo_mode: true,
    database_mode: 'mongomock_demo',
    environment_label: 'Demo environment — synthetic records',
    queue_status: 'Normal',
    current_opd_time_ist: '10:30 AM',
    pause_overhead_min: 0,
  },
  doctors: [
    {
      id: 'd1',
      name: 'Dr. Kavita Deshmukh',
      department_name: 'Oncology',
      room: 'OPD Room 204',
      status: 'BUSY',
    },
  ],
  selected_doctor: {
    id: 'd1',
    name: 'Dr. Kavita Deshmukh',
    department_name: 'Oncology',
    room: 'OPD Room 204',
    status: 'BUSY',
  },
  latest_pipeline_action: {
    prediction: {
      prediction_id: 'PRED-1234ABCD',
      model_name: 'Random_Forest',
      model_version: '1.0.0-hangu-cqr',
      predicted_duration_min: 14.2,
      lower_bound_min: 9.0,
      upper_bound_min: 19.5,
      inference_latency_ms: 8.4,
      created_at: '2026-11-29T04:40:00Z',
    },
    next_waiting_token: {
      token_number: 10,
      token_label: '#10',
      anonymized_label: '#10 Ananya S.',
      status: 'WAITING',
      wait_minutes: 45,
      consult_minutes: 14.2,
      lower_bound_min: 9.0,
      upper_bound_min: 19.5,
      estimated_start_ist: '11:15 AM',
      travel_duration_min: 35,
      recommended_departure_ist: '10:35 AM',
      should_leave_now: false,
      is_late: false,
    },
    in_consultation_token: '#2',
    latest_doctor_event: null,
  },
  queue_timeline: [
    {
      token_number: 10,
      token_label: '#10',
      anonymized_label: '#10 Ananya S.',
      status: 'WAITING',
      wait_minutes: 45,
      consult_minutes: 14.2,
      lower_bound_min: 9.0,
      upper_bound_min: 19.5,
      estimated_start_ist: '11:15 AM',
      travel_duration_min: 35,
      recommended_departure_ist: '10:35 AM',
      should_leave_now: false,
      is_late: false,
    },
  ],
  departure_windows: [
    {
      token_number: 10,
      token_label: '#10',
      anonymized_label: '#10 Ananya S.',
      estimated_start_ist: '11:15 AM',
      travel_duration_min: 35,
      arrival_buffer_min: 5,
      recommended_departure_ist: '10:35 AM',
      should_leave_now: false,
      is_late: false,
    },
  ],
  accuracy_series: [
    {
      token_number: 1,
      token_label: '#1',
      anonymized_label: '#1 Ramesh K.',
      status: 'COMPLETED',
      predicted_duration_min: 12.0,
      lower_bound_min: 7.0,
      upper_bound_min: 17.0,
      actual_duration_min: 11.5,
      abs_error_min: 0.5,
    },
  ],
  observed_metrics: {
    label: 'Demo observations — synthetic data',
    is_synthetic_demo: true,
    completed_count: 1,
    observed_mae: 0.5,
    observed_medae: 0.5,
    within_5_min_pct: 100,
    interval_coverage_pct: 100,
  },
  offline_evaluation: {
    label: 'Offline held-out evaluation (1,412 test visits)',
    dataset_name: 'Hangu Open Data (Data.csv)',
    model_name: 'Random_Forest',
    model_version: '1.0.0-hangu-cqr',
    mae: 4.5853,
    rmse: 6.1128,
    r2: 0.0651,
    medae: 3.7001,
    empirical_coverage_pct: 80.24,
    baseline_comparison: [
      { model_name: 'Baseline_Mean', test_mae: 4.8423, test_rmse: 6.3399, is_selected: false },
      { model_name: 'Random_Forest', test_mae: 4.5853, test_rmse: 6.1128, is_selected: true },
    ],
  },
  feature_drivers: {
    source: 'TreeSHAP (Latest Prediction)',
    items: [{ feature: 'hist_avg_duration_min', label: "Patient's historical avg", value: 1.4, unit: 'min' }],
    schema_fallback: [],
  },
};

describe('Sanjeevani Live AI & Queue Telemetry Slide', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(apiModule.liveSlideApi, 'getState').mockResolvedValue(mockSlideState);
  });

  it('renders graph-first telemetry slide with real queue timeline, accuracy proof, baseline comparison, and leave-home windows', async () => {
    render(
      <MemoryRouter>
        <LiveSlidePage />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: /Sanjeevani Model Decoder & Live Queue/ })).toBeInTheDocument()
    );
    expect(screen.getByText(/PRED-1234ABCD • 14.2m/)).toBeInTheDocument();
    expect(screen.getByText(/1\. Model Accuracy: Predicted vs\. Actual/)).toBeInTheDocument();
    expect(screen.getByText(/2\. Inside the Model: What Features Drive It/)).toBeInTheDocument();
    expect(screen.getByText(/3\. Live Queue Cascade/)).toBeInTheDocument();
    expect(screen.getByTestId('accuracy-chart')).toBeInTheDocument();
    expect(screen.getAllByTestId('live-bar-chart').length).toBeGreaterThanOrEqual(3);
  });
});
