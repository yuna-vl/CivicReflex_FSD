/**
 * src/modules/notices/notices.controller.js
 */

const noticesService = require('./notices.service');

const getPublicNotices = async (req, res, next) => {
  try {
    const items = await noticesService.listPublicNotices({
      category: req.query.category,
      limit: req.query.limit
    });
    res.status(200).json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
};

const getAdminNotices = async (req, res, next) => {
  try {
    const items = await noticesService.listAdminNotices();
    res.status(200).json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
};

const createNotice = async (req, res, next) => {
  try {
    const created = await noticesService.createNotice(req.body, req.user);
    res.status(201).json({ success: true, data: created });
  } catch (err) {
    next(err);
  }
};

const updateNotice = async (req, res, next) => {
  try {
    const updated = await noticesService.updateNotice(req.params.id, req.body, req.user);
    res.status(200).json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
};

const deleteNotice = async (req, res, next) => {
  try {
    const result = await noticesService.deleteNotice(req.params.id, req.user);
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getPublicNotices,
  getAdminNotices,
  createNotice,
  updateNotice,
  deleteNotice
};
