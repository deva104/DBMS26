// History from MongoDB audit_log
//   GET  /api/audit?entity=member&entity_id=9&limit=20   the "History" section of a member / book
//   POST /api/reminders  {member_id, channel, book_code?, title?, days_late?}
//        written when the librarian presses Call / WhatsApp / Email for a borrower
const router = require('express').Router();
const { pool } = require('../db');
const { mongo, audit, istString } = require('../mongo');
const { httpError, toId, text, oneOf } = require('../helpers');

const ENTITIES = ['category', 'book', 'copy', 'member', 'fine'];

// Newest first. Uses index {entity: 1, entity_id: 1, at: -1}: equality on the first two
// fields, already sorted by the third - no sort stage, only this entity's entries read.
router.get('/audit', async (req, res) => {
  const entity = oneOf(req.query, 'entity', ENTITIES);
  const entityId = toId(req.query.entity_id, 'entity_id');
  const limit = Number(req.query.limit || 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw httpError(400, 'limit must be 1 to 100');

  const rows = await mongo()
    .collection('audit_log')
    .find({ entity, entity_id: entityId })
    .sort({ at: -1 })
    .limit(limit)
    .toArray();
  res.json(rows.map((a) => ({ action: a.action, before: a.before, after: a.after, at: istString(a.at) })));
});

router.post('/reminders', async (req, res) => {
  const body = req.body || {};
  const memberId = toId(body.member_id, 'member_id');
  const channel = oneOf(body, 'channel', ['call', 'whatsapp', 'email']);
  const code = body.book_code ? String(body.book_code).trim() : null;
  if (code && !/^[0-9]{4}$/.test(code)) throw httpError(400, 'book_code must be 4 digits');
  const daysLate = body.days_late === undefined || body.days_late === null || body.days_late === '' ? 0 : Number(body.days_late);
  if (!Number.isInteger(daysLate) || daysLate < 0) throw httpError(400, 'days_late must be 0 or more');

  // member_id points into MySQL - check it there (MongoDB cannot)
  const [members] = await pool.execute('SELECT name FROM members WHERE member_id = ?', [memberId]);
  if (members.length === 0) throw httpError(404, 'Member not found');

  const ok = await audit('member', memberId, 'reminder_sent', null, {
    channel,
    member_name: members[0].name,
    book_code: code,
    title: text(body, 'title', { max: 200 }),
    days_late: daysLate,
  });
  if (!ok) throw httpError(503, 'Could not save the reminder in MongoDB');
  res.status(201).json({ saved: true, member_id: memberId, channel });
});

module.exports = router;
