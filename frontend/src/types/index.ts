export type UserRole = 'patient' | 'doctor' | 'admin';

export type DoctorStatus = 'AVAILABLE' | 'BUSY' | 'PAUSED' | 'EMERGENCY' | 'COMPLETED';

export type QueueStatus =
  | 'WAITING'
  | 'CHECKED_IN'
  | 'IN_CONSULTATION'
  | 'DELAYED'
  | 'EMERGENCY'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'CANCELLED';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  gender?: 'F' | 'M';
  address_tier?: string;
  travel_history_consent?: boolean;
  default_travel_minutes?: number;
  is_synthetic_demo?: boolean;
}

export interface Hospital {
  id: string;
  name: string;
  code: string;
  city: string;
  address: string;
  latitude?: number;
  longitude?: number;
}

export interface Department {
  id: string;
  hospital_id: string;
  name: string;
  code: string;
  floor: string;
}

export interface Doctor {
  id: string;
  user_id: string;
  hospital_id: string;
  department_id: string;
  department_name: string;
  name: string;
  specialization: string;
  room: string;
  status: DoctorStatus;
  pause_reason?: string | null;
  expected_pause_duration_min?: number;
  waiting_count?: number;
  current_patient?: QueueEntry | null;
}

export interface QueueEntry {
  id: string;
  appointment_id: string;
  patient_id: string;
  patient_name: string;
  patient_display_name?: string;
  hospital_id?: string;
  department_id?: string;
  doctor_id: string;
  doctor_name: string;
  appointment_date: string;
  slot_label: string;
  token_number: number;
  visit_type: string;
  visit_no: number;
  status: QueueStatus;
  is_emergency?: boolean;
  queue_position: number | null;
  patients_ahead?: number | null;
  predicted_duration_min: number;
  lower_bound_min: number;
  upper_bound_min: number;
  model_version: string;
  estimated_wait_minutes?: number | null;
  estimated_consultation_start?: string | null;
  estimated_consultation_start_ist?: string | null;
  eta_lower_start_ist?: string | null;
  eta_upper_start_ist?: string | null;
  travel_duration_min?: number;
  travel_source?: string;
  arrival_buffer_min?: number;
  recommended_departure_time?: string | null;
  recommended_departure_ist?: string | null;
  minutes_until_departure?: number | null;
  should_leave_now?: boolean;
  is_late?: boolean;
  pause_overhead_min?: number;
  actual_duration_min?: number;
  is_synthetic_demo?: boolean;
  confirmed_symptom_text?: string;
  problem_description?: string;
  prediction_source?: string;
  prediction_label?: string;
}

export interface Appointment {
  id: string;
  patient_id: string;
  patient_name: string;
  hospital_id: string;
  hospital_name?: string;
  hospital_address?: string;
  department_id: string;
  department_name?: string;
  doctor_id: string;
  doctor_name: string;
  appointment_date: string;
  slot_label: string;
  visit_type: string;
  token_number: number;
  status: string;
  predicted_duration_min: number;
  lower_bound_min: number;
  upper_bound_min: number;
  travel_duration_min: number;
  travel_source: string;
  arrival_buffer_min: number;
  confirmed_symptom_text?: string;
  problem_description?: string;
  prediction_source?: string;
  prediction_label?: string;
  queue_entry?: QueueEntry | null;
}

export interface AppNotification {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

export interface TravelLocationEstimate {
  routing_available: boolean;
  uses_live_traffic: boolean;
  travel_duration_min: number | null;
  distance_km: number;
  travel_source: string;
  condition_label: string;
}
