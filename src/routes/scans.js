// GET /api/scans/recent?device_id=dev-1a2b3c4d&limit=5
// The last scans made on one phone / desk, newest first. The scan page shows these as
// "Last 5 scans", so the list comes from the database and survives a page reload.
// Uses index idx_scan_device_time (device_id, scanned_at): MySQL finds this device's
// rows and reads them backwards (newest first) - no sorting, no full table scan.
const router = require('express').Router();
const { pool } = require('../db');
const { httpError } = require('../helpers');

router.get('/recent', async (req, res) => {
  const deviceId = String(req.query.device_id || '').trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(deviceId)) {
    throw httpError(400, 'device_id is required (3-40 letters, digits, - or _)');
  }
  const limit = Number(req.query.limit || 5);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw httpError(400, 'limit must be 1 to 50');

  const [rows] = await pool.execute(
    `SELECT log_id, scanned_code, scan_type, action, message, scanned_at
     FROM scan_logs
     WHERE device_id = ?
     ORDER BY scanned_at DESC, log_id DESC
     LIMIT ?`,
    [deviceId, limit]
  );
  res.json(rows);
});

module.exports = router;
