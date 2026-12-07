/**
 * src/modules/auth/auth.validation.js
 *
 * Purpose:
 * Strict Zod validation schemas for registration, login, token refresh, and password change.
 */

const { z } = require('zod');

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120, 'Name is too long'),
    email: z.string().trim().email('Invalid email address').max(254),
    password: z.string().min(8, 'Password must be at least 8 characters long').max(128),
    confirmPassword: z.string().optional(),
    phone: z.string().trim().max(30).optional(),
    ward: z.string().trim().max(100).optional()
  })
  .strict()
  .refine((data) => !data.confirmPassword || data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword']
  });

const loginSchema = z
  .object({
    email: z.string().trim().email('Invalid email address').max(254),
    password: z.string().min(1, 'Password is required').max(128)
  })
  .strict();

const refreshSchema = z
  .object({
    refreshToken: z.string().trim().min(1, 'refreshToken cannot be empty').optional()
  })
  .strict();

const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required').max(128),
    newPassword: z.string().min(8, 'New password must be at least 8 characters long').max(128)
  })
  .strict();

module.exports = {
  registerSchema,
  loginSchema,
  refreshSchema,
  changePasswordSchema
};
