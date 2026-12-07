/**
 * src/modules/departments/departments.validation.js
 *
 * Purpose:
 * Input validation schemas using Zod for the Departments and Directorate APIs.
 */

const { z } = require('zod');

const createDepartmentSchema = z
  .object({
    name: z
      .string({ required_error: 'Department name is required' })
      .trim()
      .min(1, 'Department name cannot be empty')
      .max(150),

    code: z
      .string({ required_error: 'Department code is required' })
      .trim()
      .min(1, 'Department code cannot be empty')
      .max(40)
      .regex(/^[A-Za-z0-9_-]+$/, 'Invalid department code format')
      .transform((val) => val.toUpperCase()),

    description: z.string().trim().max(500).optional(),
    administrativeScope: z.enum(['GBA', 'City Corporation', 'CivicReflex Operational']).optional(),
    corporationName: z.string().trim().max(150).optional(),
    parentAuthority: z.string().trim().max(150).optional(),
    applicableZones: z.array(z.string().trim().max(80)).max(50).optional(),
    officialWebsite: z.string().trim().max(300).optional(),
    contactEmail: z.string().trim().email('Invalid email address').max(254).optional().or(z.literal('')),
    departmentContact: z
      .object({
        email: z.string().trim().email('Invalid email address').max(254).optional().or(z.literal('')),
        phone: z.string().trim().max(40).optional()
      })
      .optional(),
    budgetAllocation: z
      .object({
        amount: z.string().trim().max(80).nullable().optional(),
        financialYear: z.string().trim().max(20).nullable().optional(),
        category: z.string().trim().max(100).nullable().optional(),
        sourceTitle: z.string().trim().max(200).nullable().optional(),
        sourceUrl: z.string().trim().max(300).nullable().optional()
      })
      .optional(),
    source: z
      .object({
        title: z.string().trim().max(200).optional(),
        url: z.string().trim().max(300).optional(),
        asOfDate: z.string().trim().max(30).optional()
      })
      .optional(),
    verificationStatus: z
      .enum(['verified', 'published_unreverified', 'awaiting_verification', 'demo_unverified'])
      .optional()
  })
  .strict();

const verifyOfficerSchema = z
  .object({
    verificationState: z
      .enum(['verified', 'published_unreverified', 'awaiting_verification', 'conflict_flagged'])
      .optional(),
    verificationStatus: z.string().trim().min(1).max(200).optional()
  })
  .strict();

const linkAssignmentSchema = z
  .object({
    departmentId: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{24}$/, 'Invalid department ID')
      .nullable()
  })
  .strict();

const importDirectorateSchema = z
  .object({
    mode: z.enum(['dry-run', 'apply']).optional().default('dry-run')
  })
  .strict();

module.exports = {
  createDepartmentSchema,
  verifyOfficerSchema,
  linkAssignmentSchema,
  importDirectorateSchema
};
