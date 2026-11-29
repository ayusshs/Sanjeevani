export interface LiveSlideSystemStatus {
  model_status: 'Loaded' | 'Unavailable';
  model_name: string | null;
  model_version: string | null;
  active_strategy: string | null;
  dataset_name: string;
  last_inference_at: string | null;
  last_prediction_id: string | null;
  inference_latency_ms: number | null;
  demo_mode: boolean;
  database_mode: string;
  environment_label: string;
  queue_status: string;
  current_opd_time_ist: string | null;
  pause_overhead_min: number;
}

export interface LiveSlideDoctor {
  id: string;
  name: string;
  department_name: string;
  room: string;
  status: string;
  pause_reason?: string | null;
  expected_pause_duration_min?: number;
}

export interface LiveSlideTimelinePoint {
  token_number: number;
  token_label: string;
  anonymized_label: string;
  status: string;
  wait_minutes: number;
  consult_minutes: number;
  lower_bound_min: number;
  upper_bound_min: number;
  estimated_start_ist: string | null;
  travel_duration_min: number | null;
  recommended_departure_ist: string | null;
  should_leave_now: boolean;
  is_late: boolean;
  prediction_source?: string;
}

export interface LiveSlideDepartureWindow {
  token_number: number;
  token_label: string;
  anonymized_label: string;
  estimated_start_ist: string | null;
  travel_duration_min: number | null;
  arrival_buffer_min: number | null;
  recommended_departure_ist: string | null;
  should_leave_now: boolean;
  is_late: boolean;
}

export interface LiveSlideAccuracyPoint {
  token_number: number;
  token_label: string;
  anonymized_label: string;
  status: string;
  predicted_duration_min: number;
  lower_bound_min: number;
  upper_bound_min: number;
  actual_duration_min: number | null;
  abs_error_min: number | null;
}

export interface LiveSlideBaselineItem {
  model_name: string;
  test_mae: number;
  test_rmse: number;
  is_selected: boolean;
}

export interface LiveSlideFeatureDriver {
  feature: string;
  label: string;
  value: number;
  unit: string;
}

export interface LiveSlideState {
  system_status: LiveSlideSystemStatus;
  doctors: LiveSlideDoctor[];
  selected_doctor: LiveSlideDoctor | null;
  latest_pipeline_action: {
    prediction: {
      prediction_id?: string;
      model_name?: string;
      model_version?: string;
      predicted_duration_min?: number;
      lower_bound_min?: number;
      upper_bound_min?: number;
      inference_latency_ms?: number;
      prediction_source?: string;
      created_at?: string;
    } | null;
    next_waiting_token: LiveSlideTimelinePoint | null;
    in_consultation_token: string | null;
    latest_doctor_event: {
      status?: string;
      reason?: string;
      created_at?: string;
    } | null;
  };
  queue_timeline: LiveSlideTimelinePoint[];
  departure_windows: LiveSlideDepartureWindow[];
  accuracy_series: LiveSlideAccuracyPoint[];
  observed_metrics: {
    label: string;
    is_synthetic_demo: boolean;
    completed_count: number;
    observed_mae: number | null;
    observed_medae: number | null;
    within_5_min_pct: number | null;
    interval_coverage_pct: number | null;
  };
  offline_evaluation: {
    label: string;
    dataset_name: string;
    model_name: string | null;
    model_version: string | null;
    mae: number | null;
    rmse: number | null;
    r2: number | null;
    medae: number | null;
    empirical_coverage_pct: number | null;
    baseline_comparison: LiveSlideBaselineItem[];
  };
  feature_drivers: {
    source: string;
    items: LiveSlideFeatureDriver[];
    schema_fallback: Array<{ feature: string; label: string }>;
  };
}
