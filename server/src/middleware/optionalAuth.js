/**
 * src/middleware/optionalAuth.js
 *
 * Purpose:
 * Soft JWT authentication middleware.
 * Attaches req.user ONLY when a valid Bearer JWT resolves to an active database user.
 * Genuinely unauthenticated or invalid-token requests proceed without req.user.
 */

const env = require('../config/env');
const { verifyAccessToken } = require('../utils/token');
const User = require('../modules/users/user.model');

const optionalAuth = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next();
    }

    const token = authHeader.slice(7).trim();
    if (!token || token === 'null' || token === 'undefined') {
      return next();
    }

    let decoded;
    try {
      decoded = verifyAccessToken(token);
    } catch {
      return next();
    }

    const user = await User.findOne({ userCode: decoded.sub });
    const seedBlocked = env.nodeEnv === 'production' && Boolean(user?.isSeed);
    if (user && !seedBlocked && user.accountStatus !== 'Suspended' && user.role === decoded.role) {
      req.user = user;
    }

    return next();
  } catch {
    return next();
  }
};

module.exports = optionalAuth;
