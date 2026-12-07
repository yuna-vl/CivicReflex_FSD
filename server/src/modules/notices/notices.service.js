/**
 * src/modules/notices/notices.service.js
 *
 * Purpose:
 * Business logic for Official Notices (public non-expired list + admin CRUD with audit logging).
 */

const OfficialNotice = require('./officialNotice.model');
const ApiError = require('../../utils/ApiError');
const { requireAudit } = require('../audit/audit.service');

const invalidateTickerCache = async () => {
  try {
    const { redisConnection } = require('../../queues/redisConnection');
    if (redisConnection && redisConnection.status === 'ready') {
      await Promise.race([
        redisConnection.del('civicreflex:ticker:v1'),
        new Promise((resolve) => setTimeout(resolve, 100))
      ]);
    }
  } catch {
    // Graceful fallback when Redis is unavailable
  }
};

const listPublicNotices = async ({ category, limit = 25 } = {}) => {
  const now = new Date();
  const filter = {
    isActive: true,
    publishedAt: { $lte: now },
    expiresAt: { $gt: now }
  };
  if (category && category !== 'All') {
    filter.category = String(category).trim();
  }

  return OfficialNotice.find(filter)
    .sort({ publishedAt: -1 })
    .limit(Math.min(Number(limit) || 25, 50))
    .lean();
};

const listAdminNotices = async () => {
  return OfficialNotice.find({}).sort({ createdAt: -1 }).lean();
};

const createNotice = async (data, adminUser) => {
  const notice = await OfficialNotice.create({
    ...data,
    publishedAt: data.publishedAt || new Date(),
    isActive: data.isActive !== undefined ? data.isActive : true,
    createdBy: adminUser.id,
    createdByName: adminUser.name || 'System Administrator'
  });

  await requireAudit({
    action: 'OFFICIAL_NOTICE_CREATED',
    relatedRecord: notice._id.toString(),
    user: adminUser.name || 'System Administrator',
    role: adminUser.role || 'admin',
    description: `Published official notice "${notice.title}" (source: ${notice.sourceName}).`
  });

  await invalidateTickerCache();
  return notice.toJSON();
};

const updateNotice = async (id, data, adminUser) => {
  const existing = await OfficialNotice.findById(id);
  if (!existing) {
    throw new ApiError(404, `Official notice '${id}' not found`);
  }

  const effectivePublishedAt = data.publishedAt ? new Date(data.publishedAt) : existing.publishedAt;
  const effectiveExpiresAt = data.expiresAt ? new Date(data.expiresAt) : existing.expiresAt;
  if (effectiveExpiresAt <= effectivePublishedAt) {
    throw new ApiError(400, 'Expiry timestamp must be after published timestamp');
  }

  const notice = await OfficialNotice.findByIdAndUpdate(
    id,
    { $set: data },
    { new: true, runValidators: true }
  );

  await requireAudit({
    action: 'OFFICIAL_NOTICE_UPDATED',
    relatedRecord: notice._id.toString(),
    user: adminUser.name || 'System Administrator',
    role: adminUser.role || 'admin',
    description: `Updated official notice "${notice.title}" (active=${notice.isActive}).`
  });

  await invalidateTickerCache();
  return notice.toJSON();
};

const deleteNotice = async (id, adminUser) => {
  const notice = await OfficialNotice.findByIdAndDelete(id);
  if (!notice) {
    throw new ApiError(404, `Official notice '${id}' not found`);
  }

  await requireAudit({
    action: 'OFFICIAL_NOTICE_DELETED',
    relatedRecord: id,
    user: adminUser.name || 'System Administrator',
    role: adminUser.role || 'admin',
    description: `Deleted official notice "${notice.title}".`
  });

  await invalidateTickerCache();
  return { deleted: true, id };
};

module.exports = {
  listPublicNotices,
  listAdminNotices,
  createNotice,
  updateNotice,
  deleteNotice,
  invalidateTickerCache
};
