/**
 * src/middleware/optionalAuth.js
 * 
 * Purpose:
 * Soft authentication middleware. Attaches req.user if a valid Bearer token or actor header
 * is provided, but allows unauthenticated requests to proceed.
 */

const { verifyAccessToken } = require('../utils/token');
const User = require('../modules/users/user.model');

const optionalAuth = async (req, res, next) => {
  try {
    let user = null;
    const authHeader = req.headers.authorization;

    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.split(' ')[1];
      if (token && token !== 'null' && token !== 'undefined') {
        try {
          const decoded = verifyAccessToken(token);
          if (decoded && decoded.sub) {
            user = await User.findOne({ userCode: decoded.sub });
          }
        } catch (e) {
          // Soft fail: proceed without req.user
        }
      }
    }

    if (!user && req.headers['x-actor-id']) {
      user = await User.findOne({ userCode: req.headers['x-actor-id'] });
    }

    if (!user && req.headers['x-actor-role']) {
      user = await User.findOne({ role: req.headers['x-actor-role'], accountStatus: 'Active' });
    }

    if (user && user.accountStatus !== 'Suspended') {
      req.user = user;
    }
    next();
  } catch (err) {
    next();
  }
};

module.exports = optionalAuth;
