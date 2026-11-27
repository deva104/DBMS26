// server.js - Express app: JSON API under /api and the static website from /public.
// Two databases: MySQL (Aiven) through the pool in db.js, MongoDB (Atlas) through the
// single MongoClient in mongo.js, which is connected before the server starts listening.
require('dotenv').config({ quiet: true });
const path = require('path');
const express = require('express');
const { pool } = require('./db');
const { connectMongo, closeMongo, mongo } = require('./mongo');
const { errorHandler } = require('./helpers');

const app = express();
app.use(express.json()); // parse JSON request bodies
app.use(express.static(path.join(__dirname, '..', 'public'))); // scan.html, dashboard.html, ...
app.get('/', (req, res) => res.redirect('/scan.html'));

// GET /api/health - is the server up, and can it reach BOTH databases?
app.get('/api/health', async (req, res) => {
  const out = { ok: true, mysql: null, mongodb: null };
  try {
    const [[row]] = await pool.query('SELECT NOW() AS db_time, VERSION() AS version');
    out.mysql = { ok: true, version: row.version, db_time: row.db_time };
  } catch (err) {
    out.ok = false;
    out.mysql = { ok: false, error: err.message };
  }
  try {
    const db = mongo();
    await db.command({ ping: 1 });
    const info = await db.admin().command({ buildInfo: 1 });
    out.mongodb = { ok: true, version: info.version, database: db.databaseName };
  } catch (err) {
    out.ok = false;
    out.mongodb = { ok: false, error: err.message };
  }
  res.status(out.ok ? 200 : 503).json(out);
});

app.use('/api/categories', require('./routes/categories'));
app.use('/api/books', require('./routes/books'));
app.use('/api/copies', require('./routes/copies'));
app.use('/api/members', require('./routes/members'));
app.use('/api/scan', require('./routes/scan'));
app.use('/api/scans', require('./routes/scans')); // /api/scans/recent
app.use('/api/reports', require('./routes/reports'));
app.use('/api/activity', require('./routes/activity'));
app.use('/api', require('./routes/circulation')); // /api/issues, /api/fines
app.use('/api', require('./routes/audit')); // /api/audit (history), /api/reminders

// unknown /api/... path
app.use('/api', (req, res) => res.status(404).json({ error: 'No such API route' }));

// central error handler (must be last)
app.use(errorHandler);

// Start listening only when run directly (node src/server.js).
// The test scripts import the app and start it on a random port themselves.
if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  connectMongo()
    .then(() => app.listen(port, () => console.log(`Library server running on http://localhost:${port} (MySQL + MongoDB)`)))
    .catch((err) => {
      console.error('Cannot connect to MongoDB:', err.message);
      process.exit(1);
    });

  // Ctrl+C locally, or Render stopping the old instance: close both database pools.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, async () => {
      await closeMongo();
      await pool.end();
      process.exit(0);
    });
  }
}

module.exports = app;
