import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { apiFetch, closeSession, createTokenGuard } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(null);
  const [user, setUser] = useState(null);

  const guardRef = useRef(null);
  guardRef.current ??= createTokenGuard();
  const guard = guardRef.current;

  const forget = useCallback(() => {
    guard.close();
    setToken(null);
    setUser(null);
  }, [guard]);

  const logout = useCallback(() => {
    void closeSession(token);
    forget();
  }, [forget, token]);

  const login = useCallback(async ({ email, password }) => {
    const data = await apiFetch('/auth/login', {
      method: 'POST',
      body: { email, password }
    });
    guard.open(data.token);
    setToken(data.token);
    setUser(data.user);
    return data.user;
  }, [guard]);

  const request = useCallback((path, options = {}) => apiFetch(path, {
    ...options,
    token,
    onUnauthorized: () => { if (guard.isCurrent(token)) forget(); }
  }), [forget, guard, token]);

  const value = useMemo(() => ({
    isAuthenticated: Boolean(token),
    token,
    user,
    login,
    logout,
    request
  }), [login, logout, request, token, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return value;
}
