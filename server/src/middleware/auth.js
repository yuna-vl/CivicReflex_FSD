/**
 * src/middleware/auth.js
 *
 * Purpose:
 * Strict JWT authentication middleware.
 * Authenticates callers exclusively via cryptographically verified Bearer JWTs
 * and database-backed user records. Rejects all header-based identity spoofing.
 */

const ApiError = require('../utils/ApiError');
const env = require('../config/env');
const { verifyAccessToken } = require('../utils/token');
const User = require('../modules/users/user.model');

const auth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    const token = authHeader.slice(7).trim();
    if (!token || token === 'null' || token === 'undefined') {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    const user = await User.findOne({ userCode: decoded.sub });
    if (!user) {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    if (env.nodeEnv === 'production' && user.isSeed) {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    if (user.accountStatus === 'Suspended') {
      throw new ApiError(403, 'Account suspended');
    }

    if (user.role !== decoded.role) {
      throw new ApiError(401, 'Missing or invalid authorization token');
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = auth;
