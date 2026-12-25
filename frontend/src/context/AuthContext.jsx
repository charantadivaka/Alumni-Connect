import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { refreshSession, ensureCsrfToken, setCsrfToken, clearCsrfToken } from '../services/api';

const AuthContext = createContext(null);

export const roleHomePath = (role) => {
  if (role === 'college_admin') return '/college-admin/dashboard';
  if (role === 'admin') return '/admin/dashboard';
  if (role === 'alumni') return '/alumni/dashboard';
  if (role === 'student') return '/student/dashboard';
  return '/';
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const stored = localStorage.getItem('alumni_user');
      return stored ? JSON.parse(stored) : null;
    } catch { return null; }
  });
  const [loading, setLoading] = useState(true);

  // Verify session on mount — GET /api/auth/me returns the user directly (api.js unwraps envelope)
  useEffect(() => {
    const verify = async () => {
      try {
        let res = await fetch('/api/auth/me', { credentials: 'include' });
        if (res.status === 401) {
          const refreshed = await refreshSession();
          if (refreshed) {
            res = await fetch('/api/auth/me', { credentials: 'include' });
          }
        }
        if (res.ok) {
          setCsrfToken(res.headers?.get?.('X-CSRF-Token'));
          const json = await res.json();
          // Backend returns { success, data: <user> } — unwrap manually since we're using raw fetch here
          const userData = json?.data ?? json;
          setUser(userData);
          localStorage.setItem('alumni_user', JSON.stringify(userData));
        } else if (res.status === 401 || res.status === 403) {
          setUser(null);
          localStorage.removeItem('alumni_user');
        }
      } catch {
        // Preserve cached session on transient network/cold-start errors
      } finally {
        setLoading(false);
      }
    };
    verify();
  }, []);

  const login = useCallback((userData) => {
    setUser(userData);
    localStorage.setItem('alumni_user', JSON.stringify(userData));
  }, []);

  const logout = useCallback(async () => {
    try {
      let csrfToken = await ensureCsrfToken();
      let res = await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
      });
      if (res.status === 403) {
        clearCsrfToken();
        csrfToken = await ensureCsrfToken();
        await fetch('/api/auth/logout', {
          method: 'POST',
          credentials: 'include',
          headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
        });
      }
    } catch {
      // Proceed with local session clearing even if logout request fails
    } finally {
      clearCsrfToken();
      setUser(null);
      localStorage.removeItem('alumni_user');
      window.location.href = '/login';
    }
  }, []);

  const updateUser = useCallback((updates) => {
    setUser(prev => {
      if (!prev) return prev;
      const updated = { ...prev, ...updates };
      localStorage.setItem('alumni_user', JSON.stringify(updated));
      return updated;
    });
  }, []);

  const isStudent      = user?.role === 'student';
  const isAlumni       = user?.role === 'alumni';
  const isCollegeAdmin = user?.role === 'college_admin';
  const isAdmin        = user?.role === 'admin';

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, updateUser, isStudent, isAlumni, isCollegeAdmin, isAdmin }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
