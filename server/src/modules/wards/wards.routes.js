/**
 * src/modules/wards/wards.routes.js
 *
 * Purpose:
 * Public/authenticated read & GPS ward-detection endpoints for GBA 369 wards.
 */

const express = require('express');
const Ward = require('./ward.model');
const { detectWardByCoordinates } = require('./wardDetection.service');
const ApiError = require('../../utils/ApiError');

const router = express.Router();

// GET /api/wards/detect?lat=...&lng=...
router.get('/detect', async (req, res, next) => {
  try {
    const { lat, lng } = req.query;
    if (lat === undefined || lng === undefined || lat === '' || lng === '') {
      throw new ApiError(400, 'Query parameters lat and lng are required');
    }
    const result = await detectWardByCoordinates(Number(lat), Number(lng));
    res.status(200).json({ success: true, data: result });
  } catch (err) {
    next(err);
  }
});

// GET /api/wards/corporations
router.get('/corporations', async (req, res, next) => {
  try {
    const corps = await Ward.aggregate([
      { $match: { isSeed: { $ne: true } } },
      {
        $group: {
          _id: '$corporationId',
          corporationId: { $first: '$corporationId' },
          corporationCode: { $first: '$corporationCode' },
          corporationName: { $first: '$corporationName' },
          corporationNameKn: { $first: '$corporationNameKn' },
          wardCount: { $sum: 1 }
        }
      },
      { $sort: { corporationId: 1 } }
    ]);
    res.status(200).json({ success: true, data: corps });
  } catch (err) {
    next(err);
  }
});

// GET /api/wards
router.get('/', async (req, res, next) => {
  try {
    const { corporationId, corporationCode, division, subdivision, status, includeGeometry } = req.query;
    const filter = { isSeed: { $ne: true } };

    if (typeof corporationId === 'string' && corporationId.trim()) {
      const cid = Number(corporationId);
      if (Number.isFinite(cid)) filter.corporationId = cid;
    }
    if (typeof corporationCode === 'string' && corporationCode.trim()) {
      filter.corporationCode = corporationCode.trim();
    }
    if (typeof division === 'string' && division.trim()) {
      filter['division.name'] = division.trim();
    }
    if (typeof subdivision === 'string' && subdivision.trim()) {
      filter['subdivision.name'] = subdivision.trim();
    }
    if (typeof status === 'string' && status.trim()) {
      filter.status = status.trim();
    }

    const projection = includeGeometry === 'true' ? {} : { geometry: 0 };
    const wards = await Ward.find(filter, projection)
      .sort({ corporationId: 1, wardNo: 1 })
      .lean();

    res.status(200).json({ success: true, data: wards });
  } catch (err) {
    next(err);
  }
});

// GET /api/wards/:wardUid
router.get('/:wardUid', async (req, res, next) => {
  try {
    const wardUid = String(req.params.wardUid || '').trim();
    const ward = await Ward.findOne({ $or: [{ wardUid }, { wardNumber: wardUid }] }).lean();
    if (!ward) {
      throw new ApiError(404, `Ward '${wardUid}' not found`);
    }
    res.status(200).json({ success: true, data: ward });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
