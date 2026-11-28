import type { Doctor, QueueEntry } from './index';

export type ChaosSeverity = 'low' | 'medium' | 'high' | 'critical';
export type ChaosSimulationMode = 'single' | 'multiple' | 'perfect_storm';

export interface ChaosScenario {
  id: string;
  category:
    | 'Doctor Availability'
    | 'Patient Arrival'
    | 'Hospital Capacity'
    | 'Technical Resilience';
  name: string;
  description: string;
  severity: ChaosSeverity;
  default_params: Record<string, string | number | boolean>;
  expected_response: string;
}

export interface ChaosMetricsSnapshot {
  active_patients: number;
  waiting_patients: number;
  in_consultation: number;
  predicted_consultation_time_min: number;
  estimated_waiting_time_min: number;
  max_waiting_time_min: number;
  patient_arrival_eta_ist: string;
  recommended_departure_ist: string;
  doctor_availability: string;
  doctors_available: number;
  doctors_paused: number;
  prediction_sources: string[];
  live_prediction_status: string;
  queue_status: string;
  notifications_total: number;
  captured_at: string;
}

export interface ChaosAffectedPatient {
  queue_entry_id: string;
  token_number?: number;
  patient_name?: string;
  change_type: string;
  status_before?: string;
  status_after?: string;
  wait_before?: number | null;
  wait_after?: number | null;
  eta_before?: string | null;
  eta_after?: string | null;
  departure_before?: string | null;
  departure_after?: string | null;
  duration_before?: number | null;
  duration_after?: number | null;
  travel_before?: number | null;
  travel_after?: number | null;
  change_summary?: string;
}

export interface ChaosNotification {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  is_simulated?: boolean;
  delivery_mode?: string;
  channels?: string[];
  created_at: string;
}

export interface ChaosPipelineBreakdown {
  ml_prediction: string;
  rule_based_queue_recalculation: string;
  operational_event_processing: string;
  notification_delivery: string;
}

export interface ChaosComparisonResult {
  event_id: string;
  scenario_id: string;
  scenario_name: string;
  before: ChaosMetricsSnapshot;
  after: ChaosMetricsSnapshot;
  affected_patients_count: number;
  affected_patients: ChaosAffectedPatient[];
  why_changed: string[];
  notification_status: string;
  pipeline_breakdown: ChaosPipelineBreakdown;
  generated_notifications: ChaosNotification[];
}

export interface ChaosTimelineEvent {
  event_id: string;
  scenario_id: string;
  scenario_name: string;
  category: string;
  severity: ChaosSeverity;
  status: string;
  params: Record<string, unknown>;
  affected_patients_count: number;
  notifications_generated: number;
  why_changed: string[];
  pipeline_breakdown: ChaosPipelineBreakdown;
  timestamp: string;
}

export interface ChaosSessionInfo {
  status: 'ACTIVE' | 'PAUSED' | 'DEGRADED';
  mode: ChaosSimulationMode;
  outage_mode: boolean;
  active_disruption_count: number;
  active_disruptions: string[];
  baseline_snapshot: ChaosMetricsSnapshot;
  last_comparison: ChaosComparisonResult | null;
}

export interface ChaosLabState {
  session: ChaosSessionInfo;
  metrics: ChaosMetricsSnapshot;
  doctors: Doctor[];
  queue: QueueEntry[];
  notifications: ChaosNotification[];
  events: ChaosTimelineEvent[];
  scenarios: ChaosScenario[];
  perfect_storm_sequence: Array<{ scenario_id: string; params: Record<string, unknown> }>;
}
