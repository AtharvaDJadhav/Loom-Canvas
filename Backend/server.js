import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import pool, { initDatabase } from './config/db.js';
import path from 'path';
import { fileURLToPath } from 'url';
import authRoutes from './routes/auth.js';
import boardRoutes from './routes/boards.js';
import aiRoutes from './routes/ai.js';
import shareRoutes from './routes/shares.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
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

app.use('/api/auth', authRoutes);
app.use('/api/boards', boardRoutes);
app.use('/api/shares', shareRoutes);
app.use('/api/ai', aiRoutes);
app.use(express.static(path.resolve(__dirname, '../Frontend')));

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
    res.status(500).json({
      status: 'error',
      service: 'Loom Backend',
      db: 'disconnected',
      message: err.message
    });
  }
});

async function startServer() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`Loom server running on http://localhost:${PORT}`);
    });
  } catch (err) {
    console.error('Failed to initialize database:', err.code || '', err.message || err);
    process.exit(1);
  }
}

startServer();