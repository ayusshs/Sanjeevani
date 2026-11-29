import { useCallback, useEffect, useRef, useState } from 'react';
import { directoryApi, queueApi } from '../services/api';
import { getSocket } from '../services/socket';
import type { Doctor, QueueEntry } from '../types';

export function useLiveQueue(selectedDoctorId?: string) {
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<string>('');
  const debounceRef = useRef<number | null>(null);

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
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void refresh();
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  useEffect(() => {
    const socket = getSocket();
    const onRefresh = () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        void refresh();
      }, 250);
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        void refresh();
      }
    };
    const events = [
      'queue_updated',
      'doctor_status_changed',
      'doctor_paused',
      'doctor_resumed',
      'consultation_started',
      'consultation_completed',
      'eta_updated',
      'connect',
    ];
    events.forEach((ev) => socket.on(ev, onRefresh));
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      events.forEach((ev) => socket.off(ev, onRefresh));
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [refresh]);

  return { doctors, queue, loading, lastUpdated, refresh };
}
