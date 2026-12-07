const { z } = require('zod');
const analyticsService = require('./analytics.service');

const baseFilterSchema = z.object({
  range: z.enum(['7d', '30d', '90d', 'custom', 'all']).optional(),
  startDate: z.string().trim().optional(),
  endDate: z.string().trim().optional(),
  corporationId: z.coerce.number().int().positive().optional(),
  wardUid: z.string().trim().optional(),
  ward: z.string().trim().optional(),
  department: z.string().trim().optional(),
  category: z.string().trim().optional(),
  status: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  minCount: z.coerce.number().int().min(1).max(50).optional()
});

const parseQuery = (req, res) => {
  const parsed = baseFilterSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      success: false,
      message: 'Invalid analytics query parameters',
      errors: parsed.error.flatten()
    });
    return null;
  }
  return parsed.data;
};

const getOverview = async (req, res, next) => {
  try {
    const query = parseQuery(req, res);
    if (!query) return;
    const data = await analyticsService.getOverviewAnalytics(req.user, query);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const getWards = async (req, res, next) => {
  try {
    const query = parseQuery(req, res);
    if (!query) return;
    const data = await analyticsService.getWardAnalytics(req.user, query);
    res.status(200).json({ success: true, data: data.items, pagination: data.pagination });
  } catch (err) {
    next(err);
  }
};

const getTrends = async (req, res, next) => {
  try {
    const query = parseQuery(req, res);
    if (!query) return;
    const data = await analyticsService.getTrendAnalytics(req.user, query);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const getDepartments = async (req, res, next) => {
  try {
    const query = parseQuery(req, res);
    if (!query) return;
    const data = await analyticsService.getDepartmentSlaAnalytics(req.user, query);
    res.status(200).json({ success: true, data: data.items, pagination: data.pagination });
  } catch (err) {
    next(err);
  }
};

const getBlindSpots = async (req, res, next) => {
  try {
    const query = parseQuery(req, res);
    if (!query) return;
    const data = await analyticsService.getBlindSpotClusters(req.user, query);
    res.status(200).json({ success: true, data: data.items, pagination: data.pagination });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getOverview,
  getWards,
  getTrends,
  getDepartments,
  getBlindSpots
};
