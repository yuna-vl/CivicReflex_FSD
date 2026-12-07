const { z } = require('zod');
const notificationsService = require('./notifications.service');

const preferencesSchema = z
  .object({
    preferredLanguage: z.enum(['en', 'hi']).optional(),
    inApp: z.boolean().optional(),
    email: z.boolean().optional(),
    categories: z
      .object({
        ticketUpdates: z.boolean().optional(),
        slaAlerts: z.boolean().optional(),
        moderationUpdates: z.boolean().optional(),
        dailyDigest: z.boolean().optional()
      })
      .strict()
      .optional()
  })
  .strict();

const getMyNotifications = async (req, res, next) => {
  try {
    const result = await notificationsService.listMyNotifications(req.user.id, {
      page: req.query.page,
      limit: req.query.limit,
      unreadOnly: req.query.unreadOnly
    });
    res.status(200).json({
      success: true,
      data: result.items,
      pagination: result.pagination
    });
  } catch (err) {
    next(err);
  }
};

const getUnreadCount = async (req, res, next) => {
  try {
    const data = await notificationsService.getUnreadCount(req.user.id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const markAsRead = async (req, res, next) => {
  try {
    const updated = await notificationsService.markNotificationRead(req.params.id, req.user.id);
    res.status(200).json({ success: true, data: updated });
  } catch (err) {
    next(err);
  }
};

const markAllAsRead = async (req, res, next) => {
  try {
    const data = await notificationsService.markAllNotificationsRead(req.user.id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const getPreferences = async (req, res, next) => {
  try {
    const data = await notificationsService.getNotificationPreferences(req.user.id);
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

const updatePreferences = async (req, res, next) => {
  try {
    const parsed = preferencesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        message: 'Invalid notification preferences payload',
        errors: parsed.error.flatten()
      });
    }
    const data = await notificationsService.updateNotificationPreferences(req.user.id, parsed.data);
    return res.status(200).json({ success: true, data });
  } catch (err) {
    return next(err);
  }
};

module.exports = {
  getMyNotifications,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  getPreferences,
  updatePreferences
};
