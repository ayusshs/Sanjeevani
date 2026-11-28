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
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('sanjeevani_token'));
  const [loading, setLoading] = useState<boolean>(true);

  const refreshProfile = useCallback(async () => {
    const saved = localStorage.getItem('sanjeevani_token');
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
      localStorage.removeItem('sanjeevani_token');
      setToken(null);
      setUser(null);
      setDoctor(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshProfile();
  }, [refreshProfile]);

  const login = async (email: string, password: string) => {
    const data = await authApi.login(email, password);
    localStorage.setItem('sanjeevani_token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);
    setDoctor(data.doctor || null);
    getSocket().emit('join_user', { user_id: data.user.id });
    return data.user as User;
  };

  const register = async (payload: Record<string, unknown>) => {
    const data = await authApi.register(payload);
    localStorage.setItem('sanjeevani_token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);
    setDoctor(null);
    getSocket().emit('join_user', { user_id: data.user.id });
    return data.user as User;
  };

  const logout = () => {
    localStorage.removeItem('sanjeevani_token');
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
