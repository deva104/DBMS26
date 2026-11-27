// GET /api/scans/recent?device_id=dev-1a2b3c4d&limit=5
// The last scans made on one phone / desk, newest first, from MongoDB scan_events.
// The Issue / Return page shows these as "Recent scans on this device", so the list
// comes from the database and survives a page reload.
// Uses index {device_id: 1, scanned_at: -1}: MongoDB goes straight to this device's
// newest events - no sort, no reading of the whole log.
// No join needed: each event already carries the member name / book title (embedded
// snapshot written at scan time). That is the document-database way.
const router = require('express').Router();
const { mongo, istString } = require('../mongo');
const { httpError } = require('../helpers');

router.get('/recent', async (req, res) => {
  const deviceId = String(req.query.device_id || '').trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(deviceId)) {
    throw httpError(400, 'device_id is required (3-40 letters, digits, - or _)');
  }
  const limit = Number(req.query.limit || 5);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw httpError(400, 'limit must be 1 to 50');

  const rows = await mongo()
    .collection('scan_events')
    .find({ device_id: deviceId })
    .sort({ scanned_at: -1, _id: -1 })
    .limit(limit)
    .toArray();

  res.json(
    rows.map((e) => ({
      event_id: String(e._id),
      scanned_code: e.scanned_code,
      scan_type: e.scan_type,
      action: e.action,
      message: e.message,
      scanned_at: istString(e.scanned_at),
      // what was scanned: the member for a card, the book for a Book ID (null = unknown)
      member_name: e.scan_type === 'member' && e.member ? e.member.name : null,
      book_title: e.scan_type === 'book' && e.copy ? e.copy.title : null,
    }))
  );
});

module.exports = router;
