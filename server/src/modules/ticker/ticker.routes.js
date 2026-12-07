/**
 * src/modules/ticker/ticker.routes.js
 *
 * Public read-only endpoint for the Live Civic Activity Ticker.
 */

const express = require('express');
const tickerController = require('./ticker.controller');

const router = express.Router();

router.get('/', tickerController.getTicker);

module.exports = router;
