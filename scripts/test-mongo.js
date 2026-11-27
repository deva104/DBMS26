// npm run test:mongo
// Tests the MongoDB part against the real Atlas database:
//   1. $jsonSchema validators reject bad documents (all 3 collections)
//   2. the 60-second issue window is read from scan_events (not server memory)
//   3. reviews: added through the API, rating 1-5, average updated
//   4. audit_log: one entry per CRUD change, before / after kept
//   5. consistency between the two databases (every MySQL book has details, no orphans)
//   6. the indexes are used (explain shows IXSCAN, not COLLSCAN)
// Everything it creates (device "test-...", TEST rows, Book ID 9992) is removed at the end.
const { ObjectId } = require('mongodb');
const { pool } = require('../src/db');
const { mongo, connectMongo } = require('../src/mongo');
const { startServer, stopServer, closeDatabases, cleanupTestAudit, api, check, summary } = require('./test-utils');

const RUN = 'test-m' + Date.now().toString(36);
const CARD = 'FE:ED:00:31'; // TEST member card
const CODE = '9992'; // TEST copy
const col = (name) => mongo().collection(name);

// Try to insert a document straight into MongoDB; return the error code (121 = validation failed).
async function insertError(collection, doc) {
  try {
    const r = await col(collection).insertOne(doc);
    await col(collection).deleteOne({ _id: r.insertedId }); // should not happen - tidy up
    return 'accepted';
  } catch (err) {
    return err.code;
  }
}

async function cleanup() {
  await col('scan_events').deleteMany({ device_id: /^test-/ });
  const [copies] = await pool.query("SELECT copy_id FROM book_copies WHERE book_code = ?", [CODE]);
  if (copies.length) {
    await pool.query('DELETE f FROM fines f JOIN issues i ON i.issue_id = f.issue_id WHERE i.copy_id = ?', [copies[0].copy_id]);
    await pool.query('DELETE FROM issues WHERE copy_id = ?', [copies[0].copy_id]);
  }
  await pool.query('DELETE FROM book_copies WHERE book_code = ?', [CODE]);
  await pool.query('DELETE FROM members WHERE rfid_uid = ?', [CARD]);
  await pool.query("DELETE FROM categories WHERE name LIKE 'TEST Mongo%'");
  await col('book_details').updateOne({ book_id: 2 }, { $pull: { reviews: { comment: /^TEST/ } } });
  await cleanupTestAudit();
}

async function main() {
  await connectMongo();
  await cleanup();
  await pool.query(
    `INSERT INTO members (prn, name, email, department, member_type, rfid_uid, max_books, status)
     VALUES ('209901070131', 'TEST Mongo Student', 'test.mongo@college.edu.in', 'IT', 'student', ?, 3, 'active')`,
    [CARD]
  );
  await pool.query("INSERT INTO book_copies (book_id, book_code, shelf_location) VALUES (2, ?, 'TEST')", [CODE]);
  await startServer();
  console.log('MongoDB tests (device ids start with ' + RUN + ')\n');

  // ---------- 1. validators ----------
  console.log('1. $jsonSchema validators');
  const now = new Date();
  const goodEvent = { scanned_code: '1001', device_id: RUN + '-v', scan_type: 'book', action: 'info', message: 'TEST', member: null, copy: null, scanned_at: now };
  check('valid scan event is accepted', (await insertError('scan_events', goodEvent)) === 'accepted');
  check('scan event with action "teleport" -> rejected (121)', (await insertError('scan_events', { ...goodEvent, action: 'teleport' })) === 121);
  check('scan event without device_id -> rejected', (await insertError('scan_events', { ...goodEvent, device_id: undefined })) === 121);
  check('scan event with scanned_at as text, not a date -> rejected', (await insertError('scan_events', { ...goodEvent, scanned_at: '2026-11-28' })) === 121);
  check('scan event with a 3-digit Book ID in copy -> rejected', (await insertError('scan_events', { ...goodEvent, copy: { copy_id: 1, book_code: '101', title: 'x' } })) === 121);
  const goodBook = { book_id: 999999, description: 'TEST', keywords: ['test'], reviews: [] };
  check('book_details with a review rated 6 -> rejected', (await insertError('book_details', { ...goodBook, reviews: [{ member_id: 1, name: 'x', rating: 6, date: now }] })) === 121);
  check('book_details with a rating of 4.5 (not whole stars) -> rejected', (await insertError('book_details', { ...goodBook, reviews: [{ member_id: 1, name: 'x', rating: 4.5, date: now }] })) === 121);
  check('book_details without keywords -> rejected', (await insertError('book_details', { book_id: 999999, description: 'TEST', reviews: [] })) === 121);
  check('second book_details for book 1 -> rejected by the UNIQUE index (11000)', (await insertError('book_details', { ...goodBook, book_id: 1 })) === 11000);
  check('audit entry with action "hack" -> rejected', (await insertError('audit_log', { entity: 'member', entity_id: 1, action: 'hack', at: now })) === 121);
  check('audit entry for entity "table" -> rejected', (await insertError('audit_log', { entity: 'table', entity_id: 1, action: 'update', at: now })) === 121);

  // ---------- 2. the 60-second window lives in scan_events ----------
  console.log('\n2. 60-second issue window from MongoDB');
  let r = await api('POST', '/api/scan', { uid: CARD, device_id: RUN + '-a' });
  check('card tap -> member_ready', r.body?.action === 'member_ready', JSON.stringify(r.body));
  let ev = await col('scan_events').findOne({ _id: new ObjectId(r.body.event_id) });
  check('    event saved with embedded member snapshot', ev?.member?.name === 'TEST Mongo Student' && ev.scanned_at instanceof Date && ev.action === 'member_ready', JSON.stringify(ev));
  r = await api('POST', '/api/scan', { book_code: CODE, device_id: RUN + '-a', mode: 'issue' });
  check('Book ID within 60 s on the same device -> ISSUE', r.body?.action === 'issue', JSON.stringify(r.body));
  ev = await col('scan_events').findOne({ _id: new ObjectId(r.body.event_id) });
  check('    issue event has member + copy snapshot (no join needed later)', ev?.member?.member_id > 0 && ev.copy?.book_code === CODE && ev.copy.title === 'Operating System Concepts (10th Ed.)', JSON.stringify(ev));
  r = await api('POST', '/api/scan', { book_code: CODE, device_id: RUN + '-a', mode: 'return' });
  check('return it again', r.body?.action === 'return', JSON.stringify(r.body));

  r = await api('POST', '/api/scan', { uid: CARD, device_id: RUN + '-b' });
  // move the card tap 61 s into the past, directly in MongoDB
  await col('scan_events').updateOne({ _id: new ObjectId(r.body.event_id) }, { $set: { scanned_at: new Date(Date.now() - 61 * 1000) } });
  r = await api('POST', '/api/scan', { book_code: CODE, device_id: RUN + '-b', mode: 'issue' });
  check('card tap 61 s old in scan_events -> refused "Scan the member card first"', r.body?.action === 'rejected' && /Scan the member card first/.test(r.body.message), JSON.stringify(r.body));
  const pending = await col('scan_events').countDocuments({ device_id: new RegExp('^' + RUN), action: 'pending' });
  check('no event left as pending', pending === 0, 'pending: ' + pending);

  // ---------- 3. reviews ----------
  console.log('\n3. Reviews (embedded array)');
  const before = await col('book_details').findOne({ book_id: 2 });
  r = await api('POST', '/api/books/2/reviews', { member_id: 17, rating: 5, comment: 'TEST great book' });
  check('POST review -> 201', r.status === 201, JSON.stringify(r.body));
  const after = await col('book_details').findOne({ book_id: 2 });
  check('    review $push-ed into the array with the member name from MySQL',
    after.reviews.length === before.reviews.length + 1 && after.reviews.at(-1).name === 'Riya Naik' && after.reviews.at(-1).date instanceof Date, JSON.stringify(after.reviews.at(-1)));
  r = await api('GET', '/api/books/2');
  const avg = after.reviews.reduce((n, x) => n + x.rating, 0) / after.reviews.length;
  check('    GET book shows the new average rating', r.body.details.avg_rating === Math.round(avg * 10) / 10, JSON.stringify(r.body.details).slice(0, 200));
  r = await api('POST', '/api/books/2/reviews', { member_id: 17, rating: 0 });
  check('rating 0 -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('POST', '/api/books/999999/reviews', { member_id: 17, rating: 3 });
  check('review for a book that is not in MySQL -> 404', r.status === 404, JSON.stringify(r.body));

  // ---------- 4. audit_log ----------
  console.log('\n4. audit_log entries');
  r = await api('POST', '/api/categories', { name: 'TEST Mongo Category' });
  const catId = r.body.category_id;
  await api('PUT', `/api/categories/${catId}`, { name: 'TEST Mongo Category 2' });
  await api('DELETE', `/api/categories/${catId}`);
  const entries = await col('audit_log').find({ entity: 'category', entity_id: catId }).sort({ at: 1 }).toArray();
  check('create, update, delete of a category -> 3 audit entries', entries.map((e) => e.action).join() === 'create,update,delete', JSON.stringify(entries));
  check('    update keeps before and after', entries[1]?.before?.name === 'TEST Mongo Category' && entries[1]?.after?.name === 'TEST Mongo Category 2');
  check('    delete keeps the old row in before, after = null', entries[2]?.before?.name === 'TEST Mongo Category 2' && entries[2]?.after === null);
  r = await api('POST', '/api/categories', { name: 'Computer Science' });
  check('a refused change (duplicate name -> 409) writes no audit entry',
    r.status === 409 && (await col('audit_log').countDocuments({ entity: 'category', 'after.name': 'Computer Science', action: 'create' })) === 0, JSON.stringify(r.body));
  const [[member]] = await pool.query('SELECT member_id FROM members WHERE rfid_uid = ?', [CARD]);
  r = await api('POST', '/api/reminders', { member_id: member.member_id, channel: 'email', book_code: CODE, title: 'TEST title', days_late: 2 });
  const reminder = await col('audit_log').findOne({ entity: 'member', entity_id: member.member_id, action: 'reminder_sent' });
  check('POST /api/reminders -> reminder_sent entry with channel and Book ID', r.status === 201 && reminder?.after?.channel === 'email' && reminder.after.book_code === CODE, JSON.stringify(reminder));

  // ---------- 5. consistency between MySQL and MongoDB ----------
  console.log('\n5. Cross-database consistency');
  const [books] = await pool.query('SELECT book_id FROM books');
  const mysqlIds = books.map((b) => b.book_id);
  const mongoIds = (await col('book_details').find({}, { projection: { book_id: 1 } }).toArray()).map((d) => d.book_id);
  check('every MySQL book has a book_details document', mysqlIds.every((id) => mongoIds.includes(id)), `missing: ${mysqlIds.filter((id) => !mongoIds.includes(id))}`);
  check('no orphan book_details (book_id not in MySQL)', mongoIds.every((id) => mysqlIds.includes(id)), `orphans: ${mongoIds.filter((id) => !mysqlIds.includes(id))}`);
  const [memberRows] = await pool.query('SELECT member_id FROM members');
  const memberIds = new Set(memberRows.map((m) => m.member_id));
  const reviewers = await col('book_details').distinct('reviews.member_id');
  check('every review points to a member that exists in MySQL', reviewers.every((id) => memberIds.has(id)), `unknown: ${reviewers.filter((id) => !memberIds.has(id))}`);

  // ---------- 6. indexes are used ----------
  console.log('\n6. Indexes');
  const plan = (e) => JSON.stringify(e.queryPlanner.winningPlan);
  let e = await col('scan_events').find({ device_id: 'desk-pc-01', scan_type: 'member', scanned_at: { $gte: new Date(Date.now() - 60000) } }).sort({ scanned_at: -1 }).limit(1).explain('executionStats');
  check('60 s window query uses index device_time (IXSCAN, no COLLSCAN)', /device_time/.test(plan(e)) && !/COLLSCAN/.test(plan(e)), plan(e).slice(0, 200));
  e = await col('book_details').find({ $text: { $search: '"transactions"' } }).explain('executionStats');
  check('book search uses the text index', /details_text/.test(plan(e)), plan(e).slice(0, 200));
  e = await col('audit_log').find({ entity: 'member', entity_id: 9 }).sort({ at: -1 }).explain('executionStats');
  check('member history uses index entity_history without a SORT stage', /entity_history/.test(plan(e)) && !/"SORT"/.test(plan(e)), plan(e).slice(0, 200));
}

main()
  .catch((err) => check('test crashed', false, err.stack))
  .finally(async () => {
    await stopServer();
    await cleanup();
    console.log('(test rows removed)');
    await closeDatabases();
    process.exit(summary() ? 0 : 1);
  });
