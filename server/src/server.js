/**
 * src/server.js
 * 
 * Purpose:
 * Main entry point for the backend server.
 * Connects to MongoDB first, and once the connection is established (or handled),
 * begins listening for incoming HTTP connections on the configured PORT.
 */

const app = require('./app');
const { port } = require('./config/env');
const connectDB = require('./config/db');
const { initializeSlaSettings } = require('./modules/settings/settings.service');

// Global server reference for graceful shutdown
let server = null;

/**
 * Graceful shutdown handler
 */
const handleShutdown = (signal) => {
  console.log(`[Server] Received ${signal}. Initiating graceful shutdown...`);
  if (server) {
    server.close(async () => {
      console.log('[Server] HTTP server closed.');
      try {
        const mongoose = require('mongoose');
        if (mongoose.connection && mongoose.connection.readyState !== 0) {
          await mongoose.connection.close();
          console.log('[Database] MongoDB connection closed.');
        }
      } catch (err) {
        console.error('[Server Error] Error closing DB connection:', err.message);
      }
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', () => handleShutdown('SIGTERM'));
process.on('SIGINT', () => handleShutdown('SIGINT'));

/**
 * Initialize services and start HTTP server
 */
const startServer = async () => {
  try {
    // 1. Connect to MongoDB database
    console.log('[Server] Connecting to MongoDB...');
    await connectDB();

    // 2. Initialize authoritative SLA settings from MongoDB before accepting requests
    const slaInit = await initializeSlaSettings({ createIfMissing: true });
    if (!slaInit.ok) {
      console.error(`[Server Warning] SLA settings initialization degraded: ${slaInit.error}`);
    } else {
      console.log('[Server] SLA settings initialized from MongoDB:', slaInit.settings);
    }

    // 3. Non-blocking verification of Redis connectivity for BullMQ queues
    try {
      const { redisConnection } = require('./queues/redisConnection');
      redisConnection.ping()
        .then(() => {
          console.log('[Redis] Connected successfully to Redis (BullMQ queue subsystem ready)');
        })
        .catch((redisErr) => {
          console.warn(`[Redis Warning] Redis connection issue: ${redisErr.message}. Async queue operations will retry.`);
        });
    } catch (queueErr) {
      console.warn(`[Redis Warning] Queues module initialization notice: ${queueErr.message}`);
    }

    // 3. Start listening on the specified port with explicit error handling
    server = app.listen(port, () => {
      console.log(`[Server] CivicReflex backend listening on port ${port} (http://localhost:${port})`);
      console.log(`[Server] Health check endpoint: http://localhost:${port}/health`);
    });

    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        console.error(`\n[Server Error] Port ${port} is already in use by another process.`);
        console.error(`[Server Error] Identify and terminate the duplicate process before restarting.`);
        console.error(`[Server Error] You can run: 'lsof -i :${port}' to see which process is occupying the port.\n`);
      } else {
        console.error(`[Server Error] Server failed with error: ${error.message}`);
      }
      process.exit(1);
    });
  } catch (error) {
    console.error(`[Server Error] Server failed to start: ${error.message}`);
    // Exit process with failure code if unable to start
    process.exit(1);
  }
};

startServer();

