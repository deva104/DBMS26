// POST /api/scan  -  the heart of the system. Two kinds of input:
//   { uid, device_id }        a MEMBER CARD tapped on the phone (NTAG213 via Web NFC,
//                             or the card UID typed by hand)
//   { book_code, device_id }  a 4-digit BOOK ID typed by the librarian
//                             (written inside the book's cover, like an accession number)
// Optional "mode" (what the librarian chose on the Issue / Return page):
//   'auto'   (default) the server decides: copy out -> return, copy in -> issue or info
//   'issue'  only issue: a copy that is already out is refused ("Use Return")
//   'return' only return: a copy on the shelf is refused ("This book is not issued.")
//
// What happens:
//   card of a member        -> check borrowing rules -> "member_ready" or "rejected"
//   Book ID of a copy out   -> RETURN (transaction; fine if late)
//   Book ID of a copy in    -> if the same device had a ready member card in the last
//                              60 s -> ISSUE (transaction), otherwise just show INFO
//   unknown card / Book ID  -> "unregistered"
// Every scan is first written to MongoDB (scan_events, action 'pending'), then that
// event is updated with the result. The loans themselves stay in MySQL transactions.
const router = require('express').Router();
const { pool } = require('../db');
const { mongo } = require('../mongo');
const { httpError, normalizeUid, bookCode } = require('../helpers');

const events = () => mongo().collection('scan_events');

// Business rules (also written as plain numbers inside the SQL below):
//   loan period = 14 days, fine = Rs 2 per late day, issue window = 60 seconds.
const MODES = ['auto', 'issue', 'return'];

router.post('/', async (req, res) => {
  const body = req.body || {};
  const deviceId = String(body.device_id || '').trim();
  if (!/^[A-Za-z0-9_-]{3,40}$/.test(deviceId)) {
    throw httpError(400, 'device_id is required (3-40 letters, digits, - or _)');
  }

  // exactly one of uid (card) or book_code (typed Book ID)
  const hasUid = body.uid !== undefined && body.uid !== null && String(body.uid).trim() !== '';
  const hasCode = body.book_code !== undefined && body.book_code !== null && String(body.book_code).trim() !== '';
  if (hasUid === hasCode) {
    throw httpError(400, 'Send either uid (member card) or book_code (4-digit Book ID), not both');
  }
  const scannedCode = hasUid ? normalizeUid(body.uid) : bookCode(body.book_code); // 400 if badly formed

  const mode = body.mode === undefined || body.mode === null || body.mode === '' ? 'auto' : String(body.mode);
  if (!MODES.includes(mode)) throw httpError(400, 'mode must be issue, return or auto');

  // 1. Log the scan FIRST (MongoDB scan_events), so every scan is recorded even if a
  //    later step fails. The validator accepts action 'pending' only for this moment.
  const { insertedId } = await events().insertOne({
    scanned_code: scannedCode,
    device_id: deviceId,
    scan_type: 'unknown',
    action: 'pending',
    message: null,
    member: null,
    copy: null,
    scanned_at: new Date(),
  });

  let result;
  try {
    result = hasUid ? await handleCard(scannedCode) : await handleBookCode(scannedCode, deviceId, mode);
  } catch (err) {
    await saveEvent(insertedId, { scan_type: 'unknown', action: 'rejected', message: 'Server error while processing this scan' });
    throw err;
  }

  // 2. Store the outcome on the same event document.
  await saveEvent(insertedId, result);
  res.json({ event_id: String(insertedId), scanned_code: scannedCode, ...result });
});

// Update the event with the result. member / copy are small EMBEDDED snapshots
// (name and title as they were at scan time), so lists of scans need no join.
async function saveEvent(eventId, result) {
  const set = {
    scan_type: result.scan_type,
    action: result.action,
    message: String(result.message).slice(0, 255),
    member: result.member ? { member_id: result.member.member_id, name: result.member.name } : null,
    copy: result.book
      ? { copy_id: result.book.copy_id, book_id: result.book.book_id, book_code: result.book.book_code, title: result.book.title }
      : null,
  };
  if (result.fine) set.fine_amount = Number(result.fine.amount);
  await events().updateOne({ _id: eventId }, { $set: set });
}

// ---------- member card tapped ----------
async function handleCard(uid) {
  // UNIQUE index on rfid_uid -> one-row lookup
  const [members] = await pool.execute('SELECT member_id FROM members WHERE rfid_uid = ?', [uid]);
  if (members.length === 0) {
    return { scan_type: 'unknown', action: 'unregistered', message: `Unknown card ${uid} - not registered to any member` };
  }
  return memberScan(members[0].member_id);
}

// ---------- Book ID typed ----------
async function handleBookCode(code, deviceId, mode) {
  // UNIQUE index on book_code -> one-row lookup
  const [copies] = await pool.execute(
    `SELECT c.copy_id, c.book_code, c.status, c.shelf_location, b.book_id, b.title, b.author
     FROM book_copies c JOIN books b ON b.book_id = c.book_id
     WHERE c.book_code = ?`,
    [code]
  );
  if (copies.length === 0) {
    return { scan_type: 'unknown', action: 'unregistered', message: `No book with ID ${code}` };
  }
  const copy = copies[0];

  // Copy is out -> return it (in "issue" mode refuse: the librarian pressed the wrong button)
  if (copy.status === 'issued') {
    if (mode === 'issue') return alreadyIssued(copy);
    return returnCopy(copy);
  }

  if (copy.status === 'lost') {
    if (mode === 'auto') return bookInfo(copy, 'This copy is marked LOST. ');
    return refuse(copy, 'This copy is marked lost. If it was found, set it to available on the Books page.');
  }

  // Copy is on the shelf.
  if (mode === 'return') {
    return refuse(copy, `This book is not issued. "${copy.title}" (Book ID ${copy.book_code}) is already on the shelf.`);
  }
  // Was a member card tapped on THIS device in the last 60 seconds?
  const memberId = await findReadyMember(deviceId);
  if (memberId) return issueCopy(memberId, copy);
  if (mode === 'issue') return refuse(copy, 'No member card on this device in the last 60 s. Scan the member card first.');
  return bookInfo(copy, '');
}

// A Book ID that cannot be used in the chosen mode -> "rejected", nothing changes.
function refuse(copy, message) {
  return { scan_type: 'book', action: 'rejected', message, book: bookJson(copy) };
}

// Issue mode, but the copy is already out: say who has it.
async function alreadyIssued(copy) {
  const [loans] = await pool.execute(
    `SELECT m.name FROM issues i JOIN members m ON m.member_id = i.member_id
     WHERE i.copy_id = ? AND i.return_date IS NULL`,
    [copy.copy_id]
  );
  const who = loans.length ? ` to ${loans[0].name}` : '';
  return refuse(copy, `This book is already issued${who}. Use Return.`);
}

// ---------- member rules ----------

// Member row + how many books they hold + unpaid fine total.
// conn can be the pool or a transaction connection.
async function getMemberStatus(conn, memberId) {
  const [rows] = await conn.execute(
    `SELECT m.member_id, m.prn, m.name, m.department, m.member_type, m.status, m.max_books,
            (SELECT COUNT(*) FROM issues i
              WHERE i.member_id = m.member_id AND i.return_date IS NULL) AS books_out,
            (SELECT COALESCE(SUM(f.amount), 0) FROM fines f
              JOIN issues i ON i.issue_id = f.issue_id
              WHERE i.member_id = m.member_id AND f.status = 'unpaid') AS unpaid_fines
     FROM members m
     WHERE m.member_id = ?`,
    [memberId]
  );
  return rows[0];
}

// The borrowing rule: status active AND books_out < max_books AND no unpaid fines.
// Returns null when the member may borrow, otherwise the reason.
function whyCannotBorrow(m) {
  if (m.status !== 'active') return 'member is blocked';
  if (Number(m.unpaid_fines) > 0) return `unpaid fine of Rs ${Number(m.unpaid_fines)}`;
  if (m.books_out >= m.max_books) return `limit reached (${m.books_out} of ${m.max_books} books)`;
  return null;
}

function memberJson(m) {
  return {
    member_id: m.member_id,
    prn: m.prn,
    name: m.name,
    department: m.department,
    member_type: m.member_type,
    status: m.status,
    books_out: m.books_out,
    max_books: m.max_books,
    unpaid_fines: m.unpaid_fines,
  };
}

function bookJson(copy) {
  return {
    copy_id: copy.copy_id,
    book_id: copy.book_id,
    book_code: copy.book_code,
    title: copy.title,
    author: copy.author,
    shelf_location: copy.shelf_location,
  };
}

// Member card tapped -> may this member borrow?
async function memberScan(memberId) {
  const m = await getMemberStatus(pool, memberId);
  const reason = whyCannotBorrow(m);
  if (reason) {
    return {
      scan_type: 'member',
      action: 'rejected',
      message: `${m.name} - cannot borrow: ${reason}`,
      reason,
      member: memberJson(m),
    };
  }
  return {
    scan_type: 'member',
    action: 'member_ready',
    message: `${m.name} - ready to issue (${m.books_out} of ${m.max_books} books out). Enter a Book ID within 60 s.`,
    member: memberJson(m),
  };
}

// The 60-second window is a MongoDB query on scan_events (not server memory),
// so it still works after a server restart. Uses index {device_id: 1, scanned_at: -1}.
// We look at the LATEST member card tap on this device in the last 60 s: if that
// member was rejected, an older "ready" member must not get the book.
async function findReadyMember(deviceId) {
  const latest = await events().findOne(
    { device_id: deviceId, scan_type: 'member', scanned_at: { $gte: new Date(Date.now() - 60 * 1000) } },
    { sort: { scanned_at: -1, _id: -1 } }
  );
  if (latest && latest.action === 'member_ready' && latest.member) return latest.member.member_id;
  return null;
}

// ---------- ISSUE (transaction) ----------
async function issueCopy(memberId, copy) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    // Lock the copy row: if two phones enter the same Book ID at once, the second waits here.
    const [[c]] = await conn.execute('SELECT status FROM book_copies WHERE copy_id = ? FOR UPDATE', [copy.copy_id]);
    // Lock the member row so two parallel issues cannot both pass the limit check.
    await conn.execute('SELECT member_id FROM members WHERE member_id = ? FOR UPDATE', [memberId]);

    // Check the rules again inside the transaction (they may have changed since the card tap).
    const m = await getMemberStatus(conn, memberId);
    const reason = c.status !== 'available' ? 'copy is no longer available' : whyCannotBorrow(m);
    if (reason) {
      await conn.rollback();
      return {
        scan_type: 'book',
        action: 'rejected',
        message: `Cannot issue "${copy.title}" (Book ID ${copy.book_code}) to ${m.name}: ${reason}`,
        member: memberJson(m),
        book: bookJson(copy),
      };
    }

    // Loan period 14 days.
    const [ins] = await conn.execute(
      `INSERT INTO issues (copy_id, member_id, issue_date, due_date)
       VALUES (?, ?, NOW(), CURDATE() + INTERVAL 14 DAY)`,
      [copy.copy_id, memberId]
    );
    await conn.execute("UPDATE book_copies SET status = 'issued' WHERE copy_id = ?", [copy.copy_id]);
    const [[issue]] = await conn.execute('SELECT issue_id, issue_date, due_date FROM issues WHERE issue_id = ?', [
      ins.insertId,
    ]);

    await conn.commit(); // both changes become visible together

    m.books_out += 1;
    return {
      scan_type: 'book',
      action: 'issue',
      message: `Issued "${copy.title}" (Book ID ${copy.book_code}) to ${m.name}. Due ${toIndianDate(issue.due_date)}`,
      member: memberJson(m),
      book: bookJson(copy),
      issue_id: issue.issue_id,
      due_date: issue.due_date,
    };
  } catch (err) {
    await conn.rollback(); // undo everything if any statement failed
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- RETURN (transaction) ----------
async function returnCopy(copy) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    await conn.execute('SELECT status FROM book_copies WHERE copy_id = ? FOR UPDATE', [copy.copy_id]);
    const [open] = await conn.execute(
      `SELECT i.issue_id, i.member_id, i.due_date, m.name
       FROM issues i JOIN members m ON m.member_id = i.member_id
       WHERE i.copy_id = ? AND i.return_date IS NULL
       FOR UPDATE`,
      [copy.copy_id]
    );

    if (open.length === 0) {
      // status said "issued" but there is no open loan - repair the status
      await conn.execute("UPDATE book_copies SET status = 'available' WHERE copy_id = ?", [copy.copy_id]);
      await conn.commit();
      return { scan_type: 'book', action: 'info', message: `"${copy.title}" had no open loan, marked available`, book: bookJson(copy) };
    }
    const loan = open[0];

    await conn.execute('UPDATE issues SET return_date = NOW() WHERE issue_id = ?', [loan.issue_id]);
    await conn.execute("UPDATE book_copies SET status = 'available' WHERE copy_id = ?", [copy.copy_id]);

    // Fine: Rs 2 for every day after the due date. The SELECT returns a row
    // only when the book is late, so on-time returns insert nothing.
    const [fineIns] = await conn.execute(
      `INSERT INTO fines (issue_id, amount)
       SELECT issue_id, DATEDIFF(DATE(return_date), due_date) * 2
       FROM issues
       WHERE issue_id = ? AND DATE(return_date) > due_date`,
      [loan.issue_id]
    );

    let fine = null;
    if (fineIns.affectedRows === 1) {
      const [[f]] = await conn.execute(
        `SELECT f.fine_id, f.amount, f.status, DATEDIFF(DATE(i.return_date), i.due_date) AS days_late
         FROM fines f JOIN issues i ON i.issue_id = f.issue_id
         WHERE f.issue_id = ?`,
        [loan.issue_id]
      );
      fine = f;
    }

    await conn.commit();

    const lateText = fine ? `Late by ${fine.days_late} days, fine Rs ${fine.amount}` : 'On time.';
    return {
      scan_type: 'book',
      action: 'return',
      message: `Returned "${copy.title}" (Book ID ${copy.book_code}) from ${loan.name}. ${lateText}`,
      member: { member_id: loan.member_id, name: loan.name },
      book: bookJson(copy),
      issue_id: loan.issue_id,
      due_date: loan.due_date,
      fine,
    };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

// ---------- INFO ----------
async function bookInfo(copy, prefix) {
  const [[n]] = await pool.execute(
    `SELECT COUNT(*) AS total, COALESCE(SUM(status = 'available'), 0) AS available
     FROM book_copies WHERE book_id = ?`,
    [copy.book_id]
  );
  return {
    scan_type: 'book',
    action: 'info',
    message:
      `${prefix}Book ID ${copy.book_code}: "${copy.title}" by ${copy.author} - shelf ${copy.shelf_location || '?'}` +
      ` - ${Number(n.available)} of ${n.total} copies available`,
    book: { ...bookJson(copy), status: copy.status, available: Number(n.available), total: n.total },
  };
}

// '2026-11-30' -> '30-11-2026'
function toIndianDate(yyyyMmDd) {
  const [y, m, d] = String(yyyyMmDd).slice(0, 10).split('-');
  return `${d}-${m}-${y}`;
}

module.exports = router;
