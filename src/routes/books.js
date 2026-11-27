// /api/books - CRUD for book titles (physical copies are in /api/copies)
// A book lives in TWO databases:
//   MySQL   books row          (isbn, title, author, publisher, year, category - relational)
//   MongoDB book_details doc   (description, keywords, edition, pages, language, reviews[])
// There is no foreign key between two databases, so THIS FILE keeps them consistent:
//   create : insert the MySQL row, then the details document (if that fails, the MySQL
//            row is deleted again = a manual rollback, so no book is left without details)
//   update : update the MySQL row, then $set the details (upsert creates them if missing)
//   delete : delete the MySQL row first (FK RESTRICT may refuse: then nothing changes),
//            then delete the details document
//   review : member_id is checked in MySQL before the review is $push-ed into the array
const router = require('express').Router();
const { pool } = require('../db');
const { mongo, audit, istString } = require('../mongo');
const { httpError, toId, text, int } = require('../helpers');

const details = () => mongo().collection('book_details');

// Read and check the MySQL fields of a book from the request body.
function readBook(body = {}) {
  return {
    isbn: text(body, 'isbn', { required: true, max: 20 }),
    title: text(body, 'title', { required: true, max: 200 }),
    author: text(body, 'author', { required: true, max: 150 }),
    publisher: text(body, 'publisher', { max: 100 }),
    pub_year: int(body, 'pub_year'),
    category_id: toId(body.category_id, 'category_id'),
  };
}

// Read the MongoDB fields - only the ones present in the body (so a PUT that only
// changes the title does not wipe the description).
function readDetails(body = {}) {
  const d = {};
  if (body.description !== undefined) d.description = text(body, 'description', { max: 2000 }) || '';
  if (body.keywords !== undefined) {
    const list = Array.isArray(body.keywords) ? body.keywords : String(body.keywords || '').split(',');
    d.keywords = [...new Set(list.map((k) => String(k).trim().toLowerCase()).filter(Boolean))];
    if (d.keywords.length > 20) throw httpError(400, 'At most 20 keywords');
    if (d.keywords.some((k) => k.length > 40)) throw httpError(400, 'A keyword can be at most 40 characters');
  }
  if (body.edition !== undefined) d.edition = text(body, 'edition', { max: 40 });
  if (body.pages !== undefined) {
    d.pages = int(body, 'pages');
    if (d.pages !== null && (d.pages < 1 || d.pages > 5000)) throw httpError(400, 'pages must be between 1 and 5000');
  }
  if (body.language !== undefined) d.language = text(body, 'language', { max: 30 });
  return d;
}

// Details document -> JSON for the page (average rating, dates in Indian time).
function detailsJson(doc) {
  if (!doc) return { description: '', keywords: [], edition: null, pages: null, language: null, reviews: [], avg_rating: null };
  const reviews = (doc.reviews || [])
    .map((r) => ({ ...r, date: istString(r.date) }))
    .sort((a, b) => (a.date < b.date ? 1 : -1)); // newest first
  const avg = reviews.length ? reviews.reduce((s, r) => s + r.rating, 0) / reviews.length : null;
  return {
    description: doc.description,
    keywords: doc.keywords,
    edition: doc.edition ?? null,
    pages: doc.pages ?? null,
    language: doc.language ?? null,
    reviews,
    avg_rating: avg === null ? null : Math.round(avg * 10) / 10,
  };
}

// GET /api/books?q=text  - list with category name and copy counts.
// One search value is matched against title, author, ISBN (with or without hyphens),
// publisher, category name, the exact 4-digit Book ID of any copy (EXISTS subquery),
// and - in MongoDB - the words of the description / keywords (text index).
// Note: LIKE '%text%' starts with a wildcard, so MySQL cannot use a normal B-tree
// index and scans the table. That is fine for a library of this size (hundreds of
// titles); the Book ID match uses the UNIQUE index on book_code.
router.get('/', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = '%' + q + '%';
  const isbnLike = '%' + q.replace(/[-\s]/g, '') + '%';

  // MongoDB text search -> the book_ids whose description / keywords contain ALL the words.
  // ($text on its own matches ANY word; putting each word in quotes makes every word required.)
  let textIds = [];
  const words = q.split(/\s+/).map((w) => w.replace(/"/g, '')).filter(Boolean);
  if (words.length) {
    const search = words.map((w) => `"${w}"`).join(' ');
    const found = await details().find({ $text: { $search: search } }, { projection: { _id: 0, book_id: 1 } }).toArray();
    textIds = found.map((d) => d.book_id);
  }
  const orTextMatch = textIds.length ? ` OR b.book_id IN (${textIds.map(() => '?').join(', ')})` : '';

  const [rows] = await pool.execute(
    `SELECT b.book_id, b.isbn, b.title, b.author, b.publisher, b.pub_year,
            b.category_id, c.name AS category,
            COUNT(bc.copy_id)                         AS copies,
            COALESCE(SUM(bc.status = 'available'), 0) AS available
     FROM books b
     JOIN categories c        ON c.category_id = b.category_id
     LEFT JOIN book_copies bc ON bc.book_id    = b.book_id
     WHERE b.title LIKE ? OR b.author LIKE ? OR REPLACE(b.isbn, '-', '') LIKE ?
        OR b.publisher LIKE ? OR c.name LIKE ?
        OR EXISTS (SELECT 1 FROM book_copies x
                   WHERE x.book_id = b.book_id AND x.book_code = ?)${orTextMatch}
     GROUP BY b.book_id, c.name
     ORDER BY b.title`,
    [like, like, isbnLike, like, like, q, ...textIds]
  );
  res.json(rows);
});

// GET /api/books/:id  - one book: MySQL row + copies, and the MongoDB details
router.get('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [books] = await pool.execute(
    `SELECT b.*, c.name AS category
     FROM books b JOIN categories c ON c.category_id = b.category_id
     WHERE b.book_id = ?`,
    [id]
  );
  if (books.length === 0) throw httpError(404, 'Book not found');
  const [copies] = await pool.execute(
    'SELECT copy_id, book_code, shelf_location, status, added_on FROM book_copies WHERE book_id = ? ORDER BY book_code',
    [id]
  );
  const doc = await details().findOne({ book_id: id }); // unique index book_id
  res.json({ ...books[0], copies, details: detailsJson(doc) });
});

// POST /api/books  - MySQL row first, then the details document
router.post('/', async (req, res) => {
  const b = readBook(req.body);
  const d = readDetails(req.body);
  const [result] = await pool.execute(
    `INSERT INTO books (isbn, title, author, publisher, pub_year, category_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [b.isbn, b.title, b.author, b.publisher, b.pub_year, b.category_id]
  );
  const bookId = result.insertId;
  try {
    await details().insertOne({
      book_id: bookId,
      description: d.description || '',
      keywords: d.keywords || [],
      edition: d.edition ?? null,
      pages: d.pages ?? null,
      language: d.language ?? 'English',
      reviews: [],
    });
  } catch (err) {
    // no transaction across two databases: undo the MySQL insert by hand
    await pool.execute('DELETE FROM books WHERE book_id = ?', [bookId]);
    throw err;
  }
  await audit('book', bookId, 'create', null, { ...b, ...d });
  res.status(201).json({ book_id: bookId, ...b, ...d });
});

// PUT /api/books/:id  - MySQL row, then $set the changed details
router.put('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const b = readBook(req.body);
  const d = readDetails(req.body);
  const [old] = await pool.execute('SELECT isbn, title, author, publisher, pub_year, category_id FROM books WHERE book_id = ?', [id]);
  if (old.length === 0) throw httpError(404, 'Book not found');
  await pool.execute(
    `UPDATE books SET isbn = ?, title = ?, author = ?, publisher = ?, pub_year = ?, category_id = ?
     WHERE book_id = ?`,
    [b.isbn, b.title, b.author, b.publisher, b.pub_year, b.category_id, id]
  );
  // upsert: if the details document is missing it is created (with the required fields)
  const onInsert = { reviews: [] };
  if (d.description === undefined) onInsert.description = '';
  if (d.keywords === undefined) onInsert.keywords = [];
  const update = { $setOnInsert: onInsert };
  if (Object.keys(d).length) update.$set = d;
  await details().updateOne({ book_id: id }, update, { upsert: true });
  await audit('book', id, 'update', old[0], { ...b, ...d });
  res.json({ book_id: id, ...b, ...d });
});

// DELETE /api/books/:id  (blocked by FK RESTRICT while the book has copies)
router.delete('/:id', async (req, res) => {
  const id = toId(req.params.id);
  const [old] = await pool.execute('SELECT isbn, title, author, publisher, pub_year, category_id FROM books WHERE book_id = ?', [id]);
  if (old.length === 0) throw httpError(404, 'Book not found');
  await pool.execute('DELETE FROM books WHERE book_id = ?', [id]); // may throw the friendly FK message
  await details().deleteOne({ book_id: id }); // only after MySQL really deleted the book
  await audit('book', id, 'delete', old[0], null);
  res.json({ deleted: true, book_id: id });
});

// POST /api/books/:id/reviews  { member_id, rating 1-5, comment }
router.post('/:id/reviews', async (req, res) => {
  const id = toId(req.params.id);
  const body = req.body || {};
  const memberId = toId(body.member_id, 'member_id');
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw httpError(400, 'rating must be a whole number from 1 to 5');
  const comment = text(body, 'comment', { max: 500 });

  // check both MySQL ids first - MongoDB cannot check a reference into MySQL
  const [books] = await pool.execute('SELECT title FROM books WHERE book_id = ?', [id]);
  if (books.length === 0) throw httpError(404, 'Book not found');
  const [members] = await pool.execute('SELECT name FROM members WHERE member_id = ?', [memberId]);
  if (members.length === 0) throw httpError(400, `No member with id ${memberId}`);

  const review = { member_id: memberId, name: members[0].name, rating, comment, date: new Date() };
  await details().updateOne(
    { book_id: id },
    { $push: { reviews: review }, $setOnInsert: { description: '', keywords: [] } },
    { upsert: true }
  );
  await audit('book', id, 'update', null, { review: { member_id: memberId, name: review.name, rating, comment } });
  const doc = await details().findOne({ book_id: id });
  res.status(201).json(detailsJson(doc));
});

module.exports = router;
