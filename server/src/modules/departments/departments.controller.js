/**
 * src/modules/departments/departments.controller.js
 *
 * Purpose:
 * Controller layer for handling HTTP requests and formatting responses for
 * Municipal Departments and the Government Directorate Registry.
 */

const departmentsService = require('./departments.service');
const directorateService = require('./directorate.service');

const getDepartments = async (req, res, next) => {
  try {
    const departments = await departmentsService.getAllDepartments(req.query);

    res.status(200).json({
      success: true,
      data: departments
    });
  } catch (error) {
    next(error);
  }
};

const getDepartmentByCode = async (req, res, next) => {
  try {
    const department = await departmentsService.getDepartmentByCode(req.params.code);

    res.status(200).json({
      success: true,
      data: department
    });
  } catch (error) {
    next(error);
  }
};

const createDepartment = async (req, res, next) => {
  try {
    const department = await departmentsService.createDepartment(req.body, req.user);

    res.status(201).json({
      success: true,
      data: department
    });
  } catch (error) {
    next(error);
  }
};

// Admin-only Government Directorate handlers
const listDirectorateOfficers = async (req, res, next) => {
  try {
    const result = await directorateService.listDirectorateOfficers(req.query);
    res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

const getDirectorateOfficerDetail = async (req, res, next) => {
  try {
    const officer = await directorateService.getDirectorateOfficerDetail(req.params.officerUid);
    res.status(200).json({
      success: true,
      data: officer
    });
  } catch (error) {
    next(error);
  }
};

const verifyDirectorateOfficer = async (req, res, next) => {
  try {
    const officer = await directorateService.verifyDirectorateOfficer(
      req.params.officerUid,
      req.body,
      req.user
    );
    res.status(200).json({
      success: true,
      data: officer
    });
  } catch (error) {
    next(error);
  }
};

const linkAssignmentToDepartment = async (req, res, next) => {
  try {
    const assignment = await directorateService.linkAssignmentToDepartment(
      req.params.assignmentKey,
      req.body.departmentId,
      req.user
    );
    res.status(200).json({
      success: true,
      data: assignment
    });
  } catch (error) {
    next(error);
  }
};

const getDirectorateImportLogs = async (req, res, next) => {
  try {
    const logs = await directorateService.getDirectorateImportLogs();
    res.status(200).json({
      success: true,
      data: logs
    });
  } catch (error) {
    next(error);
  }
};

const executeDirectorateImport = async (req, res, next) => {
  try {
    const result = await directorateService.executeDirectorateImport({
      mode: req.body?.mode || 'dry-run',
      actor: req.user
    });
    res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getDepartments,
  getDepartmentByCode,
  createDepartment,
  listDirectorateOfficers,
  getDirectorateOfficerDetail,
  verifyDirectorateOfficer,
  linkAssignmentToDepartment,
  getDirectorateImportLogs,
  executeDirectorateImport
};
