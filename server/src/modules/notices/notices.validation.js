/**
 * src/modules/notices/notices.validation.js
 *
 * Purpose:
 * Strict Zod validation & HTML sanitization for Official Notice creation/updates.
 */

const { z } = require('zod');

const stripTags = (val) => String(val || '').replace(/<[^>]*>/g, '').trim();

const safeText = (minLen, maxLen, fieldName) =>
  z
    .string({ required_error: `${fieldName} is required` })
    .transform(stripTags)
    .pipe(
      z
        .string()
        .min(minLen, `${fieldName} cannot be empty`)
        .max(maxLen, `${fieldName} cannot exceed ${maxLen} characters`)
    );

const safeHttpUrl = z
  .string({ required_error: 'Source URL is required' })
  .trim()
  .min(1, 'Source URL is required')
  .max(500, 'Source URL cannot exceed 500 characters')
  .refine(
    (val) => {
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: 'Source URL must be a valid http:// or https:// URL' }
  );

const createNoticeSchema = z
  .object({
    title: safeText(3, 180, 'Title'),
    message: safeText(5, 500, 'Short message'),
    category: safeText(1, 80, 'Category').optional(),
    sourceName: safeText(2, 140, 'Source name'),
    sourceUrl: safeHttpUrl,
    targetWardUid: z.string().trim().max(40).nullable().optional(),
    targetArea: safeText(1, 140, 'Target area').nullable().optional(),
    publishedAt: z.coerce.date().optional(),
    expiresAt: z.coerce.date({ required_error: 'Expiry timestamp is required' }),
    isActive: z.boolean().optional()
  })
  .strict()
  .refine(
    (data) => {
      const pub = data.publishedAt ? new Date(data.publishedAt) : new Date();
      return new Date(data.expiresAt) > pub;
    },
    { message: 'Expiry timestamp must be in the future (after published timestamp)', path: ['expiresAt'] }
  );

const updateNoticeSchema = z
  .object({
    title: safeText(3, 180, 'Title').optional(),
    message: safeText(5, 500, 'Short message').optional(),
    category: safeText(1, 80, 'Category').optional(),
    sourceName: safeText(2, 140, 'Source name').optional(),
    sourceUrl: safeHttpUrl.optional(),
    targetWardUid: z.string().trim().max(40).nullable().optional(),
    targetArea: safeText(1, 140, 'Target area').nullable().optional(),
    publishedAt: z.coerce.date().optional(),
    expiresAt: z.coerce.date().optional(),
    isActive: z.boolean().optional()
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one notice field must be provided'
  })
  .refine(
    (data) => {
      if (data.publishedAt && data.expiresAt) {
        return new Date(data.expiresAt) > new Date(data.publishedAt);
      }
      return true;
    },
    { message: 'Expiry timestamp must be after published timestamp', path: ['expiresAt'] }
  );

module.exports = {
  createNoticeSchema,
  updateNoticeSchema
};
