import { useCallback, useEffect, useState } from 'react';
import { directoryApi, queueApi } from '../services/api';
import { getSocket } from '../services/socket';
import type { Doctor, QueueEntry } from '../types';

export function useLiveQueue(selectedDoctorId?: string) {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string>('');

  const refresh = useCallback(async () => {
    try {
      const [docs, qRes] = await Promise.all([
        directoryApi.doctors(),
        queueApi.list(selectedDoctorId),
      ]);
      setDoctors(docs);
      setQueue(qRes.queue || []);
      setLastUpdated(new Date().toLocaleTimeString());
    } finally {
      setLoading(false);
    }
  }, [selectedDoctorId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    const socket = getSocket();
    const onRefresh = () => {
      refresh();
    };
    const events = [
      'queue_updated',
      'doctor_status_changed',
      'doctor_paused',
      'doctor_resumed',
      'consultation_started',
      'consultation_completed',
      'eta_updated',
    ];
    events.forEach((ev) => socket.on(ev, onRefresh));
    return () => {
      events.forEach((ev) => socket.off(ev, onRefresh));
    };
  }, [refresh]);

  return { doctors, queue, loading, lastUpdated, refresh };
}
