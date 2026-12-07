/**
 * src/utils/cookies.js
 *
 * Purpose:
 * Zero-dependency cookie parsing and HttpOnly refresh-token cookie helpers.
 */

const env = require('../config/env');

const REFRESH_COOKIE_NAME = 'civicreflex_rt';

/**
 * Parses Cookie header string into key-value map.
 * @param {string} [cookieHeader]
 * @returns {Record<string, string>}
 */
const parseCookies = (cookieHeader) => {
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return {};
  }

  return cookieHeader.split(';').reduce((acc, part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return acc;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        acc[key] = decodeURIComponent(val);
      } catch {
        acc[key] = val;
      }
    }
    return acc;
  }, {});
};

/**
 * Environment-aware cookie options for refresh token.
 * Supports same-site deployment (COOKIE_SAME_SITE=lax + COOKIE_DOMAIN=.example.com,
 * compatible with Safari ITP) as well as cross-origin HTTPS (SameSite=None + Secure).
 */
const getRefreshCookieOptions = () => {
  const sameSite = env.cookieSameSite || (env.nodeEnv === 'production' ? 'none' : 'lax');
  const secure = sameSite === 'none' ? true : Boolean(env.cookieSecure);
  const opts = {
    httpOnly: true,
    secure,
    sameSite,
    path: '/api/auth',
    maxAge: 7 * 24 * 60 * 60 * 1000
  };
  if (env.cookieDomain) {
    opts.domain = env.cookieDomain;
  }
  return opts;
};

const setRefreshCookie = (res, refreshToken) => {
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, getRefreshCookieOptions());
};

const clearRefreshCookie = (res) => {
  const opts = getRefreshCookieOptions();
  const clearOpts = {
    httpOnly: opts.httpOnly,
    secure: opts.secure,
    sameSite: opts.sameSite,
    path: opts.path
  };
  if (opts.domain) {
    clearOpts.domain = opts.domain;
  }
  res.clearCookie(REFRESH_COOKIE_NAME, clearOpts);
};

module.exports = {
  REFRESH_COOKIE_NAME,
  parseCookies,
  getRefreshCookieOptions,
  setRefreshCookie,
  clearRefreshCookie
};
