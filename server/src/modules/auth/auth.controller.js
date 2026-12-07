/**
 * src/modules/auth/auth.controller.js
 *
 * Purpose:
 * Controller layer for authentication endpoints.
 * Issues short-lived access tokens in JSON responses and stores refresh tokens
 * in HttpOnly, SameSite, Secure cookies.
 */

const authService = require('./auth.service');
const ApiError = require('../../utils/ApiError');
const {
  REFRESH_COOKIE_NAME,
  parseCookies,
  setRefreshCookie,
  clearRefreshCookie
} = require('../../utils/cookies');

const register = async (req, res, next) => {
  try {
    const user = await authService.register(req.body);
    res.status(201).json({
      success: true,
      data: user
    });
  } catch (err) {
    next(err);
  }
};

const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;
    const result = await authService.login(email, password);
    setRefreshCookie(res, result.refreshToken);
    res.status(200).json({
      success: true,
      data: result
    });
  } catch (err) {
    next(err);
  }
};

const refresh = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[REFRESH_COOKIE_NAME];
    const bodyToken = req.body?.refreshToken;
    const token = cookieToken || bodyToken;

    if (!token) {
      throw new ApiError(401, 'Missing refresh token');
    }

    // CSRF defense-in-depth when authenticating via cookie: require custom header or JSON content-type
    if (cookieToken && !bodyToken) {
      const hasCustomHeader = req.headers['x-requested-with'] === 'CivicReflex';
      const isJsonContent = String(req.headers['content-type'] || '').includes('application/json');
      if (!hasCustomHeader && !isJsonContent) {
        throw new ApiError(403, 'CSRF validation failed');
      }
    }

    const result = await authService.refresh(token);
    setRefreshCookie(res, result.refreshToken);
    res.status(200).json({
      success: true,
      data: result
    });
  } catch (err) {
    if (err?.statusCode === 401 || err?.statusCode === 403) {
      clearRefreshCookie(res);
    }
    next(err);
  }
};

const logout = async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = cookies[REFRESH_COOKIE_NAME] || null;
    await authService.logout(req.user, cookieToken);
    clearRefreshCookie(res);
    res.status(200).json({
      success: true,
      message: 'Logged out successfully'
    });
  } catch (err) {
    next(err);
  }
};

const me = async (req, res) => {
  res.status(200).json({
    success: true,
    data: req.user
  });
};

const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    await authService.changePassword(req.user, currentPassword, newPassword);
    clearRefreshCookie(res);
    res.status(200).json({
      success: true,
      message: 'Password updated successfully'
    });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  register,
  login,
  refresh,
  logout,
  me,
  changePassword
};
