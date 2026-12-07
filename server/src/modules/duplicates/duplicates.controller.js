const { z } = require('zod');
const duplicatesService = require('./duplicates.service');

const candidatesSchema = z
  .object({
    longitude: z.number().min(-180).max(180),
    latitude: z.number().min(-90).max(90),
    category: z.string().trim().min(1),
    excludeReportId: z.string().trim().optional(),
    radiusMeters: z.number().min(30).max(50).optional(),
    windowDays: z.number().int().min(1).max(365).optional()
  })
  .strict();

const mergeSchema = z
  .object({
    canonicalReportId: z.string().trim().min(1),
    duplicateReportId: z.string().trim().min(1),
    reason: z.string().trim().min(3).max(500)
  })
  .strict();

const unmergeSchema = z
  .object({
    mergeId: z.string().trim().min(1),
    reason: z.string().trim().min(3).max(500)
  })
  .strict();

const findCandidates = async (req, res, next) => {
  try {
    const parsed = candidatesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: 'Invalid duplicate candidate query payload',
        errors: parsed.error.flatten()
      });
    }
    const data = await duplicatesService.findDuplicateCandidates(parsed.data);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const getReportDuplicateDetails = async (req, res, next) => {
  try {
    const data = await duplicatesService.getDuplicateDetails(req.params.reportId, req.user);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const mergeReports = async (req, res, next) => {
  try {
    const parsed = mergeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: 'Invalid merge payload',
        errors: parsed.error.flatten()
      });
    }
    const data = await duplicatesService.mergeDuplicateReport(parsed.data, req.user);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const unmergeReports = async (req, res, next) => {
  try {
    const parsed = unmergeSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: 'Invalid unmerge payload',
        errors: parsed.error.flatten()
      });
    }
    const data = await duplicatesService.unmergeDuplicateReport(parsed.data, req.user);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

const getHistory = async (req, res, next) => {
  try {
    const result = await duplicatesService.getMergeHistory(
      {
        reportId: req.query.reportId,
        status: req.query.status,
        page: req.query.page,
        limit: req.query.limit
      },
      req.user
    );
    return res.status(200).json({
      success: true,
      data: result.items,
      pagination: result.pagination
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  findCandidates,
  getReportDuplicateDetails,
  mergeReports,
  unmergeReports,
  getHistory
};
