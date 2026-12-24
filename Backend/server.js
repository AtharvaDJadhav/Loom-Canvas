import express from 'express';
import http from 'http';
import cors from 'cors';
import dotenv from 'dotenv';
import pool, { initDatabase } from './config/db.js';
import path from 'path';
import { fileURLToPath } from 'url';
import authRoutes from './routes/auth.js';
import boardRoutes from './routes/boards.js';
import aiRoutes from './routes/ai.js';
import shareRoutes from './routes/shares.js';
import {
  attachCollabServer,
  closeCollabServer,
} from './realtime/collabServer.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { isProduction, validateEnv } from './lib/envCheck.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const prod = isProduction();

app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security response headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=()',
  );
  if (prod) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains',
    );
  }
  next();
});

const configuredFrontendOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedFrontendOrigins = new Set();

configuredFrontendOrigins.forEach((origin) => {
  const configuredUrl = new URL(origin);
  allowedFrontendOrigins.add(configuredUrl.origin);
  if (configuredUrl.hostname === 'localhost' || configuredUrl.hostname === '127.0.0.1') {
    configuredUrl.hostname =
      configuredUrl.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
    allowedFrontendOrigins.add(configuredUrl.origin);
  }
});

app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      configuredFrontendOrigins.length === 0 ||
      allowedFrontendOrigins.has(origin)
    ) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true
}));
app.use(express.json({ limit: '15mb' }));

// Rate limiters
const apiLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 240,
  message: 'Too many API requests. Please slow down.',
});
const authLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 30,
  message: 'Too many authentication attempts. Please wait a minute.',
});
const aiLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  message: 'Too many AI requests. Please wait a minute before trying again.',
});
const shareLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 60,
  message: 'Too many share requests. Please try again shortly.',
});

app.use('/api', apiLimiter);
app.use('/api/auth', authLimiter, authRoutes);
app.use('/api/boards', boardRoutes);
app.use('/api/shares', shareLimiter, shareRoutes);
app.use('/api/ai', aiLimiter, aiRoutes);

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({
      status: 'ok',
      service: 'Loom Backend',
      db: 'connected',
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('Health check DB error:', err.code || '', err.message || err);
    res.status(500).json({
      status: 'error',
      service: 'Loom Backend',
      db: 'disconnected',
      ...(prod ? {} : { message: err.message }),
    });
  }
});

// JSON 404 for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

app.use(
  express.static(path.resolve(__dirname, '../Frontend'), {
    maxAge: prod ? '1h' : 0,
    setHeaders: (res, filePath) => {
      if (/\.(html|js|mjs|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

// Global error handler (malformed JSON, payload too large, unexpected errors)
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload is too large' });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  console.error('Unhandled server error:', err);
  res.status(500).json({
    error: 'Internal server error',
    ...(prod ? {} : { details: err.message }),
  });
});

let httpServer = null;
let shuttingDown = false;

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}. Gracefully shutting down...`);

  const forceTimer = setTimeout(() => {
    console.error('Forced shutdown after timeout.');
    process.exit(1);
  }, 10_000);
  forceTimer.unref?.();

  try {
    await closeCollabServer();
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await pool.end();
    clearTimeout(forceTimer);
    console.log('Loom server stopped cleanly.');
    process.exit(0);
  } catch (err) {
    console.error('Shutdown error:', err);
    process.exit(1);
  }
}

async function startServer() {
  try {
    validateEnv(process.env);
    await initDatabase();
    httpServer = http.createServer(app);
    attachCollabServer(httpServer, {
      allowedOrigins: allowedFrontendOrigins,
    });
    httpServer.listen(PORT, () => {
      console.log(
        `Loom server running on http://localhost:${PORT} (WebSocket /ws ready, mode=${prod ? 'production' : 'development'})`,
      );
    });

    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  } catch (err) {
    console.error('Failed to start server:', err.code || '', err.message || err);
    process.exit(1);
  }
}

startServer();
