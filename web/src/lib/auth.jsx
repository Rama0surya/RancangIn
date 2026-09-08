import { createContext, useContext, useCallback, useEffect, useMemo, useState } from 'react';
import { get, post } from './api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, config: null, error: '' });

  const refresh = useCallback(async () => {
    try {
      const config = await get('/api/auth/config');
      setState({ loading: false, user: config.user, config, error: '' });
      return config;
    } catch (err) {
      // Server mati atau belum siap: halaman tetap dirender dengan pesan yang jelas.
      setState({ loading: false, user: null, config: null, error: err.message });
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const value = useMemo(
    () => ({
      ...state,
      refresh,
      async signIn(email, password) {
        const { user } = await post('/api/auth/login', { email, password });
        setState((s) => ({ ...s, user }));
        return user;
      },
      async signUp(payload) {
        const { user } = await post('/api/auth/signup', payload);
        setState((s) => ({ ...s, user }));
        return user;
      },
      async signOut() {
        await post('/api/auth/logout', {});
        setState((s) => ({ ...s, user: null }));
      }
    }),
    [state, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth harus dipakai di dalam AuthProvider');
  return ctx;
}
