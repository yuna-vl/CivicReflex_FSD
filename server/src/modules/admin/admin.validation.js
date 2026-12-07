/**
 * src/modules/admin/admin.validation.js
 *
 * Purpose:
 * Strict Zod schemas for admin operations: user management, moderation decisions,
 * ward/department/category management, settings configuration, and parameter/query safety.
 */

const { z } = require('zod');

const createUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(120),
    email: z.string().trim().email('Invalid email address').max(254),
    password: z.string().min(8, 'Password must be at least 8 characters long').max(128),
    role: z.enum(['citizen', 'authority', 'field_officer', 'admin']).optional(),
    designation: z.string().trim().max(150).optional(),
    department: z.string().trim().max(150).optional(),
    ward: z.string().trim().max(100).optional(),
    phone: z.string().trim().max(30).optional(),
    badgeNumber: z.string().trim().max(60).optional()
  })
  .strict();

const updateUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name cannot be empty').max(120).optional(),
    role: z.enum(['citizen', 'authority', 'field_officer', 'admin']).optional(),
    designation: z.string().trim().max(150).optional(),
    department: z.string().trim().max(150).optional(),
    ward: z.string().trim().max(100).optional(),
    phone: z.string().trim().max(30).optional(),
    badgeNumber: z.string().trim().max(60).optional(),
    accountStatus: z.enum(['Active', 'Suspended']).optional()
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one updatable field must be provided'
  });

const suspendUserSchema = z
  .object({
    reason: z.string().trim().min(1, 'Suspension reason is required').max(500)
  })
  .strict();

const moderationDecisionSchema = z
  .object({
    action: z.enum(['approve', 'reject', 'duplicate', 'clarify', 'escalate']),
    reason: z.string().trim().max(1000).optional(),
    duplicateOf: z.string().trim().max(60).optional()
  })
  .strict();

const wardSchema = z
  .object({
    wardNumber: z.string().trim().min(1, 'Ward number is required').max(50),
    wardName: z.string().trim().min(1, 'Ward name is required').max(120),
    zone: z.string().trim().min(1, 'Zone is required').max(80),
    assignedAuthority: z.string().trim().max(120).optional(),
    fieldOfficers: z.array(z.string().trim().max(120)).optional(),
    status: z.enum(['Active', 'Inactive', 'Under Revision', 'Decommissioned']).optional()
  })
  .strict();

const updateWardSchema = z
  .object({
    assignedAuthority: z.string().trim().max(120).optional(),
    fieldOfficers: z.array(z.string().trim().max(120)).optional(),
    status: z.enum(['Active', 'Inactive', 'Under Revision', 'Decommissioned']).optional()
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one operational ward field (assignedAuthority, fieldOfficers, status) must be provided'
  });

const updateDepartmentSchema = z
  .object({
    name: z.string().trim().min(1, 'Department name cannot be empty').max(150).optional(),
    description: z.string().trim().max(500).optional(),
    administrativeScope: z.enum(['GBA', 'City Corporation', 'CivicReflex Operational']).optional(),
    corporationName: z.string().trim().max(150).optional(),
    parentAuthority: z.string().trim().max(150).optional(),
    officialWebsite: z.string().trim().max(300).optional(),
    nodalOfficer: z.string().trim().max(120).optional(),
    nodalOfficerId: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{24}$/, 'Invalid nodalOfficerId')
      .nullable()
      .optional(),
    budgetAllocated: z.string().trim().max(80).optional(),
    budgetAllocation: z
      .object({
        amount: z.string().trim().max(80).nullable().optional(),
        financialYear: z.string().trim().max(20).nullable().optional(),
        category: z.string().trim().max(100).nullable().optional(),
        sourceTitle: z.string().trim().max(200).nullable().optional(),
        sourceUrl: z.string().trim().max(300).nullable().optional()
      })
      .optional(),
    contactEmail: z
      .string()
      .trim()
      .email('Invalid contact email address')
      .max(254)
      .optional()
      .or(z.literal('')),
    departmentContact: z
      .object({
        email: z.string().trim().email('Invalid email address').max(254).optional().or(z.literal('')),
        phone: z.string().trim().max(40).optional()
      })
      .optional(),
    verificationStatus: z
      .enum(['verified', 'published_unreverified', 'awaiting_verification', 'demo_unverified'])
      .optional(),
    isActive: z.boolean().optional()
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one updatable department field must be provided'
  });

const departmentCodeParamSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, 'Department code is required')
      .max(40)
      .regex(/^[A-Za-z0-9_-]+$/, 'Invalid department code format')
      .transform((v) => v.toUpperCase())
  })
  .strict();

const categorySchema = z
  .object({
    name: z.string().trim().min(1, 'Category name is required').max(120),
    department: z.string().trim().min(1, 'Department is required').max(150),
    defaultPriority: z.enum(['Low', 'Medium', 'High', 'Critical']).optional(),
    defaultSlaHours: z.number().positive().max(8760).optional(),
    status: z.enum(['Active', 'Inactive', 'Under Revision', 'Decommissioned']).optional(),
    description: z.string().trim().max(500).optional()
  })
  .strict();

const updateCategorySchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    department: z.string().trim().min(1).max(150).optional(),
    defaultPriority: z.enum(['Low', 'Medium', 'High', 'Critical']).optional(),
    defaultSlaHours: z.number().positive().max(8760).optional(),
    status: z.enum(['Active', 'Inactive', 'Under Revision', 'Decommissioned']).optional(),
    description: z.string().trim().max(500).optional()
  })
  .strict()
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'At least one category field must be provided'
  });

const settingsSchema = z
  .object({
    portalName: z.string().trim().min(1).max(200).optional(),
    municipalCorporation: z.string().trim().min(1).max(200).optional(),
    helpline: z.string().trim().min(1).max(60).optional(),
    portalUrl: z.string().trim().min(1).max(255).optional(),
    highSlaHours: z.number().positive().max(8760).optional(),
    mediumSlaHours: z.number().positive().max(8760).optional(),
    lowSlaHours: z.number().positive().max(8760).optional(),
    autoEscalationDays: z.number().nonnegative().max(365).optional(),
    duplicateGeoRadiusMeters: z.number().positive().max(50000).optional(),
    autoQuarantineSpam: z.boolean().optional(),
    aiSpamSensitivity: z.string().trim().min(1).max(40).optional(),
    enableSmsAlerts: z.boolean().optional(),
    enableEmailAlerts: z.boolean().optional(),
    dailyDigestTime: z.string().trim().min(1).max(40).optional()
  })
  .strict();

module.exports = {
  createUserSchema,
  updateUserSchema,
  suspendUserSchema,
  moderationDecisionSchema,
  wardSchema,
  updateWardSchema,
  updateDepartmentSchema,
  departmentCodeParamSchema,
  categorySchema,
  updateCategorySchema,
  settingsSchema
};
