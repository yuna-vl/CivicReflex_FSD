/**
 * src/modules/ticker/ticker.controller.js
 */

const tickerService = require('./ticker.service');

const getTicker = async (req, res, next) => {
  try {
    const data = await tickerService.getPublicTickerFeed();
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getTicker
};
