import React, { useState, useEffect, useCallback } from 'react';
import { AuthContext } from './authContextInstance';
import {
  apiRequest,
  refreshAccessToken,
  setAccessToken,
  setOnSessionExpired
} from '../lib/api';

// Clean up any legacy fake-auth localStorage keys
const LEGACY_STORAGE_KEYS = ['civicreflex_auth_user_v4', 'civicreflex_access_token'];

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  useEffect(() => {
    try {
      LEGACY_STORAGE_KEYS.forEach((k) => localStorage.removeItem(k));
    } catch {
      // ignore storage errors
    }

    setOnSessionExpired(() => {
      setAccessToken(null);
      setUser(null);
    });

    let active = true;
    // Restore session via HttpOnly refresh cookie if present; visitors remain unauthenticated
    refreshAccessToken()
      .then((data) => {
        if (active && data?.user) {
          setUser(data.user);
        }
      })
      .catch(() => {
        if (active) {
          setAccessToken(null);
          setUser(null);
        }
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });

    return () => {
      active = false;
      setOnSessionExpired(null);
    };
  }, []);

  /**
   * Real backend login via POST /api/auth/login
   */
  const login = useCallback(async (email, password) => {
    setAuthError(null);
    try {
      const data = await apiRequest('/auth/login', {
        method: 'POST',
        body: {
          email: String(email || '').trim().toLowerCase(),
          password: String(password || '')
        }
      });

      setAccessToken(data.accessToken);
      setUser(data.user);
      return { success: true, user: data.user };
    } catch (err) {
      const message = err?.message || 'Authentication failed. Please check your credentials.';
      setAuthError(message);
      return { success: false, error: message };
    }
  }, []);

  /**
   * Real backend citizen registration via POST /api/auth/register
   */
  const register = useCallback(async ({ name, email, password, confirmPassword, phone, ward }) => {
    setAuthError(null);
    try {
      const createdUser = await apiRequest('/auth/register', {
        method: 'POST',
        body: {
          name: String(name || '').trim(),
          email: String(email || '').trim().toLowerCase(),
          password: String(password || ''),
          ...(confirmPassword !== undefined ? { confirmPassword: String(confirmPassword) } : {}),
          ...(phone ? { phone: String(phone).trim() } : {}),
          ...(ward ? { ward: String(ward).trim() } : {})
        }
      });

      return { success: true, user: createdUser };
    } catch (err) {
      const message = err?.message || 'Registration failed. Please verify your details.';
      setAuthError(message);
      return { success: false, error: message };
    }
  }, []);

  /**
   * Update local profile state (for display after authenticated edits)
   */
  const updateProfile = useCallback((updates) => {
    setUser((prev) => {
      if (!prev) return null;
      return { ...prev, ...updates };
    });
  }, []);

  /**
   * Real backend logout via POST /api/auth/logout
   */
  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } catch {
      // Clear client state even if logout request fails
    } finally {
      setAccessToken(null);
      setUser(null);
      setAuthError(null);
    }
  }, []);

  const role = user?.role || 'guest';

  return (
    <AuthContext.Provider
      value={{
        user,
        role,
        isAuthenticated: Boolean(user),
        authLoading,
        authError,
        login,
        register,
        updateProfile,
        logout
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export default AuthContext;
