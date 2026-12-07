/**
 * src/modules/stats/stats.controller.js
 */

const statsService = require('./stats.service');

const getVisitors = async (req, res, next) => {
  try {
    const totalVisitors = await statsService.getVisitorCount();
    res.status(200).json({ success: true, data: { totalVisitors } });
  } catch (err) {
    next(err);
  }
};

const trackVisit = async (req, res, next) => {
  try {
    const totalVisitors = await statsService.recordPortalVisit();
    res.status(200).json({ success: true, data: { totalVisitors } });
  } catch (err) {
    next(err);
  }
};

const getDirectory = async (req, res, next) => {
  try {
    const directory = await statsService.getPublicWardOfficersDirectory();
    res.status(200).json({ success: true, data: directory });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getVisitors,
  trackVisit,
  getDirectory
};
