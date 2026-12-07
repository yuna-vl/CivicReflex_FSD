const express = require('express');
const auth = require('../../middleware/auth');
const requireRole = require('../../middleware/requireRole');
const analyticsController = require('./analytics.controller');

const router = express.Router();

router.use(auth, requireRole('authority', 'admin'));

router.get('/overview', analyticsController.getOverview);
router.get('/wards', analyticsController.getWards);
router.get('/trends', analyticsController.getTrends);
router.get('/departments', analyticsController.getDepartments);
router.get('/blind-spots', analyticsController.getBlindSpots);

module.exports = router;
