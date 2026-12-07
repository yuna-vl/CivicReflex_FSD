/**
 * src/modules/stats/stats.routes.js
 *
 * Public endpoints for portal visitor statistics.
 */

const express = require('express');
const statsController = require('./stats.controller');

const router = express.Router();

router.get('/visitors', statsController.getVisitors);
router.post('/visitors', statsController.trackVisit);
router.get('/directory', statsController.getDirectory);

module.exports = router;
