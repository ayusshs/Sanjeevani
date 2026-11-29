import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || '';

export const api = axios.create({
  baseURL: `${API_BASE_URL}/api`,
  headers: { 'Content-Type': 'application/json' },
  timeout: 30000,
});

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('sanjeevani_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export const authApi = {
  login: (email: string, password: string) =>
    api.post('/auth/login', { email, password }).then((r) => r.data),
  register: (payload: Record<string, unknown>) =>
    api.post('/auth/register', payload).then((r) => r.data),
  me: () => api.get('/auth/me').then((r) => r.data),
};

export const directoryApi = {
  hospitals: () => api.get('/hospitals').then((r) => r.data.hospitals),
  departments: (hospitalId?: string) =>
    api.get('/departments', { params: hospitalId ? { hospital_id: hospitalId } : {} }).then((r) => r.data.departments),
  doctors: (departmentId?: string) =>
    api.get('/doctors', { params: departmentId ? { department_id: departmentId } : {} }).then((r) => r.data.doctors),
  health: () => api.get('/health').then((r) => r.data),
  resetDemo: () => api.post('/demo/reset').then((r) => r.data),
};

export const appointmentsApi = {
  slots: () => api.get('/appointments/slots').then((r) => r.data.slots),
  list: (mine = false) =>
    api.get('/appointments', { params: mine ? { mine: 1 } : {} }).then((r) => r.data.appointments),
  create: (payload: Record<string, unknown>) =>
    api.post('/appointments', payload).then((r) => r.data),
  update: (id: string, payload: Record<string, unknown>) =>
    api.patch(`/appointments/${id}`, payload).then((r) => r.data.appointment),
  cancel: (id: string) => api.delete(`/appointments/${id}`).then((r) => r.data),
  transcribeAudio: (audioBlob: Blob, filename = 'symptom-recording.webm') => {
    const formData = new FormData();
    formData.append('audio', audioBlob, filename);
    return api
      .post('/appointments/transcribe-audio', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 30000,
      })
      .then((r) => r.data);
  },
};

export const predictionsApi = {
  waitTime: (payload: Record<string, unknown>) =>
    api.post('/predictions/wait-time', payload).then((r) => r.data),
  consultationDuration: (payload: Record<string, unknown>) =>
    api.post('/predictions/consultation-duration', payload).then((r) => r.data),
  modelStatus: () => api.get('/predictions/model-status').then((r) => r.data),
  retrain: (sync = false) =>
    api.post('/predictions/retrain', { force: true, sync }).then((r) => r.data),
};

export const chaosApi = {
  getState: () => api.get('/chaos/state').then((r) => r.data),
  trigger: (scenarioId: string, params: Record<string, unknown> = {}, requestId?: string) =>
    api.post('/chaos/trigger', { scenario_id: scenarioId, params, request_id: requestId }).then((r) => r.data),
  runMultiple: (
    scenarios: Array<{ scenario_id: string; params: Record<string, unknown> }>,
    requestId?: string
  ) => api.post('/chaos/run-multiple', { scenarios, request_id: requestId }).then((r) => r.data),
  perfectStorm: (requestId?: string) =>
    api.post('/chaos/perfect-storm', { request_id: requestId }).then((r) => r.data),
  pause: () => api.post('/chaos/pause').then((r) => r.data),
  resume: () => api.post('/chaos/resume').then((r) => r.data),
  recover: () => api.post('/chaos/recover').then((r) => r.data),
  reset: () => api.post('/chaos/reset').then((r) => r.data),
};

export const liveSlideApi = {
  getState: (doctorId?: string) =>
    api
      .get('/live-slide/state', { params: doctorId ? { doctor_id: doctorId } : {} })
      .then((r) => r.data),
};

export const travelApi = {
  estimateFromLocation: (originLat: number, originLng: number, hospitalId?: string) =>
    api
      .post('/travel/estimate', {
        origin_lat: originLat,
        origin_lng: originLng,
        hospital_id: hospitalId,
      })
      .then((r) => r.data),
};

export const queueApi = {
  list: (doctorId?: string) =>
    api.get('/queue', { params: doctorId ? { doctor_id: doctorId } : {} }).then((r) => r.data),
  checkIn: (entryId: string) => api.post(`/queue/${entryId}/check-in`).then((r) => r.data),
  updateStatus: (entryId: string, status: string) =>
    api.patch(`/queue/${entryId}/status`, { status }).then((r) => r.data),
};

export const doctorActionsApi = {
  startConsultation: (doctorId: string, queueEntryId?: string) =>
    api
      .post(`/doctors/${doctorId}/start-consultation`, queueEntryId ? { queue_entry_id: queueEntryId } : {})
      .then((r) => r.data),
  completeConsultation: (doctorId: string) =>
    api.post(`/doctors/${doctorId}/complete-consultation`).then((r) => r.data),
  pause: (doctorId: string, reason: string, expectedDurationMin: number) =>
    api
      .post(`/doctors/${doctorId}/pause`, {
        reason,
        expected_duration_min: expectedDurationMin,
      })
      .then((r) => r.data),
  resume: (doctorId: string) => api.post(`/doctors/${doctorId}/resume`).then((r) => r.data),
};

export const notificationsApi = {
  list: () => api.get('/notifications').then((r) => r.data),
  markRead: (id: string) => api.patch(`/notifications/${id}/read`).then((r) => r.data),
  markAllRead: () => api.post('/notifications/read-all').then((r) => r.data),
};
