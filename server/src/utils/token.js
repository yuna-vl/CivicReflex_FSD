/**
 * src/utils/token.js
 *
 * Purpose:
 * Cryptographic helpers for password hashing (bcryptjs) and JWT issuance/verification.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  jwtAccessSecret,
  jwtRefreshSecret,
  jwtIssuer,
  jwtAudience,
  accessTtl,
  refreshTtl
} = require('../config/env');

const SALT_ROUNDS = 10;

/**
 * Hashes a plaintext password using bcrypt
 */
const hashPassword = async (password) => {
  return bcrypt.hash(password, SALT_ROUNDS);
};

/**
 * Compares plaintext password against a bcrypt hash
 */
const comparePassword = async (password, hash) => {
  return bcrypt.compare(password, hash);
};

/**
 * Signs a short-lived access JWT
 */
const signAccessToken = (user) => {
  return jwt.sign(
    {
      sub: user.userCode,
      email: user.email,
      role: user.role,
      tokenType: 'access'
    },
    jwtAccessSecret,
    {
      expiresIn: accessTtl,
      issuer: jwtIssuer,
      audience: jwtAudience
    }
  );
};

/**
 * Signs a longer-lived refresh JWT with unique jti for rotation tracking
 */
const signRefreshToken = (user) => {
  return jwt.sign(
    {
      sub: user.userCode,
      tokenType: 'refresh',
      jti: crypto.randomUUID()
    },
    jwtRefreshSecret,
    {
      expiresIn: refreshTtl,
      issuer: jwtIssuer,
      audience: jwtAudience
    }
  );
};

/**
 * Verifies and decodes an access token
 */
const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, jwtAccessSecret, {
    issuer: jwtIssuer,
    audience: jwtAudience
  });
  if (!decoded || !decoded.sub || !decoded.role) {
    throw new Error('Invalid access token claims');
  }
  if (decoded.tokenType && decoded.tokenType !== 'access') {
    throw new Error('Invalid token type');
  }
  return decoded;
};

/**
 * Verifies and decodes a refresh token
 */
const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, jwtRefreshSecret, {
    issuer: jwtIssuer,
    audience: jwtAudience
  });
  if (!decoded || !decoded.sub || decoded.tokenType !== 'refresh') {
    throw new Error('Invalid refresh token claims');
  }
  return decoded;
};

/**
 * Produces a SHA-256 digest of a refresh token to safely store in DB
 */
const hashToken = (token) => {
  return crypto.createHash('sha256').update(token).digest('hex');
};

module.exports = {
  hashPassword,
  comparePassword,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  hashToken
};
