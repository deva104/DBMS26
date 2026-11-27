// npm run test:crud
// Smoke-tests every API route against the real database: CRUD for categories,
// books, copies and members (plus friendly errors), issues, fines, reports,
// activity and health, and the MongoDB side (book details, reviews, text search,
// audit history, reminders, Mongo reports). Test rows are named "TEST ..." and removed at the end.
const { pool } = require('../src/db');
const { mongo, connectMongo } = require('../src/mongo');
const { startServer, stopServer, closeDatabases, cleanupTestAudit, api, check, summary } = require('./test-utils');

const code = '9991'; // test copy Book ID (test Book IDs are 9990-9999)
const uid = 'C0:FF:EE:02'; // test member card

async function cleanup() {
  await pool.query("DELETE FROM book_copies WHERE book_code BETWEEN '9990' AND '9999'");
  await pool.query("DELETE FROM members WHERE prn IN ('TEST-CRUD-1', '209901070197')");
  const [testBooks] = await pool.query("SELECT book_id FROM books WHERE isbn LIKE 'TEST-ISBN-%'");
  await mongo().collection('book_details').deleteMany({ book_id: { $in: testBooks.map((b) => b.book_id) } });
  await pool.query("DELETE FROM books WHERE isbn LIKE 'TEST-ISBN-%'");
  await pool.query("DELETE FROM categories WHERE name LIKE 'TEST Category%'");
  await cleanupTestAudit();
}

const is = (r, status) => r.status === status;
const show = (r) => `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`;

async function main() {
  await connectMongo();
  await cleanup();
  await startServer();

  console.log('Health');
  let r = await api('GET', '/api/health');
  check('GET /api/health -> ok', is(r, 200) && r.body.ok === true, show(r));
  check('    health shows MySQL and MongoDB separately', r.body.mysql?.ok === true && r.body.mongodb?.ok === true && /^8\./.test(r.body.mysql.version), show(r));

  // ---------------- categories ----------------
  console.log('\nCategories');
  r = await api('GET', '/api/categories');
  check('GET list (6 seeded)', is(r, 200) && r.body.length >= 6, show(r));
  r = await api('POST', '/api/categories', { name: 'TEST Category' });
  check('POST create -> 201', is(r, 201), show(r));
  const catId = r.body.category_id;
  r = await api('GET', `/api/categories/${catId}`);
  check('GET one', is(r, 200) && r.body.name === 'TEST Category', show(r));
  r = await api('PUT', `/api/categories/${catId}`, { name: 'TEST Category renamed' });
  check('PUT update', is(r, 200) && r.body.name === 'TEST Category renamed', show(r));
  r = await api('POST', '/api/categories', { name: 'Computer Science' });
  check('POST duplicate name -> 409', is(r, 409), show(r));
  r = await api('POST', '/api/categories', {});
  check('POST without name -> 400', is(r, 400), show(r));
  r = await api('DELETE', '/api/categories/1');
  check('DELETE category that has books -> 409 friendly message', is(r, 409) && /still has books/.test(r.body.error), show(r));
  r = await api('GET', '/api/categories/abc');
  check('GET with bad id -> 400', is(r, 400), show(r));
  r = await api('GET', '/api/categories');
  check('GET list has a book count per category (new one has 0)',
    is(r, 200) && r.body.find((c) => c.category_id === catId)?.books === 0 && r.body.find((c) => c.category_id === 1)?.books > 0, show(r));

  // ---------------- books ----------------
  console.log('\nBooks');
  r = await api('GET', '/api/books');
  check('GET list (18 seeded)', is(r, 200) && r.body.length >= 18, show(r));
  r = await api('GET', '/api/books?q=Database');
  check('GET list ?q=Database finds the DBMS book', is(r, 200) && r.body.some((b) => b.book_id === 1), show(r));
  // search: one value matched against title / author / ISBN / publisher / category / Book ID
  const ids = (res) => (res.body || []).map((b) => b.book_id).sort((a, b) => a - b).join(',');
  r = await api('GET', '/api/books?q=1022');
  check('search by Book ID 1022 -> only "Design of Steel Structures" (book 15)', is(r, 200) && ids(r) === '15', show(r));
  r = await api('GET', '/api/books?q=978-93-5532-503-6');
  check('search by ISBN with hyphens -> book 1', is(r, 200) && ids(r) === '1', show(r));
  r = await api('GET', '/api/books?q=9789355325036');
  check('search by ISBN without hyphens -> book 1', is(r, 200) && ids(r) === '1', show(r));
  r = await api('GET', '/api/books?q=Khanna');
  check('search by publisher (Khanna) -> book 16', is(r, 200) && ids(r) === '16', show(r));
  r = await api('GET', '/api/books?q=Civil%20Engineering');
  check('search by category name -> books 14, 15', is(r, 200) && ids(r) === '14,15', show(r));
  r = await api('GET', '/api/books?q=Silberschatz');
  check('search by author -> books 1, 2', is(r, 200) && ids(r) === '1,2', show(r));
  r = await api('GET', '/api/books?q=zzzz-no-such-book');
  check('search with no match -> empty list', is(r, 200) && r.body.length === 0, show(r));
  const book = {
    isbn: 'TEST-ISBN-0001', title: 'TEST Book', author: 'Test Author', publisher: 'Test Press', pub_year: 2024, category_id: catId,
    description: 'A TEST book about quixotic widgets.', keywords: 'Zyxwidget, testing', pages: 123,
  };
  r = await api('POST', '/api/books', book);
  check('POST create -> 201', is(r, 201), show(r));
  const bookId = r.body.book_id;
  let doc = await mongo().collection('book_details').findOne({ book_id: bookId });
  check('    MongoDB book_details created with the same book_id', doc && doc.description === book.description && doc.keywords.join() === 'zyxwidget,testing' && doc.reviews.length === 0, JSON.stringify(doc));
  r = await api('GET', `/api/books/${bookId}`);
  check('GET one (empty copies list + details from MongoDB)', is(r, 200) && Array.isArray(r.body.copies) && r.body.copies.length === 0 && r.body.details.pages === 123, show(r));
  r = await api('PUT', `/api/books/${bookId}`, { ...book, title: 'TEST Book 2nd Ed.', keywords: 'zyxwidget, testing, second' });
  check('PUT update', is(r, 200) && r.body.title === 'TEST Book 2nd Ed.', show(r));
  doc = await mongo().collection('book_details').findOne({ book_id: bookId });
  check('    PUT also updated the keywords in MongoDB', doc?.keywords.length === 3 && doc.description === book.description, JSON.stringify(doc));
  r = await api('GET', '/api/books?q=zyxwidget');
  check('search by a keyword -> found through the MongoDB text index', is(r, 200) && r.body.length === 1 && r.body[0].book_id === bookId, show(r));
  r = await api('GET', '/api/books?q=normalization');
  check('search "normalization" (only in the description / keywords) -> book 1', is(r, 200) && r.body.some((b) => b.book_id === 1), show(r));

  // reviews: embedded array in book_details, member id checked in MySQL
  r = await api('POST', `/api/books/${bookId}/reviews`, { member_id: 1, rating: 4, comment: 'TEST review' });
  check('POST review -> 201, average 4', is(r, 201) && r.body.avg_rating === 4 && r.body.reviews.length === 1 && r.body.reviews[0].name === 'Aarav Kulkarni', show(r));
  r = await api('POST', `/api/books/${bookId}/reviews`, { member_id: 2, rating: 5, comment: 'TEST second review' });
  check('second review -> average 4.5', is(r, 201) && r.body.avg_rating === 4.5, show(r));
  r = await api('POST', `/api/books/${bookId}/reviews`, { member_id: 1, rating: 6 });
  check('review with rating 6 -> 400', is(r, 400) && /1 to 5/.test(r.body.error), show(r));
  r = await api('POST', `/api/books/${bookId}/reviews`, { member_id: 999999, rating: 3 });
  check('review by a member that does not exist in MySQL -> 400', is(r, 400) && /No member/.test(r.body.error), show(r));
  r = await api('GET', `/api/audit?entity=book&entity_id=${bookId}`);
  check('GET /api/audit book history: 2 reviews, update, create', is(r, 200) && r.body.map((a) => a.action).join() === 'update,update,update,create', show(r));
  r = await api('POST', '/api/books', { ...book });
  check('POST duplicate ISBN -> 409', is(r, 409), show(r));
  r = await api('POST', '/api/books', { ...book, isbn: 'TEST-ISBN-0002', category_id: 99999 });
  check('POST with missing category -> 400', is(r, 400), show(r));
  r = await api('POST', '/api/books', { ...book, isbn: 'TEST-ISBN-0003', pub_year: 1500 });
  check('POST with pub_year 1500 -> 400 (CHECK constraint)', is(r, 400) && /pub_year/.test(r.body.error), show(r));
  r = await api('DELETE', '/api/books/1');
  check('DELETE book that has copies -> 409 friendly message', is(r, 409) && /still has copies/.test(r.body.error), show(r));

  // ---------------- copies ----------------
  console.log('\nCopies');
  r = await api('GET', '/api/copies/next-code');
  check('GET next-code -> next free 4-digit Book ID (1026 after seed)', is(r, 200) && /^[0-9]{4}$/.test(r.body.next_code), show(r));
  r = await api('GET', '/api/copies/code/1001');
  check('GET copy by Book ID 1001 -> issued, with borrower name, PRN, phone, email',
    is(r, 200) && r.body.status === 'issued' && r.body.borrower === 'Aarav Kulkarni' && r.body.prn === '202301070011' && r.body.phone && r.body.email && r.body.due_date, show(r));
  r = await api('GET', '/api/copies/code/1022');
  check('GET copy by Book ID 1022 -> available, no borrower', is(r, 200) && r.body.status === 'available' && r.body.borrower === null, show(r));
  r = await api('GET', '/api/copies/code/9999');
  check('GET copy by unknown Book ID -> 404 "No book with ID 9999"', is(r, 404) && r.body.error === 'No book with ID 9999', show(r));
  r = await api('GET', '/api/copies/code/12');
  check('GET copy by 2-digit Book ID -> 400', is(r, 400), show(r));
  r = await api('GET', '/api/copies?book_id=1');
  check('GET copies of book 1 -> issued copy 1001 shows its borrower', is(r, 200) && r.body.find((c) => c.book_code === '1001')?.borrower === 'Aarav Kulkarni', show(r));
  r = await api('POST', '/api/copies', { book_id: bookId, book_code: code, shelf_location: 'T-1' });
  check('POST create with Book ID 9991 -> 201', is(r, 201) && r.body.book_code === code, show(r));
  const copyId = r.body.copy_id;
  r = await api('GET', '/api/copies/next-code');
  check('GET next-code after 9991 exists -> 9992', is(r, 200) && r.body.next_code === '9992', show(r));
  r = await api('POST', '/api/copies', { book_id: bookId, book_code: '1001' });
  check('POST duplicate Book ID 1001 -> 409 friendly message', is(r, 409) && /Book ID 1001 is already used/.test(r.body.error), show(r));
  r = await api('POST', '/api/copies', { book_id: bookId, book_code: '12' });
  check('POST Book ID with 2 digits -> 400', is(r, 400) && /4 digits/.test(r.body.error), show(r));
  r = await api('POST', '/api/copies', { book_id: bookId, book_code: 'ab12' });
  check('POST Book ID with letters -> 400', is(r, 400), show(r));
  r = await api('POST', '/api/copies', { book_id: bookId });
  check('POST without Book ID -> 400', is(r, 400), show(r));
  r = await api('GET', `/api/copies?book_id=${bookId}`);
  check('GET list ?book_id=', is(r, 200) && r.body.length === 1, show(r));
  r = await api('GET', '/api/copies');
  check('GET list (all, 25 seeded)', is(r, 200) && r.body.length >= 26, show(r));
  r = await api('GET', `/api/copies/${copyId}`);
  check('GET one', is(r, 200) && r.body.title === 'TEST Book 2nd Ed.', show(r));
  r = await api('PUT', `/api/copies/${copyId}`, { book_id: bookId, book_code: '9992', shelf_location: 'T-2', status: 'lost' });
  check('PUT update (new Book ID 9992, shelf, lost)', is(r, 200) && r.body.status === 'lost' && r.body.book_code === '9992', show(r));
  r = await api('PUT', `/api/copies/${copyId}`, { book_id: bookId, book_code: '1002', shelf_location: 'T-2', status: 'lost' });
  check('PUT to a Book ID another copy has -> 409', is(r, 409) && /already used/.test(r.body.error), show(r));
  r = await api('PUT', '/api/copies/1', { book_id: 1, book_code: '1001', shelf_location: 'CS-1A', status: 'available' });
  check('PUT issued copy to available -> 409 (must return at scan desk)', is(r, 409), show(r));
  r = await api('DELETE', '/api/copies/1');
  check('DELETE copy with loan history -> 409 friendly message', is(r, 409) && /loan history/.test(r.body.error), show(r));
  r = await api('DELETE', `/api/copies/${copyId}`);
  check('DELETE test copy -> 200', is(r, 200), show(r));
  r = await api('GET', `/api/copies/${copyId}`);
  check('GET deleted copy -> 404', is(r, 404), show(r));

  r = await api('DELETE', `/api/books/${bookId}`);
  check('DELETE test book -> 200', is(r, 200), show(r));
  check('    its book_details document was deleted too', (await mongo().collection('book_details').countDocuments({ book_id: bookId })) === 0);
  r = await api('DELETE', `/api/categories/${catId}`);
  check('DELETE test category -> 200', is(r, 200), show(r));
  r = await api('GET', `/api/categories/${catId}`);
  check('GET deleted category -> 404', is(r, 404), show(r));

  // ---------------- members ----------------
  console.log('\nMembers');
  r = await api('GET', '/api/members');
  check('GET list (18 seeded, with books_out and unpaid_fines)', is(r, 200) && r.body.length >= 18 && 'books_out' in r.body[0], show(r));
  const mem = { prn: 'TEST-CRUD-1', name: 'TEST Member', email: 'test.crud@college.edu.in', phone: '9876543210', department: 'Civil', member_type: 'faculty', rfid_uid: uid };
  r = await api('POST', '/api/members', mem);
  check('POST create -> 201 (faculty gets max_books 5)', is(r, 201) && r.body.max_books === 5, show(r));
  const memberId = r.body.member_id;
  r = await api('GET', `/api/members/${memberId}`);
  check('GET one (with current_books and fines)', is(r, 200) && Array.isArray(r.body.current_books), show(r));
  r = await api('PUT', `/api/members/${memberId}`, { ...mem, name: 'TEST Member Renamed', status: 'blocked' });
  check('PUT update', is(r, 200) && r.body.status === 'blocked', show(r));
  r = await api('POST', '/api/members', { ...mem, prn: 'TEST-CRUD-2', email: 'x@college.edu.in', rfid_uid: null, phone: '12345' });
  check('POST bad phone -> 400 (CHECK constraint)', is(r, 400) && /phone/.test(r.body.error), show(r));
  r = await api('POST', '/api/members', { ...mem, prn: 'TEST-CRUD-2', email: 'y@college.edu.in', rfid_uid: null, department: 'Arts' });
  check('POST bad department -> 400 (CHECK constraint)', is(r, 400) && /department/.test(r.body.error), show(r));
  r = await api('POST', '/api/members', { ...mem, prn: 'TEST-CRUD-2', rfid_uid: null });
  check('POST duplicate email -> 409', is(r, 409) && /email/.test(r.body.error), show(r));
  r = await api('POST', '/api/members', { ...mem, prn: 'TEST-CRUD-2', email: 'v@college.edu.in', rfid_uid: '04:04:4a:e2:1c:15:91' });
  check('POST card UID already given to Riya -> 409 friendly message', is(r, 409) && /Card UID .* already given/.test(r.body.error), show(r));
  r = await api('POST', '/api/members', { ...mem, prn: 'TEST-CRUD-2', email: 'z@college.edu.in', member_type: 'alien', rfid_uid: null });
  check('POST bad member_type -> 400', is(r, 400), show(r));
  r = await api('POST', '/api/reminders', { member_id: memberId, channel: 'whatsapp', book_code: '9991', title: 'TEST Book', days_late: 3 });
  check('POST /api/reminders -> 201 (saved in MongoDB audit_log)', is(r, 201), show(r));
  r = await api('POST', '/api/reminders', { member_id: memberId, channel: 'pigeon' });
  check('POST /api/reminders with an unknown channel -> 400', is(r, 400), show(r));
  r = await api('POST', '/api/reminders', { member_id: 999999, channel: 'call' });
  check('POST /api/reminders for a missing member -> 404', is(r, 404), show(r));
  r = await api('GET', `/api/audit?entity=member&entity_id=${memberId}`);
  check('GET /api/audit member history: reminder_sent, update, create (newest first)', is(r, 200) && r.body.map((a) => a.action).join() === 'reminder_sent,update,create', show(r));
  check('    update entry keeps before and after', r.body[1]?.before?.name === 'TEST Member' && r.body[1]?.after?.status === 'blocked', show(r));
  r = await api('GET', '/api/audit?entity=table&entity_id=1');
  check('GET /api/audit with an unknown entity -> 400', is(r, 400), show(r));
  r = await api('DELETE', '/api/members/1');
  check('DELETE member with loan history -> 409 friendly message', is(r, 409) && /loan history/.test(r.body.error), show(r));
  r = await api('DELETE', `/api/members/${memberId}`);
  check('DELETE test member -> 200', is(r, 200), show(r));
  r = await api('GET', `/api/members/${memberId}`);
  check('GET deleted member -> 404', is(r, 404), show(r));

  // student PRN rule: 4-digit year + 01070 + roll 001-199 (backend check + CHECK constraint)
  const stu = { prn: '209901070197', name: 'TEST Student', email: 'test.student@college.edu.in', department: 'ENTC', member_type: 'student' };
  const prnMsg = /PRN must look like 202401070086, last 3 digits 001-199/;
  for (const bad of ['2024CS0099', '202401070000', '202401070200', '2024010700861', '202401080086']) {
    r = await api('POST', '/api/members', { ...stu, prn: bad });
    check(`POST student with PRN ${bad} -> 400 clear message`, is(r, 400) && prnMsg.test(r.body.error), show(r));
  }
  r = await api('POST', '/api/members', stu);
  check('POST student with PRN 209901070197 -> 201 (max_books 3)', is(r, 201) && r.body.max_books === 3, show(r));
  const stuId = r.body.member_id;
  r = await api('PUT', `/api/members/${stuId}`, { ...stu, prn: 'FAC-XX-1' });
  check('PUT student to a faculty-style PRN -> 400', is(r, 400) && prnMsg.test(r.body.error), show(r));
  r = await api('PUT', `/api/members/${stuId}`, { ...stu, prn: 'FAC-XX-1', member_type: 'faculty' });
  check('PUT same member as faculty with employee id -> 200', is(r, 200), show(r));
  r = await api('DELETE', `/api/members/${stuId}`);
  check('DELETE test student -> 200', is(r, 200), show(r));

  // search: one value matched against name, PRN, email, phone, department, card UID
  const names = (res) => (res.body || []).map((m) => m.name).join(',');
  r = await api('GET', '/api/members?q=202401070050');
  check('search by PRN -> Riya Naik', is(r, 200) && names(r) === 'Riya Naik', show(r));
  r = await api('GET', '/api/members?q=sahil.bhide@');
  check('search by email -> Sahil Bhide', is(r, 200) && names(r) === 'Sahil Bhide', show(r));
  r = await api('GET', '/api/members?q=9822011101');
  check('search by phone -> Aarav Kulkarni', is(r, 200) && names(r) === 'Aarav Kulkarni', show(r));
  r = await api('GET', '/api/members?q=ENTC');
  check('search by department ENTC -> only ENTC members', is(r, 200) && r.body.length >= 4 && r.body.every((m) => m.department === 'ENTC'), show(r));
  r = await api('GET', '/api/members?q=04:04:4A');
  check('search by card UID with colons -> Riya Naik', is(r, 200) && names(r) === 'Riya Naik', show(r));
  r = await api('GET', '/api/members?q=04f82f');
  check('search by card UID without colons, lower case -> Sahil Bhide', is(r, 200) && names(r) === 'Sahil Bhide', show(r));
  r = await api('GET', '/api/members?q=nobody-like-this');
  check('search with no match -> empty list', is(r, 200) && r.body.length === 0, show(r));
  r = await api('GET', '/api/members/1');
  check('GET member 1 -> current books carry days_late (for contact messages)', is(r, 200) && r.body.current_books.every((b) => 'days_late' in b), show(r));

  // ---------------- issues & fines ----------------
  console.log('\nIssues and fines');
  r = await api('GET', '/api/issues?status=open');
  check('GET /api/issues?status=open (rows carry the Book ID)', is(r, 200) && r.body.every((i) => i.return_date === null && /^[0-9]{4}$/.test(i.book_code)), show(r));
  r = await api('GET', '/api/issues?status=overdue');
  check('GET /api/issues?status=overdue (all overdue)', is(r, 200) && r.body.length > 0 && r.body.every((i) => i.state === 'overdue'), show(r));
  check('   overdue rows include member PRN, phone and email (contact buttons)',
    r.body.every((i) => i.prn && /^[6-9][0-9]{9}$/.test(i.phone) && /@/.test(i.email) && i.days_late > 0), show(r));
  r = await api('GET', '/api/issues?status=all');
  check('GET /api/issues?status=all', is(r, 200) && r.body.length >= 20, show(r));
  r = await api('GET', '/api/issues?status=bad');
  check('GET /api/issues?status=bad -> 400', is(r, 400), show(r));
  r = await api('GET', '/api/fines?status=unpaid');
  check('GET /api/fines?status=unpaid', is(r, 200) && r.body.every((f) => f.status === 'unpaid'), show(r));
  r = await api('POST', '/api/fines/1/pay');
  check('POST pay an already paid fine -> 409', is(r, 409), show(r));
  r = await api('POST', '/api/fines/999999/pay');
  check('POST pay a missing fine -> 404', is(r, 404), show(r));

  // ---------------- reports ----------------
  console.log('\nReports');
  r = await api('GET', '/api/reports');
  check('GET /api/reports lists 13 reports (6 MySQL + 7 MongoDB)', is(r, 200) && r.body.filter((x) => x.db === 'MySQL').length === 6 && r.body.filter((x) => x.db === 'MongoDB').length === 7, show(r));
  check('    daily_footfall is a MongoDB report now', r.body?.find((x) => x.name === 'daily_footfall')?.db === 'MongoDB', show(r));
  for (const rep of r.body || []) {
    const out = await api('GET', `/api/reports/${rep.name}`);
    check(`GET /api/reports/${rep.name} (${out.body?.rows?.length} rows)`, is(out, 200) && Array.isArray(out.body.rows), show(out));
  }
  r = await api('GET', '/api/reports/member_books?member_id=1');
  check('member_books for member 1 (Aarav holds 2 books)', is(r, 200) && r.body.rows.length === 2, show(r));
  r = await api('GET', '/api/reports/daily_footfall');
  check('daily_footfall: 7 days, 31 seed scans, shows the pipeline', is(r, 200) && r.body.rows.length === 7 && r.body.rows.reduce((n, x) => n + x.total_scans, 0) >= 31 && /db\.scan_events\.aggregate/.test(r.body.query), show(r));
  r = await api('GET', '/api/reports/top_rated_books');
  check('top_rated_books has titles from MySQL', is(r, 200) && r.body.rows.length > 0 && r.body.rows.every((x) => x.title && x.avg_rating >= 1), show(r));
  r = await api('GET', '/api/reports/nope');
  check('unknown report -> 404', is(r, 404), show(r));

  // ---------------- activity & misc ----------------
  console.log('\nActivity and misc');
  r = await api('GET', '/api/activity');
  check('GET /api/activity (scans from MongoDB + counts from MySQL)', is(r, 200) && r.body.logs.length > 0 && r.body.counts.members >= 18 && r.body.last_at, show(r));
  const last = r.body.last_at;
  r = await api('GET', `/api/activity?since=${encodeURIComponent(last)}`);
  check('GET /api/activity?since=<newest> -> no new logs', is(r, 200) && r.body.logs.length === 0, show(r));
  r = await api('GET', '/api/activity?since=yesterday-ish');
  check('GET /api/activity?since=not-a-time -> 400', is(r, 400), show(r));
  r = await api('GET', '/api/nothing-here');
  check('unknown /api route -> 404 JSON', is(r, 404) && r.body.error, show(r));
  r = await api('POST', '/api/members', '{bad json');
  check('invalid JSON body -> 400', is(r, 400), show(r));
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
