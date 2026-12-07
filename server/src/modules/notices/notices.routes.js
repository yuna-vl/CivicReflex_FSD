/**
 * src/modules/notices/notices.routes.js
 *
 * Public read-only endpoint for active, non-expired Official Notices.
 */

const express = require('express');
const noticesController = require('./notices.controller');

const router = express.Router();

router.get('/', noticesController.getPublicNotices);

module.exports = router;
