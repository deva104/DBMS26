// npm run test:scan
// Simulates the scan desk against the REAL database through the real API:
// member card tap -> Book ID (issue) -> same Book ID (return) -> late return fine ->
// rejected members -> unknown card / unknown Book ID, and more. Prints PASS / FAIL.
// Uses its own TEST members (cards FE:ED:..) and a TEST copy with Book ID 9990;
// everything it creates is deleted at the end. Test Book IDs are 9990-9999.
const { pool } = require('../src/db');
const { ObjectId } = require('mongodb');
const { mongo, connectMongo } = require('../src/mongo');
const { startServer, stopServer, closeDatabases, cleanupTestAudit, api, check, summary } = require('./test-utils');

const events = () => mongo().collection('scan_events'); // the scan log lives in MongoDB

const MEMBER_UID = 'FE:ED:00:01'; // TEST active student card
const BLOCKED_UID = 'FE:ED:00:02'; // TEST blocked student card
const UNKNOWN_UID = 'FE:ED:99:99'; // card that belongs to nobody
const BOOK_CODE = '9990'; // TEST copy of book 1
const UNKNOWN_CODE = '9999'; // Book ID that no copy has
const RUN = 'test-' + Date.now().toString(36); // device ids of this run start with this

let scansSent = 0;
async function tapCard(uid, device) {
  scansSent++;
  return api('POST', '/api/scan', { uid, device_id: `${RUN}-${device}` });
}
// mode = 'issue' | 'return' (the buttons on the Issue / Return page); left out = 'auto'
async function typeBook(code, device, mode) {
  scansSent++;
  const body = { book_code: code, device_id: `${RUN}-${device}` };
  if (mode) body.mode = mode;
  return api('POST', '/api/scan', body);
}

async function one(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows[0];
}

// Remove everything the test created (children first because of FK RESTRICT).
async function cleanup() {
  const ids = `SELECT member_id FROM members WHERE rfid_uid IN ('${MEMBER_UID}', '${BLOCKED_UID}')`;
  const copies = `SELECT copy_id FROM book_copies WHERE book_code BETWEEN '9990' AND '9999'`;
  await pool.query(
    `DELETE f FROM fines f JOIN issues i ON i.issue_id = f.issue_id
     WHERE i.member_id IN (${ids}) OR i.copy_id IN (${copies})`
  );
  await pool.query(`DELETE FROM issues WHERE member_id IN (${ids}) OR copy_id IN (${copies})`);
  await pool.query(`DELETE FROM book_copies WHERE book_code BETWEEN '9990' AND '9999'`);
  await pool.query(`DELETE FROM members WHERE rfid_uid IN ('${MEMBER_UID}', '${BLOCKED_UID}')`);
  await events().deleteMany({ device_id: /^test-/ });
  await cleanupTestAudit(); // the fine paid by the TEST member
}

async function main() {
  await connectMongo();
  await cleanup(); // in case an earlier run crashed half-way
  await pool.query(
    `INSERT INTO members (prn, name, email, department, member_type, rfid_uid, max_books, status) VALUES
     ('209901070198', 'Test Active Student',  'test.active@college.edu.in',  'CS', 'student', ?, 3, 'active'),
     ('209901070199', 'Test Blocked Student', 'test.blocked@college.edu.in', 'IT', 'student', ?, 3, 'blocked')`,
    [MEMBER_UID, BLOCKED_UID]
  );
  await pool.query("INSERT INTO book_copies (book_id, book_code, shelf_location) VALUES (1, ?, 'TEST')", [BOOK_CODE]);
  const member = await one('SELECT member_id FROM members WHERE rfid_uid = ?', [MEMBER_UID]);
  const copy = await one('SELECT copy_id FROM book_copies WHERE book_code = ?', [BOOK_CODE]);
  // (Aiven runs MySQL in ANSI mode: strings must use 'single quotes')
  const { due14 } = await one(`SELECT DATE_FORMAT(CURDATE() + INTERVAL 14 DAY, '%Y-%m-%d') AS due14`);

  await startServer();
  console.log('Scan flow test (device ids start with ' + RUN + ')\n');

  // 1. member card
  let r = await tapCard('fe:ed:00:01', 'A'); // lower case on purpose: the API must normalise it
  check('1. Member card tap -> member_ready', r.body?.action === 'member_ready', JSON.stringify(r.body));
  check('   reply has member name', r.body?.member?.name === 'Test Active Student');
  check('   scan logged with the normalised card UID', r.body?.scanned_code === MEMBER_UID, r.body?.scanned_code);

  // 2. Book ID within 60 s on the same device -> issue
  r = await typeBook(BOOK_CODE, 'A');
  check('2. Book ID within 60 s -> ISSUE', r.body?.action === 'issue', JSON.stringify(r.body));
  check('   due date is today + 14 days', r.body?.due_date === due14, `got ${r.body?.due_date}, expected ${due14}`);
  check('   reply has the Book ID', r.body?.book?.book_code === BOOK_CODE, JSON.stringify(r.body?.book));
  let row = await one('SELECT status FROM book_copies WHERE copy_id = ?', [copy.copy_id]);
  check('   DB: copy status is issued', row.status === 'issued', row.status);
  row = await one('SELECT COUNT(*) AS n FROM issues WHERE copy_id = ? AND return_date IS NULL', [copy.copy_id]);
  check('   DB: one open issue row', row.n === 1, 'open issues: ' + row.n);

  // 3. same Book ID again (no card needed) -> return, on time, no fine
  r = await typeBook(BOOK_CODE, 'Z');
  check('3. Same Book ID again -> RETURN', r.body?.action === 'return', JSON.stringify(r.body));
  check('   on time -> no fine', r.body?.fine === null, JSON.stringify(r.body?.fine));
  row = await one('SELECT status FROM book_copies WHERE copy_id = ?', [copy.copy_id]);
  check('   DB: copy status back to available', row.status === 'available', row.status);

  // 4. Book ID with no card first -> INFO
  r = await typeBook(BOOK_CODE, 'B');
  check('4. Book ID without a card -> INFO', r.body?.action === 'info' && /Book ID 9990/.test(r.body?.message), JSON.stringify(r.body));

  // 5. a ready member on ANOTHER device does not count
  await tapCard(MEMBER_UID, 'C');
  r = await typeBook(BOOK_CODE, 'D');
  check('5. Card on device C, Book ID on device D -> INFO (no issue)', r.body?.action === 'info', JSON.stringify(r.body));

  // 6. the window comes from MongoDB scan_events: make the card tap 61 s old there
  r = await tapCard(MEMBER_UID, 'E');
  await events().updateOne({ _id: new ObjectId(r.body.event_id) }, { $set: { scanned_at: new Date(Date.now() - 61 * 1000) } });
  r = await typeBook(BOOK_CODE, 'E');
  check('6. Card tap older than 60 s (in scan_events) -> INFO', r.body?.action === 'info', JSON.stringify(r.body));

  // 7. ready member followed by a REJECTED member on the same device -> book must not be issued
  await tapCard(MEMBER_UID, 'F');
  await tapCard(BLOCKED_UID, 'F');
  r = await typeBook(BOOK_CODE, 'F');
  check('7. Latest card on device was rejected -> INFO (no issue)', r.body?.action === 'info', JSON.stringify(r.body));

  // 8. borrow limit (max_books = 1 for this check)
  await pool.query('UPDATE members SET max_books = 1 WHERE member_id = ?', [member.member_id]);
  await tapCard(MEMBER_UID, 'G');
  await typeBook(BOOK_CODE, 'G'); // issue -> now 1 of 1
  r = await tapCard(MEMBER_UID, 'G');
  check('8. Member at borrow limit -> rejected', r.body?.action === 'rejected' && /limit reached/.test(r.body?.message), r.body?.message);
  await typeBook(BOOK_CODE, 'G'); // return it again
  await pool.query('UPDATE members SET max_books = 3 WHERE member_id = ?', [member.member_id]);

  // 9. late return creates a fine (pretend the book was issued 20 days ago, due 6 days ago)
  await tapCard(MEMBER_UID, 'H');
  r = await typeBook(BOOK_CODE, 'H');
  const issueId = r.body?.issue_id;
  await pool.query(
    'UPDATE issues SET issue_date = NOW() - INTERVAL 20 DAY, due_date = CURDATE() - INTERVAL 6 DAY WHERE issue_id = ?',
    [issueId]
  );
  r = await typeBook(BOOK_CODE, 'H');
  check('9. Late return -> RETURN with fine', r.body?.action === 'return' && r.body?.fine !== null, JSON.stringify(r.body));
  check('   fine = 6 days x Rs 2 = 12.00', r.body?.fine?.amount === '12.00', JSON.stringify(r.body?.fine));
  row = await one('SELECT amount, status FROM fines WHERE issue_id = ?', [issueId]);
  check('   DB: unpaid fine row of 12.00', row && row.amount === '12.00' && row.status === 'unpaid', JSON.stringify(row));
  const fineId = r.body?.fine?.fine_id;

  // 10. member with an unpaid fine cannot borrow
  r = await tapCard(MEMBER_UID, 'I');
  check('10. Member with unpaid fine -> rejected', r.body?.action === 'rejected' && /unpaid fine/.test(r.body?.message), r.body?.message);

  // 11. pay the fine -> can borrow again
  r = await api('POST', `/api/fines/${fineId}/pay`);
  check('11. Pay fine -> 200 and status paid', r.status === 200 && r.body?.fine?.status === 'paid', JSON.stringify(r.body));
  r = await tapCard(MEMBER_UID, 'I');
  check('    after paying -> member_ready again', r.body?.action === 'member_ready', r.body?.message);

  // 12. blocked member
  r = await tapCard(BLOCKED_UID, 'J');
  check('12. Blocked member card -> rejected', r.body?.action === 'rejected' && /blocked/.test(r.body?.message), r.body?.message);

  // 13. unknown card and unknown Book ID
  r = await tapCard(UNKNOWN_UID, 'K');
  check('13. Unknown card -> unregistered "Unknown card"', r.body?.action === 'unregistered' && /Unknown card/.test(r.body?.message), JSON.stringify(r.body));
  r = await typeBook(UNKNOWN_CODE, 'K');
  check('    unknown Book ID -> "No book with ID 9999"', r.body?.action === 'unregistered' && r.body?.message === 'No book with ID 9999', JSON.stringify(r.body));

  // 14. bad input is refused before anything is written
  r = await api('POST', '/api/scan', { uid: 'hello', device_id: `${RUN}-L` });
  check('14. Invalid card UID -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { book_code: '12a4', device_id: `${RUN}-L` });
  check('    Book ID not 4 digits (12a4) -> 400', r.status === 400 && /4 digits/.test(r.body?.error), JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { book_code: '123', device_id: `${RUN}-L` });
  check('    Book ID with 3 digits -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { uid: MEMBER_UID, book_code: BOOK_CODE, device_id: `${RUN}-L` });
  check('    both uid and book_code -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { device_id: `${RUN}-L` });
  check('    neither uid nor book_code -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { uid: MEMBER_UID });
  check('    missing device_id -> 400', r.status === 400, JSON.stringify(r.body));

  // 15a. ISSUE mode: an issued copy is refused (nothing is returned by mistake)
  await tapCard(MEMBER_UID, 'M');
  r = await typeBook(BOOK_CODE, 'M', 'issue');
  check('15a. Issue mode, card + Book ID -> ISSUE', r.body?.action === 'issue', JSON.stringify(r.body));
  r = await typeBook(BOOK_CODE, 'N', 'issue');
  check('     issue mode, copy already out -> rejected "already issued to <name>. Use Return."',
    r.body?.action === 'rejected' && r.body?.message === 'This book is already issued to Test Active Student. Use Return.', JSON.stringify(r.body));
  row = await one('SELECT COUNT(*) AS n FROM issues WHERE copy_id = ? AND return_date IS NULL', [copy.copy_id]);
  check('     DB: copy is still out (not returned)', row.n === 1, 'open issues: ' + row.n);

  // 15b. RETURN mode: returns an issued copy, refuses a copy on the shelf
  r = await typeBook(BOOK_CODE, 'N', 'return');
  check('15b. Return mode, copy out -> RETURN', r.body?.action === 'return', JSON.stringify(r.body));
  r = await typeBook(BOOK_CODE, 'N', 'return');
  check('     return mode, copy on the shelf -> rejected "This book is not issued."',
    r.body?.action === 'rejected' && /^This book is not issued./.test(r.body?.message), JSON.stringify(r.body));
  row = await one('SELECT status FROM book_copies WHERE copy_id = ?', [copy.copy_id]);
  check('     DB: copy still available', row.status === 'available', row.status);

  // 15c. ISSUE mode without a card -> refused (auto mode would only show info)
  r = await typeBook(BOOK_CODE, 'O', 'issue');
  check('15c. Issue mode, no card in 60 s -> rejected "Scan the member card first"',
    r.body?.action === 'rejected' && /Scan the member card first/.test(r.body?.message), JSON.stringify(r.body));
  r = await api('POST', '/api/scan', { book_code: BOOK_CODE, device_id: `${RUN}-O`, mode: 'borrow' });
  check('     unknown mode -> 400 (nothing logged)', r.status === 400 && /mode/.test(r.body?.error), JSON.stringify(r.body));

  // 15d. card reply carries PRN and the reason when refused (shown on the Issue page)
  r = await tapCard(MEMBER_UID, 'P');
  check('15d. Card reply has PRN, books out and limit', r.body?.member?.prn === '209901070198' && r.body.member.books_out === 0 && r.body.member.max_books === 3, JSON.stringify(r.body?.member));
  r = await tapCard(BLOCKED_UID, 'P');
  check('     refused card reply has reason "member is blocked"', r.body?.reason === 'member is blocked', JSON.stringify(r.body));

  // 15. every valid scan was logged and every log row got its final action
  const runFilter = { device_id: new RegExp('^' + RUN + '-') };
  row = { n: await events().countDocuments(runFilter), pending: await events().countDocuments({ ...runFilter, action: 'pending' }) };
  check(`15. scan_events (MongoDB) has all ${scansSent} scans`, row.n === scansSent, `logged ${row.n}`);
  check('    no log row left as pending', Number(row.pending) === 0, `pending: ${row.pending}`);
  row = { n: await events().countDocuments({ ...runFilter, scan_type: 'book', scanned_code: BOOK_CODE, 'copy.book_code': BOOK_CODE }) };
  check('    book scans stored the Book ID and an embedded copy snapshot', row.n > 0, `rows: ${row.n}`);

  // 16. "Last 5 scans" comes from the database (survives a page reload)
  r = await api('GET', `/api/scans/recent?device_id=${RUN}-A&limit=5`);
  check('16. Recent scans of device A: 2 rows, newest first (issue, then card)',
    r.status === 200 && r.body.length === 2 && r.body[0].action === 'issue' && r.body[1].action === 'member_ready', JSON.stringify(r.body));
  check('    recent scans show the book title and the member name (LEFT JOINs)',
    r.body[0]?.book_title === 'Database System Concepts (7th Ed.)' && r.body[1]?.member_name === 'Test Active Student', JSON.stringify(r.body));
  r = await api('GET', `/api/scans/recent?device_id=${RUN}-K&limit=5`);
  check('    unknown card / Book ID -> no name, no title', r.body.length === 2 && r.body.every((x) => x.member_name === null && x.book_title === null), JSON.stringify(r.body));
  r = await api('GET', `/api/scans/recent?device_id=${RUN}-A&limit=1`);
  check('    limit=1 -> only the newest scan', r.status === 200 && r.body.length === 1 && r.body[0].scanned_code === BOOK_CODE, JSON.stringify(r.body));
  r = await api('GET', '/api/scans/recent');
  check('    missing device_id -> 400', r.status === 400, JSON.stringify(r.body));
  r = await api('GET', `/api/scans/recent?device_id=${RUN}-A&limit=500`);
  check('    limit above 50 -> 400', r.status === 400, JSON.stringify(r.body));
}

main()
  .catch((err) => {
    check('test crashed', false, err.stack);
  })
  .finally(async () => {
    await stopServer();
    await cleanup();
    console.log('(test rows removed)');
    await closeDatabases();
    process.exit(summary() ? 0 : 1);
  });
