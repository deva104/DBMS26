// /api/copies - CRUD for physical book copies.
// Each copy has a 4-digit Book ID (book_code) written inside its cover - no RFID sticker.
const router = require('express').Router();
const { pool } = require('../db');
const { audit } = require('../mongo');
const { httpError, toId, text, bookCode } = require('../helpers');

// Copy + book + (only if the copy is out) the open loan and the borrower's contact details.
// The LEFT JOINs give NULL borrower columns for copies on the shelf.
const COPY_WITH_BORROWER = `
  SELECT bc.copy_id, bc.book_id, b.title, b.author, b.isbn, bc.book_code, bc.shelf_location,
         bc.status, bc.added_on,
         i.issue_id, i.issue_date, i.due_date,
         CASE WHEN i.issue_id IS NULL THEN NULL
              WHEN i.due_date < CURDATE() THEN DATEDIFF(CURDATE(), i.due_date) ELSE 0 END AS days_late,
         m.member_id, m.name AS borrower, m.prn, m.phone, m.email
  FROM book_copies bc
  JOIN books b        ON b.book_id   = bc.book_id
  LEFT JOIN issues i  ON i.copy_id   = bc.copy_id AND i.return_date IS NULL
  LEFT JOIN members m ON m.member_id = i.member_id`;

// GET /api/copies?book_id=3  - all copies, or only the copies of one book
router.get('/', async (req, res) => {
  const bookId = req.query.book_id ? toId(req.query.book_id, 'book_id') : 0;
  const [rows] = await pool.execute(`${COPY_WITH_BORROWER} WHERE ? = 0 OR bc.book_id = ? ORDER BY bc.book_code`, [
    bookId,
    bookId,
  ]);
  res.json(rows);
});

// GET /api/copies/code/1001  - one copy by its 4-digit Book ID, with who has it
// (used when someone searches a Book ID on the Books page). UNIQUE book_code -> 1 row.
router.get('/code/:code', async (req, res) => {
  const code = bookCode(req.params.code, 'Book ID');
  const [rows] = await pool.execute(`${COPY_WITH_BORROWER} WHERE bc.book_code = ?`, [code]);
  if (rows.length === 0) throw httpError(404, `No book with ID ${code}`);
  res.json(rows[0]);
});

// GET /api/copies/next-code  - the next free 4-digit Book ID for a new copy.
// (Declared before "/:id" so "next-code" is not read as an id.)
router.get('/next-code', async (req, res) => {
  // Like the next line of an accession register: highest Book ID + 1.
  const [[row]] = await pool.execute('SELECT MAX(CAST(book_code AS UNSIGNED)) AS max_code FROM book_copies');
  let next = (row.max_code || 1000) + 1;
  if (next > 9999) {
    // 9999 is taken: use the smallest unused number instead
    const [[gap]] = await pool.execute(
      `SELECT MIN(t.n + 1) AS free_code
       FROM (SELECT CAST(book_code AS UNSIGNED) AS n FROM book_copies UNION ALL SELECT 0) t
       WHERE t.n + 1 <= 9999
         AND LPAD(t.n + 1, 4, '0') NOT IN (SELECT book_code FROM book_copies)`
    );
    if (!gap.free_code) throw httpError(409, 'All 4-digit Book IDs are already used');
    next = gap.free_code;
  }
  res.json({ next_code: String(next).padStart(4, '0') });
});

// GET /api/copies/:id
router.get('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [rows] = await pool.execute(
    `SELECT bc.*, b.title, b.author
     FROM book_copies bc JOIN books b ON b.book_id = bc.book_id
     WHERE bc.copy_id = ?`,
    [id]
  );
  if (rows.length === 0) throw httpError(404, 'Copy not found');
  res.json(rows[0]);
});

// POST /api/copies  { book_id, book_code, shelf_location, status? }
router.post('/', async (req, res) => {
  const body = req.body || {};
  const bookId = toId(body.book_id, 'book_id');
  const code = bookCode(body.book_code, 'Book ID');
  const shelf = text(body, 'shelf_location', { max: 20 });
  // a new copy can only start as available or lost; "issued" happens at the scan desk
  const status = body.status === 'lost' ? 'lost' : 'available';

  // a duplicate Book ID is stopped by the UNIQUE key -> friendly 409 from the error handler
  const [result] = await pool.execute(
    'INSERT INTO book_copies (book_id, book_code, shelf_location, status) VALUES (?, ?, ?, ?)',
    [bookId, code, shelf, status]
  );
  const created = { book_id: bookId, book_code: code, shelf_location: shelf, status };
  await audit('copy', result.insertId, 'create', null, created);
  res.status(201).json({ copy_id: result.insertId, ...created });
});

// PUT /api/copies/:id  { book_id, book_code, shelf_location, status }
router.put('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const body = req.body || {};
  const [found] = await pool.execute('SELECT book_id, book_code, shelf_location, status FROM book_copies WHERE copy_id = ?', [id]);
  if (found.length === 0) throw httpError(404, 'Copy not found');
  const current = found[0].status;

  const bookId = toId(body.book_id, 'book_id');
  const code = bookCode(body.book_code, 'Book ID');
  const shelf = text(body, 'shelf_location', { max: 20 });
  const status = body.status || current;
  if (!['available', 'issued', 'lost'].includes(status)) throw httpError(400, 'status must be available, issued or lost');
  // issue / return only through the scan desk, so issues and copy status never disagree
  if (current === 'issued' && status !== 'issued') throw httpError(409, 'This copy is issued. Return it on the Issue / Return page first.');
  if (current !== 'issued' && status === 'issued') throw httpError(409, 'Copies are issued on the Issue / Return page, not here.');

  await pool.execute(
    'UPDATE book_copies SET book_id = ?, book_code = ?, shelf_location = ?, status = ? WHERE copy_id = ?',
    [bookId, code, shelf, status, id]
  );
  const after = { book_id: bookId, book_code: code, shelf_location: shelf, status };
  await audit('copy', id, 'update', found[0], after);
  res.json({ copy_id: id, ...after });
});

// DELETE /api/copies/:id  (blocked by FK RESTRICT if the copy was ever issued)
router.delete('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [old] = await pool.execute('SELECT book_id, book_code, shelf_location, status FROM book_copies WHERE copy_id = ?', [id]);
  if (old.length === 0) throw httpError(404, 'Copy not found');
  await pool.execute('DELETE FROM book_copies WHERE copy_id = ?', [id]); // FK RESTRICT may refuse
  await audit('copy', id, 'delete', old[0], null);
  res.json({ deleted: true, copy_id: id });
});

module.exports = router;
