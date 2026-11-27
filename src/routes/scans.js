// GET /api/scans/recent?device_id=dev-1a2b3c4d&limit=5
// The last scans made on one phone / desk, newest first. The scan page shows these as
// "Recent scans on this device", so the list comes from the database and survives a reload.
// Uses index idx_scan_device_time (device_id, scanned_at): MySQL finds this device's
// rows and reads them backwards (newest first) - no sorting, no full table scan.
// The LEFT JOINs turn the raw scanned_code into something readable: the member's name
// for a card, the book title for a Book ID (NULL when the card / Book ID is unknown).
// Each join is a one-row lookup on a UNIQUE key (rfid_uid, book_code, book_id).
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
    `SELECT s.log_id, s.scanned_code, s.scan_type, s.action, s.message, s.scanned_at,
            m.name AS member_name, b.title AS book_title
     FROM scan_logs s
     LEFT JOIN members m     ON s.scan_type = 'member' AND m.rfid_uid = s.scanned_code
     LEFT JOIN book_copies c ON s.scan_type = 'book'   AND c.book_code = s.scanned_code
     LEFT JOIN books b       ON b.book_id = c.book_id
     WHERE s.device_id = ?
     ORDER BY s.scanned_at DESC, s.log_id DESC
     LIMIT ?`,
    [deviceId, limit]
  );
  res.json(rows);
});

module.exports = router;
