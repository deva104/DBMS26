// GET /api/activity?since=<time of the newest scan already shown>
// Polled by the dashboard every 2 seconds. Returns:
//   logs   - scans newer than "since" (MongoDB scan_events, index on scanned_at)
//   counts - the headline numbers (MySQL, one row of scalar subqueries)
const router = require('express').Router();
const { pool } = require('../db');
const { mongo, istString } = require('../mongo');
const { httpError } = require('../helpers');

router.get('/', async (req, res) => {
  const since = String(req.query.since || '').trim();
  const filter = { action: { $ne: 'pending' } }; // a scan still being processed shows up next time
  if (since) {
    const sinceDate = new Date(since);
    if (Number.isNaN(sinceDate.getTime())) throw httpError(400, 'since must be a time like 2026-11-28T10:15:00.000Z');
    filter.scanned_at = { $gt: sinceDate };
  }

  // newest scans after the last one the dashboard has already seen (max 20)
  const events = await mongo().collection('scan_events').find(filter).sort({ scanned_at: -1 }).limit(20).toArray();

  const [[counts]] = await pool.execute(
    `SELECT (SELECT COUNT(*) FROM members)                                  AS members,
            (SELECT COUNT(*) FROM books)                                    AS books,
            (SELECT COUNT(*) FROM book_copies)                              AS copies,
            (SELECT COUNT(*) FROM issues WHERE return_date IS NULL)         AS copies_out,
            (SELECT COUNT(*) FROM issues
              WHERE return_date IS NULL AND due_date < CURDATE())           AS overdue,
            (SELECT COUNT(*) FROM fines WHERE status = 'unpaid')            AS unpaid_fines,
            (SELECT COALESCE(SUM(amount), 0) FROM fines WHERE status = 'unpaid') AS unpaid_amount`
  );

  res.json({
    // the dashboard sends this back as ?since= next time
    last_at: events.length ? events[0].scanned_at.toISOString() : since || null,
    logs: events.map((e) => ({
      event_id: String(e._id),
      scanned_code: e.scanned_code,
      device_id: e.device_id,
      scan_type: e.scan_type,
      action: e.action,
      message: e.message,
      scanned_at: istString(e.scanned_at),
    })),
    counts,
  });
});

module.exports = router;
