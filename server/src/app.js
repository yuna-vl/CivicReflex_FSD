/**
 * src/app.js
 * 
 * Purpose:
 * Configures the Express application instance, registers essential security and
 * utility middleware, sets up API routes, and attaches error handling.
 */

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const { clientUrl, trustProxy } = require('./config/env');
const ApiError = require('./utils/ApiError');
const errorHandler = require('./middleware/errorHandler');
const authRouter = require('./modules/auth/auth.routes');
const adminRouter = require('./modules/admin/admin.routes');
const categoriesRouter = require('./modules/categories/categories.routes');
const reportsRouter = require('./modules/reports/reports.routes');
const departmentsRouter = require('./modules/departments/departments.routes');
const ticketsRouter = require('./modules/tickets/tickets.routes');
const wardsRouter = require('./modules/wards/wards.routes');
const tickerRouter = require('./modules/ticker/ticker.routes');
const noticesRouter = require('./modules/notices/notices.routes');
const notificationsRouter = require('./modules/notifications/notifications.routes');
const duplicatesRouter = require('./modules/duplicates/duplicates.routes');
const analyticsRouter = require('./modules/analytics/analytics.routes');
const storageRouter = require('./modules/storage/storage.routes');
const statsRouter = require('./modules/stats/stats.routes');
const { registerLogListeners } = require('./events/logListeners');

// Register terminal event logging listeners
registerLogListeners();

const app = express();

// 0. Reverse Proxy Trust - Configured explicitly from TRUST_PROXY (e.g. 1 hop on Render; never blind true)
app.set('trust proxy', trustProxy);

// 1. Response Compression - Compress HTTP response payloads for network efficiency
app.use(compression());

// 2. General Rate Limiter - 200 requests per 15 minutes per IP
const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  skip: () => process.env.NODE_ENV === 'test',
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    error: {
      message: 'Too many requests from this IP, please try again after 15 minutes'
    }
  }
});
app.use(generalLimiter);

// 3. Security Headers - Helmet sets various HTTP headers to protect against common web vulnerabilities
app.use(helmet());

// 4. CORS - Cross-Origin Resource Sharing enables the frontend client to communicate with this API
const configuredOrigins = (clientUrl || '')
  .split(',')
  .map((url) => url.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const defaultDevOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174'
];

const allowedOrigins = Array.from(new Set([...configuredOrigins, ...defaultDevOrigins]));

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no origin (like mobile apps, curl, or Postman) or matching whitelist
      if (!origin) {
        return callback(null, true);
      }
      const normalizedOrigin = origin.trim().replace(/\/+$/, '');
      if (allowedOrigins.includes(normalizedOrigin)) {
        return callback(null, true);
      }
      return callback(new ApiError(403, `Origin ${origin} not allowed by CORS`));
    },
    credentials: true
  })
);

// 5. Body Parser - Parses incoming JSON request bodies (increased limit to 10mb for image uploads)
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 6. Health Check Route - Used by monitoring tools, load balancers, and developers to verify API health
app.get('/health', (req, res) => {
  const mongoose = require('mongoose');
  const { getSlaSettingsStatus } = require('./modules/settings/settings.service');
  const dbConnected = mongoose.connection.readyState === 1;
  const slaSettings = getSlaSettingsStatus();
  const isDegraded = slaSettings.degraded;

  res.status(200).json({
    success: true,
    data: {
      status: isDegraded ? 'degraded' : 'ok',
      dbConnected,
      slaSettings
    }
  });
});

// 5. API Routes
app.use('/api/auth', authRouter);
app.use('/api/admin', adminRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/departments', departmentsRouter);
app.use('/api/tickets', ticketsRouter);
app.use('/api/wards', wardsRouter);
app.use('/api/ticker', tickerRouter);
app.use('/api/notices', noticesRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/duplicates', duplicatesRouter);
app.use('/api/authority/analytics', analyticsRouter);
app.use('/api/media', storageRouter);
app.use('/api/stats', statsRouter);

// 6. 404 Handler - Catches any requests made to undefined routes and forwards an ApiError
app.use((req, res, next) => {
  next(new ApiError(404, `Route ${req.originalUrl} not found`));
});

// 7. Central Error Handler - Formats and sends standard JSON error responses
app.use(errorHandler);

module.exports = app;
