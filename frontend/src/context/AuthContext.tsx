import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { authApi } from '../services/api';
import { getSocket } from '../services/socket';
import type { Doctor, User } from '../types';

interface AuthContextValue {
  user: User | null;
  doctor: Doctor | null;
  token: string | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<User>;
  register: (payload: Record<string, unknown>) => Promise<User>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [token, setToken] = useState<string | null>(() => sessionStorage.getItem('sanjeevani_token'));
  const [loading, setLoading] = useState<boolean>(true);

  const refreshProfile = useCallback(async () => {
    const saved = sessionStorage.getItem('sanjeevani_token');
    if (!saved) {
      setUser(null);
      setDoctor(null);
      setLoading(false);
      return;
    }
    try {
      const data = await authApi.me();
      setUser(data.user);
      setDoctor(data.doctor || null);
      getSocket().emit('join_user', { user_id: data.user.id });
      if (data.doctor?.id) {
        getSocket().emit('join_doctor', { doctor_id: data.doctor.id });
      }
    } catch {
      sessionStorage.removeItem('sanjeevani_token');
      setToken(null);
      setUser(null);
      setDoctor(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.resolve().then(() => {
      if (!cancelled) void refreshProfile();
    });
    return () => {
      cancelled = true;
    };
  }, [refreshProfile]);

  const login = async (email: string, password: string) => {
    const data = await authApi.login(email, password);
    const socket = getSocket();
    if (user?.id && user.id !== data.user.id) {
      socket.emit('leave_user', { user_id: user.id });
    }
    if (doctor?.id && doctor.id !== data.doctor?.id) {
      socket.emit('leave_doctor', { doctor_id: doctor.id });
    }
    sessionStorage.setItem('sanjeevani_token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);
    setDoctor(data.doctor || null);
    socket.emit('join_user', { user_id: data.user.id });
    if (data.doctor?.id) {
      socket.emit('join_doctor', { doctor_id: data.doctor.id });
    }
    return data.user as User;
  };

  const register = async (payload: Record<string, unknown>) => {
    const data = await authApi.register(payload);
    const socket = getSocket();
    if (user?.id && user.id !== data.user.id) {
      socket.emit('leave_user', { user_id: user.id });
    }
    if (doctor?.id) {
      socket.emit('leave_doctor', { doctor_id: doctor.id });
    }
    sessionStorage.setItem('sanjeevani_token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);
    setDoctor(null);
    socket.emit('join_user', { user_id: data.user.id });
    return data.user as User;
  };

  const logout = () => {
    const socket = getSocket();
    if (user?.id) {
      socket.emit('leave_user', { user_id: user.id });
    }
    if (doctor?.id) {
      socket.emit('leave_doctor', { doctor_id: doctor.id });
    }
    sessionStorage.removeItem('sanjeevani_token');
    setToken(null);
    setUser(null);
    setDoctor(null);
  };

  return (
    <AuthContext.Provider value={{ user, doctor, token, loading, login, register, logout, refreshProfile }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
