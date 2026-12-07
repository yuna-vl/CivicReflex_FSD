/**
 * src/modules/admin/admin.routes.js
 *
 * Purpose:
 * Express route definitions for all administrative governance endpoints.
 * All routes mounted here strictly require an authenticated caller with the 'admin' role.
 */

const express = require('express');
const adminController = require('./admin.controller');
const noticesController = require('../notices/notices.controller');
const departmentsController = require('../departments/departments.controller');
const {
  verifyOfficerSchema,
  linkAssignmentSchema,
  importDirectorateSchema
} = require('../departments/departments.validation');
const { createNoticeSchema, updateNoticeSchema } = require('../notices/notices.validation');
const auth = require('../../middleware/auth');
const requireRole = require('../../middleware/requireRole');
const {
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
} = require('./admin.validation');

const router = express.Router();

const validateBody = (schema) => (req, res, next) => {
  try {
    req.body = schema.parse(req.body);
    next();
  } catch (error) {
    next(error);
  }
};

const validateParams = (schema) => (req, res, next) => {
  try {
    req.params = schema.parse(req.params);
    next();
  } catch (error) {
    next(error);
  }
};

// Global protection: Admin only
router.use(auth, requireRole('admin'));

// 1. Users management
router.get('/users', adminController.getUsers);
router.post('/users', validateBody(createUserSchema), adminController.createUser);
router.patch('/users/:id', validateBody(updateUserSchema), adminController.updateUser);
router.patch('/users/:id/suspend', validateBody(suspendUserSchema), adminController.suspendUser);
router.patch('/users/:id/reinstate', adminController.reinstateUser);

// 2. Audit logs
router.get('/audit-logs', adminController.getAuditLogs);
router.get('/audit-logs/verify', adminController.verifyAuditChain);

// 3. Moderation
router.get('/moderation', adminController.getModeration);
router.post('/moderation/:reportId/decision', validateBody(moderationDecisionSchema), adminController.decideModeration);

// 4. Municipal Wards (Official identity/boundaries managed exclusively via GBA import CLI)
router.get('/wards', adminController.getWards);
router.patch('/wards/:wardNumber', validateBody(updateWardSchema), adminController.updateWard);

// 5. Departments
router.patch(
  '/departments/:code',
  validateParams(departmentCodeParamSchema),
  validateBody(updateDepartmentSchema),
  adminController.updateDepartment
);
router.delete(
  '/departments/:code',
  validateParams(departmentCodeParamSchema),
  adminController.deleteDepartment
);

// 6. Categories
router.get('/categories', adminController.getCategories);
router.post('/categories', validateBody(categorySchema), adminController.createCategory);
router.patch('/categories/:id', validateBody(updateCategorySchema), adminController.updateCategory);

// 7. Operational Settings
router.get('/settings', adminController.getSettings);
router.put('/settings', validateBody(settingsSchema), adminController.updateSettings);

// 8. Overview & Telemetry metrics
router.get('/overview', adminController.getOverview);
router.get('/sla-health', adminController.getSlaHealth);
router.get('/queues/dlq', adminController.getDlq);
router.post('/queues/dlq/:jobId/replay', adminController.replayDlqJob);
router.get('/notifications/delivery', adminController.getNotificationDelivery);

// 9. Official Notices (Admin-only CRUD)
router.get('/notices', noticesController.getAdminNotices);
router.post('/notices', validateBody(createNoticeSchema), noticesController.createNotice);
router.patch('/notices/:id', validateBody(updateNoticeSchema), noticesController.updateNotice);
router.delete('/notices/:id', noticesController.deleteNotice);

// 10. Official GBA & City Corporations Directorate Registry (Admin-only)
router.get('/directorate/officers', departmentsController.listDirectorateOfficers);
router.get('/directorate/officers/:officerUid', departmentsController.getDirectorateOfficerDetail);
router.patch(
  '/directorate/officers/:officerUid/verify',
  validateBody(verifyOfficerSchema),
  departmentsController.verifyDirectorateOfficer
);
router.patch(
  '/directorate/assignments/:assignmentKey/department',
  validateBody(linkAssignmentSchema),
  departmentsController.linkAssignmentToDepartment
);
router.get('/directorate/import-logs', departmentsController.getDirectorateImportLogs);
router.post(
  '/directorate/import',
  validateBody(importDirectorateSchema),
  departmentsController.executeDirectorateImport
);

module.exports = router;
