// /api/members - CRUD for library members (students and faculty)
const router = require('express').Router();
const { pool } = require('../db');
const { audit } = require('../mongo');
const { httpError, toId, text, int, oneOf, normalizeUid } = require('../helpers');

// the columns copied into audit_log "before" / "after"
const MEMBER_COLS = 'prn, name, email, phone, department, member_type, rfid_uid, max_books, status';

// Student PRN = 4-digit admission year + '01070' + roll number 001-199 (e.g. 202401070086).
// Same rule as the CHECK constraint chk_members_prn in schema.sql.
const STUDENT_PRN = /^20[0-9]{2}01070(00[1-9]|0[1-9][0-9]|1[0-9][0-9])$/;
const PRN_MESSAGE = 'PRN must look like 202401070086, last 3 digits 001-199';

// Read and check the fields of a member from the request body.
function readMember(body = {}) {
  const memberType = oneOf(body, 'member_type', ['student', 'faculty'], 'student');
  const prn = text(body, 'prn', { required: true, max: 20 });
  if (memberType === 'student' && !STUDENT_PRN.test(prn)) throw httpError(400, PRN_MESSAGE);
  return {
    prn,
    name: text(body, 'name', { required: true, max: 100 }),
    email: text(body, 'email', { required: true, max: 100 }),
    phone: text(body, 'phone', { max: 10 }),
    department: text(body, 'department', { required: true, max: 10 }),
    member_type: memberType,
    rfid_uid: normalizeUid(body.rfid_uid),
    // business rule: students may hold 3 books, faculty 5 (unless given explicitly)
    max_books: int(body, 'max_books') || (memberType === 'faculty' ? 5 : 3),
    status: oneOf(body, 'status', ['active', 'blocked'], 'active'),
  };
}

// GET /api/members?q=text  - list with books out and unpaid fines (correlated subqueries).
// One search value is matched against name, PRN, email, phone, department and card UID.
// Note: LIKE '%text%' starts with a wildcard, so MySQL cannot use a normal B-tree
// index and scans the table. That is fine for a college library (a few thousand
// members); a much bigger system would use a FULLTEXT index instead.
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = '%' + q + '%';
  const uidLike = '%' + q.replace(/[:\s-]/g, '') + '%'; // card UID typed with or without colons
  const [rows] = await pool.execute(
    `SELECT m.member_id, m.prn, m.name, m.email, m.phone, m.department, m.member_type,
            m.rfid_uid, m.max_books, m.status, m.joined_on,
            (SELECT COUNT(*) FROM issues i
              WHERE i.member_id = m.member_id AND i.return_date IS NULL) AS books_out,
            (SELECT COALESCE(SUM(f.amount), 0) FROM fines f
              JOIN issues i ON i.issue_id = f.issue_id
              WHERE i.member_id = m.member_id AND f.status = 'unpaid') AS unpaid_fines
     FROM members m
     WHERE m.name LIKE ? OR m.prn LIKE ? OR m.email LIKE ? OR m.phone LIKE ?
        OR m.department LIKE ? OR REPLACE(m.rfid_uid, ':', '') LIKE ?
     ORDER BY m.member_id`,
    [like, like, like, like, like, uidLike]
  );
  res.json(rows);
});

// GET /api/members/:id  - one member with current books and all fines
router.get('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [members] = await pool.execute('SELECT * FROM members WHERE member_id = ?', [id]);
  if (members.length === 0) throw httpError(404, 'Member not found');
  const [books] = await pool.execute(
    `SELECT i.issue_id, b.title, c.book_code, i.issue_date, i.due_date,
            CASE WHEN i.due_date < CURDATE() THEN DATEDIFF(CURDATE(), i.due_date) ELSE 0 END AS days_late
     FROM issues i
     JOIN book_copies c ON c.copy_id = i.copy_id
     JOIN books b       ON b.book_id = c.book_id
     WHERE i.member_id = ? AND i.return_date IS NULL
     ORDER BY i.due_date`,
    [id]
  );
  const [fines] = await pool.execute(
    `SELECT f.fine_id, f.amount, f.status, f.paid_on, b.title
     FROM fines f
     JOIN issues i      ON i.issue_id = f.issue_id
     JOIN book_copies c ON c.copy_id  = i.copy_id
     JOIN books b       ON b.book_id  = c.book_id
     WHERE i.member_id = ?
     ORDER BY f.fine_id`,
    [id]
  );
  res.json({ ...members[0], current_books: books, fines });
});

// POST /api/members
router.post('/', async (req, res) => {
  const m = readMember(req.body);
  const [result] = await pool.execute(
    `INSERT INTO members (prn, name, email, phone, department, member_type, rfid_uid, max_books, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [m.prn, m.name, m.email, m.phone, m.department, m.member_type, m.rfid_uid, m.max_books, m.status]
  );
  await audit('member', result.insertId, 'create', null, m);
  res.status(201).json({ member_id: result.insertId, ...m });
});

// PUT /api/members/:id
router.put('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const m = readMember(req.body);
  const [old] = await pool.execute(`SELECT ${MEMBER_COLS} FROM members WHERE member_id = ?`, [id]);
  if (old.length === 0) throw httpError(404, 'Member not found');
  const [result] = await pool.execute(
    `UPDATE members SET prn = ?, name = ?, email = ?, phone = ?, department = ?,
            member_type = ?, rfid_uid = ?, max_books = ?, status = ?
     WHERE member_id = ?`,
    [m.prn, m.name, m.email, m.phone, m.department, m.member_type, m.rfid_uid, m.max_books, m.status, id]
  );
  if (result.affectedRows === 0) throw httpError(404, 'Member not found');
  await audit('member', id, 'update', old[0], m);
  res.json({ member_id: id, ...m });
});

// DELETE /api/members/:id  (blocked by FK RESTRICT if the member ever borrowed)
router.delete('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [old] = await pool.execute(`SELECT ${MEMBER_COLS} FROM members WHERE member_id = ?`, [id]);
  if (old.length === 0) throw httpError(404, 'Member not found');
  await pool.execute('DELETE FROM members WHERE member_id = ?', [id]); // FK RESTRICT may refuse
  await audit('member', id, 'delete', old[0], null);
  res.json({ deleted: true, member_id: id });
});

module.exports = router;
