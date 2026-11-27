# Library Management System with RFID

DBMS mini project for a college library.

- **Members carry an NTAG213 RFID card.** The librarian's Android phone reads the card's UID
  with Chrome **Web NFC**.
- **Books have no sticker.** Every physical copy has a **4-digit Book ID** written inside
  the cover, like a library accession number (`1001`, `1002`, ...). The librarian types it.
- A **Node.js + Express** backend uses **two databases**:
  - **MySQL 8 on Aiven** keeps the relational, transactional core: members, books, copies,
    loans and fines, with foreign keys, CHECK constraints and issue / return **transactions**.
  - **MongoDB 8 on Atlas** keeps documents and events: every desk scan (`scan_events`), book
    descriptions / keywords / **reviews** (`book_details`) and the change history (`audit_log`).
- The site is live at https://lms-rfid.onrender.com.

Features:
- MySQL: 6 related tables, PK / FK / UNIQUE / CHECK constraints, a generated column, transactions
- MongoDB: 3 collections with **$jsonSchema validators**, 5 indexes, 7 **aggregation pipelines**
  (incl. `$unwind`, `$group`, `$lookup`), embedded reviews, a text index for book search
- full CRUD for members, books, copies, categories
- **Issue / Return** page (phone first): pick *Issue a book* (step 1 card tap, step 2 Book ID
  within 60 s, with a live countdown) or *Return a book* (Book ID only). Issue and return run as
  **transactions** (fine added on a late return). "Recent scans on this device" is read from the
  database (with member name / book title), so it survives a reload
- one-box **search**: members by name / PRN / email / phone / dept / card UID; books by
  title / author / ISBN / publisher / category / Book ID (shows who holds that copy)
- **contact borrowers**: Call, WhatsApp and Email links with a pre-filled reminder or overdue
  message on every overdue / issued book
- 2 MySQL indexes with EXPLAIN before / after, 6 SQL reports; MongoDB explain("executionStats")
  before / after its indexes, 7 MongoDB reports
- **History** of every member and book (create / update / delete / reminders) from the audit log,
  and **reviews** with an average rating on each book
- plain HTML pages: Issue / Return, Dashboard (live, polls every 2 s), Members, Books, Reports;
  one style.css, no framework, labelled forms, plain-English status badges, works on a phone

Screenshots of every page (desktop and phone) are in [docs/screenshots/](docs/screenshots/).

![Architecture](docs/architecture.png)

Two databases, one rule: **rows that must stay consistent with each other go to MySQL;
documents and events that are written once and read whole go to MongoDB.**
(Full reasoning in the viva cheat-sheet, section 6.)

---

## Folder structure

```
db/schema.sql        6 MySQL tables (drops and re-creates them)
db/seed.sql          sample data (dates relative to today), 2 real card UIDs
db/indexes.sql       3 indexes, each with its reason
db/queries.sql       the 6 SQL report queries (also used by the website)
db/mongo_schema.js   MongoDB: $jsonSchema validator + indexes of the 3 collections
db/mongo_queries.js  MongoDB: the 7 aggregation pipelines (also used by the website)
db/outputs/          explain_before/after.txt, query_results.txt (MySQL)
                     mongo_explain_before/after.txt, mongo_results.txt (MongoDB)
docs/                er-diagram.png (MySQL), mongo-collections.png, architecture.png + Mermaid sources (.mmd)
docs/screenshots/    every page at desktop width, Issue / Return and Dashboard also on a phone
scripts/             test-connection, run-sql, run-indexes, run-queries, mongo-setup, mongo-seed,
                     mongo-explain, run-mongo-queries, test-scan, test-crud, test-mongo
src/server.js        Express app (API + static website)
src/db.js            mysql2 connection pool (SSL, IST time zone)
src/mongo.js         one shared MongoClient (connected at start-up) + audit() helper
src/helpers.js       validation, card UID / Book ID format, central error handler
src/reports.js       reads db/queries.sql, runs db/mongo_queries.js
src/routes/*.js      categories, books, copies, members, scan, scans, circulation, reports, activity, audit
public/              scan.html, dashboard.html, members.html, books.html, reports.html, style.css, js/
```

## How the Issue / Return page works

Two big buttons at the top choose the mode (remembered on the phone): **Issue a book** or
**Return a book**. The page sends the mode to the server, so a wrong button cannot do the wrong thing.

| what the librarian does | what the server does (`POST /api/scan`) |
|---|---|
| **Issue, step 1** - tap the member's card on the phone (or type the card UID) | card belongs to a member -> **member_ready** (page shows name, PRN, books out "1 of 3", fines, "OK - can borrow") or **rejected** with the reason (blocked / unpaid fine / limit reached); unknown card -> "Unknown card ..." |
| **Issue, step 2** - type the 4-digit Book ID within 60 s (countdown on screen) | `mode: 'issue'`: copy on the shelf + OK card on the same phone in the last 60 s -> **ISSUE** ("Issued: ... Due dd-mm-yyyy"). Copy already out -> refused "This book is already issued to Riya Naik. Use Return." No card in 60 s -> refused |
| **Return** - type the Book ID (no card needed) | `mode: 'return'`: copy out -> **RETURN**, fine Rs 2 per late day. Copy on the shelf -> refused "This book is not issued." |
| **Check a book** (bottom of the page) | read only `GET /api/copies/code/:code`: title, shelf, status, who has it. Nothing is logged or changed |
| any Book ID that does not exist | "No book with ID 1234" |

Without a `mode` (`'auto'`, used by the tests and older pages) the server decides by itself:
copy out -> return, copy in + recent card -> issue, otherwise -> **INFO** (title, shelf, copies available).

## Run locally

Needs Node.js 20+ and an Aiven MySQL service (free plan).

1. `npm install`
2. Copy `.env.example` to `.env` and fill in `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`
   from Aiven (Service -> Overview -> Connection information). Keep `DB_NAME=library_db`.
   Add `MONGODB_URI` (Atlas -> Connect -> Drivers -> the `mongodb+srv://...` string with your
   password) and `MONGODB_DB=library_mongo`. If you get `querySrv ECONNREFUSED`, your local DNS
   refuses SRV lookups: add `DNS_SERVERS=8.8.8.8,1.1.1.1`. In Atlas -> Network Access allow your IP.
   Put real values only in `.env`, never in `.env.example` (that file is committed).
3. Download the Aiven **CA certificate** and save it as `ca.pem` in the project folder.
4. Run:

| command | what it does |
|---|---|
| `npm run db:test` | connects over SSL, creates `library_db` if missing, prints version / time zone / cipher |
| `npm run db:setup` | runs `schema.sql` + `seed.sql` (**resets all data**) |
| `npm run db:indexes` | EXPLAIN before -> creates indexes -> EXPLAIN after (run right after db:setup) |
| `npm run db:queries` | runs the 6 SQL queries, saves `db/outputs/query_results.txt` |
| `npm run mongo:setup` | creates the 3 MongoDB collections with their validators and indexes (safe to re-run) |
| `npm run mongo:seed` | fills the collections (uses the MySQL ids, so run it after `db:setup`) |
| `npm run mongo:explain` | drops the Mongo indexes -> explain -> creates them -> explain, saves `mongo_explain_*.txt` |
| `npm run mongo:queries` | runs the 7 pipelines, saves `db/outputs/mongo_results.txt` |
| `npm run setup:all` | **full reset of both databases**: db:setup + db:indexes + mongo:setup + mongo:seed |
| `npm start` | starts the website on http://localhost:3000 |
| `npm run test:scan` | end-to-end Issue / Return test against the real DB, incl. issue / return modes (50 checks) |
| `npm run test:crud` | smoke test of every API route, PRN rule, search, contact data, book details, reviews, history (128 checks) |
| `npm run test:mongo` | MongoDB: validators reject bad documents, 60 s window from scan_events, reviews, audit entries, cross-database consistency, indexes used (34 checks) |
| `TEST_URL=https://lms-rfid.onrender.com npm run test:scan` | run a test suite against the deployed app instead (same DB) |

The test scripts create their own `TEST` rows (test Book IDs 9990-9999, devices `test-...`) in
both databases and delete them at the end.

> Aiven runs MySQL with `sql_mode = ANSI`: text values must use **'single quotes'**
> (double quotes mean a column name). All SQL in this project follows that.

## Deploy on Render (free)

1. Push this repo to GitHub (`.env` and `ca.pem` are git-ignored, never commit them).
2. Render dashboard -> **New -> Web Service** -> connect the GitHub repo.
3. Language **Node**, Build command `npm install`, Start command `npm start`, Instance type **Free**.
4. Environment variables: `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME=library_db`,
   and `DB_CA` = the whole text of `ca.pem` (from `-----BEGIN CERTIFICATE-----` to
   `-----END CERTIFICATE-----`). The app uses `DB_CA` when it is set, otherwise `./ca.pem`.
   Plus `MONGODB_URI` (the Atlas `mongodb+srv://` string) and `MONGODB_DB=library_mongo`.
   In **Atlas -> Network Access** add `0.0.0.0/0` (Render's free plan has no fixed IP).
5. Every push to `main` redeploys automatically. Check `https://<your-app>.onrender.com/api/health`:
   it shows `mysql` and `mongodb` separately (`"ok": true` for both).

A free Render service sleeps after ~15 minutes without visitors; the first request
after that takes about a minute. Open `/api/health` a minute before a demo.

## Member cards (the RFID part)

Two real NTAG213 cards are in the seed:

| member | card UID |
|---|---|
| 17 Riya Naik (IT student) | `04:04:4A:E2:1C:15:91` |
| 18 Sahil Bhide (ENTC student) | `04:F8:2F:E2:1C:15:90` |

The other 16 members have fake UIDs `04:AA:00:01`-`04:AA:00:16`, which you can type in step 1.

**Giving a new card to a member**

1. On the phone, open the scan page, tap *Start NFC scan*, hold the new card to the phone.
   It shows `Unknown card 04:..:..`; the UID is also saved in MongoDB `scan_events`:
   ```js
   db.scan_events.find({ action: 'unregistered', scan_type: 'unknown' }).sort({ scanned_at: -1 }).limit(5)
   ```
2. Store it on the member: **Members -> Edit -> Card UID** (any case / with or without colons),
   or in SQL (upper-case hex with colons; a CHECK constraint rejects other formats):
   ```sql
   UPDATE members SET rfid_uid = '04:5A:3B:C2:91:6E:80' WHERE member_id = 5;
   ```
3. To use it permanently after `npm run db:setup`, also put it in `db/seed.sql`.

**New book copy**: Books -> *Copies* -> the Add copy form already holds the next free Book ID
(`GET /api/copies/next-code`). Write that number inside the cover.

## API

| method + path | purpose |
|---|---|
| `GET/POST /api/members`, `GET/PUT/DELETE /api/members/:id` | members CRUD; `?q=` matches name, PRN, email, phone, dept, card UID |
| `GET/POST /api/books`, `GET/PUT/DELETE /api/books/:id` | books CRUD (MySQL row + MongoDB book_details together); `?q=` matches title, author, ISBN, publisher, category, Book ID, and description / keywords (Mongo text index) |
| `POST /api/books/:id/reviews` `{member_id, rating 1-5, comment}` | add a review (pushed into book_details.reviews) |
| `GET/POST /api/copies`, `GET/PUT/DELETE /api/copies/:id` | copies CRUD by `book_code` (`?book_id=`); issued copies include the borrower |
| `GET /api/copies/code/:code` | one copy by 4-digit Book ID, with borrower name, PRN, phone, email, due date |
| `GET /api/copies/next-code` | next free 4-digit Book ID |
| `GET /api/scans/recent?device_id=..&limit=5` | last scans of one phone from scan_events (member name / book title are embedded) |
| `GET/POST /api/categories`, `GET/PUT/DELETE /api/categories/:id` | categories CRUD |
| `POST /api/scan` `{uid, device_id}` or `{book_code, device_id, mode?}` | card tap or Book ID; `mode` = `issue` / `return` / `auto` (default) -> `{action, message, reason?, member?, book?, due_date?, fine?}` |
| `GET /api/issues?status=open\|overdue\|all` | loans, with member PRN, phone and email (for contact links) |
| `GET /api/fines?status=unpaid\|paid\|all`, `POST /api/fines/:id/pay` | fines |
| `GET /api/reports`, `GET /api/reports/:name` | 13 reports, each labelled `db: MySQL` (6) or `db: MongoDB` (7), with the query text |
| `GET /api/activity?since=<time>` | scans newer than the last one shown (MongoDB) + dashboard counts (MySQL) |
| `GET /api/audit?entity=member&entity_id=9` | history of one member / book / copy / category / fine (audit_log, newest first) |
| `POST /api/reminders` `{member_id, channel, book_code, title, days_late}` | the Call / WhatsApp / Email buttons log a `reminder_sent` entry |
| `GET /api/health` | server check, with MySQL and MongoDB status separately |

Errors always come back as `{ "error": "..." }`, e.g. *409 "Book ID 1002 is already used by
another copy"* or *409 "This member has loan history, so they cannot be deleted. Block them instead."*

---

# Viva cheat-sheet

Suggested split: **Student 1** MySQL schema + ER + constraints + transactions, **Student 2** indexes +
SQL queries + MongoDB pipelines, **Student 3** MongoDB design (why two databases, collections,
validators, embedding) + scan flow + API.

## 0. Why RFID cards for members but typed Book IDs for books?

- **Identity must be safe and fast; that is the card.** The card says *who* is borrowing, so
  it is the security-relevant part. A tap cannot be mistyped, and you cannot borrow on someone
  else's account without their card.
- **Cost and effort: one card per member versus one sticker per copy.** A library has far more
  copies than members, and every new copy would need a tag. A 4-digit number written inside
  the cover is free. It is the same idea as a library **accession number**.
- **Typing errors are handled by the database**: `CHECK (book_code REGEXP '^[0-9]{4}$')`,
  `UNIQUE (book_code)`, and a clear "No book with ID 1234" message for a wrong number.
- Both are looked up through a **UNIQUE index** (`rfid_uid`, `book_code`), so either lookup
  reads exactly one row.

## 1. MySQL schema (6 tables)

![ER diagram](docs/er-diagram.png)

| table | one row = | key points |
|---|---|---|
| categories | a subject | `name` UNIQUE |
| books | a **title** | `isbn` UNIQUE, FK category |
| book_copies | a **physical copy** | `book_code` CHAR(4) UNIQUE + CHECK 4 digits, `status` ENUM, FK book |
| members | a student / faculty | `prn`, `email`, `rfid_uid` (card) UNIQUE; student PRN CHECK; `max_books` 3 / 5 |
| issues | one **loan** | FK copy + FK member; `return_date NULL` = still out |
| fines | a fine for one late loan | `issue_id` UNIQUE -> at most one fine per loan |


- **Relationships**: category 1-N books, book 1-N copies, copy 1-N issues, member 1-N issues,
  issue 1-0..1 fine. `issues` is the link (associative) table between members and copies.
- **Why books and book_copies are separate**: title, author and ISBN are stored once (no
  repetition for 3 copies). Each copy has its own Book ID, shelf and status. This is normalisation.
- **3NF**: every column depends only on its table's key. Example: `fines` has no
  `member_id` because the member comes from `issues`. Storing it twice could disagree.
- **ON DELETE RESTRICT**: a member, copy, book or category that has history cannot be
  deleted (history must not vanish). The API turns that MySQL error into a friendly message.
- **CHECK constraints**: Book ID is 4 digits, card UID is upper-case hex with colons, phone is
  10 digits starting 6-9, department is one of 5, email contains @, pub_year range,
  `max_books` 1-10, `due_date > issue date`, `return_date >= issue_date`, `amount > 0`, a paid
  fine must have `paid_on`.
- **Student PRN CHECK** (a rule that depends on another column):
  ```sql
  CONSTRAINT chk_members_prn CHECK (member_type <> 'student'
      OR REGEXP_LIKE(prn, '^20[0-9]{2}01070(00[1-9]|0[1-9][0-9]|1[0-9][0-9])$'))
  ```
  Read it as "if student then PRN must match". `20[0-9]{2}` = admission year, `01070` = fixed
  part, the last group = roll number 001-199 (000 and 200+ are rejected). Faculty rows skip
  the rule and keep employee ids like `FAC-EN-117`. The backend checks the same pattern first,
  so the user gets "PRN must look like 202401070086, last 3 digits 001-199".
- **Why can a category with books not be deleted?** `books.category_id` is a FOREIGN KEY with
  `ON DELETE RESTRICT`. Deleting the category would leave books pointing to nothing (or, with
  CASCADE, silently delete the books and their loan history). The Books page only shows
  *Delete* for categories with 0 books (the list query counts them with `LEFT JOIN ... COUNT`),
  and the database still refuses it if someone tries through the API.
- **ISBN vs Book ID**: ISBN identifies a **title/edition**, so it is the same for all 3 copies
  of a book and lives in `books`. The Book ID identifies **one physical copy**, so it lives in
  `book_copies`. Issuing, returning and fines are about a physical copy, so `issues` points
  to `copy_id`, never to the ISBN.
- **Generated column** `issues.open_copy_id = IF(return_date IS NULL, copy_id, NULL)` with
  UNIQUE: a copy can never have two open loans. UNIQUE allows many NULLs, so old
  returned loans don't clash.
- **Data types**: `CHAR(4)` for the fixed-length Book ID, `DECIMAL(8,2)` for money (exact),
  `DATETIME` for when something happened, `DATE` for the due date, `ENUM` for fixed statuses.

## 2. MySQL indexes (db/indexes.sql, proof in db/outputs/)

| index | query it speeds up | EXPLAIN before -> after |
|---|---|---|
| `issues(member_id, return_date)` | books a member holds now (runs on **every** issue) | ref on FK index, 4 rows -> ref on both columns, 2 rows, **"Using index" (covering)** |
| `issues(return_date, due_date)` | overdue report, due-soon list | **ALL** (full scan, 20 rows) -> **range**, 4 rows |
| (already there) UNIQUE `rfid_uid`, UNIQUE `book_code` | card tap lookup / Book ID lookup | **const**, 1 row: UNIQUE already creates an index |

Why `(return_date, due_date)` and not just `due_date`: every **old returned** loan also
has a due date in the past. So `due_date < today` matches almost the whole table, and
MySQL ignored a plain due_date index (we tried; EXPLAIN still showed ALL). Putting
`return_date` first narrows to books still out, then due_date is a range inside that.

Composite index rule: equality column first, then range / sort column (leftmost prefix).

## 3. The 6 SQL queries (db/queries.sql)

| # | report | SQL ideas to mention |
|---|---|---|
| Q1 | overdue books + member + Book ID + fine so far | 4-table INNER JOIN, `DATEDIFF`, `IS NULL`, computed column |
| Q2 | top 10 most borrowed titles | JOIN, `GROUP BY`, `COUNT`, `ORDER BY ... DESC`, `LIMIT` |
| Q3 | category-wise issue count | **LEFT JOIN** keeps categories with 0 issues, `COUNT(DISTINCT)` |
| Q4 | a member's current books (with Book IDs) | parameter `@member_id` (`?` in the API), `CASE WHEN` |
| Q5 | fines collected per month | `WHERE status='paid'`, `DATE_FORMAT`, `GROUP BY` month, `SUM` |
| Q6 | titles with zero available copies | LEFT JOIN + `GROUP BY` + **HAVING**, `COALESCE` for books with no copies |

WHERE filters rows **before** grouping; HAVING filters groups **after** (Q6). Daily footfall
moved to MongoDB together with the scan log (pipeline M1, section 6).

### Search queries (Members and Books pages)

One search box sends one value `q`; the API compares it with many columns using OR:

```sql
-- members (src/routes/members.js)
WHERE m.name LIKE ? OR m.prn LIKE ? OR m.email LIKE ? OR m.phone LIKE ?
   OR m.department LIKE ? OR REPLACE(m.rfid_uid, ':', '') LIKE ?     -- UID with or without ':'

-- books (src/routes/books.js)
WHERE b.title LIKE ? OR b.author LIKE ? OR REPLACE(b.isbn, '-', '') LIKE ?   -- ISBN with or without '-'
   OR b.publisher LIKE ? OR c.name LIKE ?
   OR EXISTS (SELECT 1 FROM book_copies x                                   -- exact 4-digit Book ID
              WHERE x.book_id = b.book_id AND x.book_code = ?)
   OR b.book_id IN (?, ?, ...)   -- ids found first in MongoDB: {$text: {$search: '"word" "word"'}}
```

- Every `?` is a prepared-statement parameter (`'%' + q + '%'`), so search text cannot inject SQL.
- `LIKE '%text%'` starts with a wildcard, so a normal B-tree index cannot be used and MySQL
  scans the table. For a college library (hundreds of titles, a few thousand members) that
  takes milliseconds; a huge catalogue would use a `FULLTEXT` index instead.
- `EXISTS` is a correlated subquery: for each book it asks "is there a copy with this Book ID?".
  It stops at the first match and uses the UNIQUE index on `book_code`.
- A 4-digit search also calls `GET /api/copies/code/:code`, which LEFT JOINs the open loan and
  the member, so the page shows who holds that copy, their PRN, due date and contact links.

## 4. Data flow of one scan (src/routes/scan.js)

```
phone: card tap (Web NFC event.serialNumber)  or  typed 4-digit Book ID
  -> POST /api/scan {uid, device_id}  or  {book_code, device_id, mode}
  -> validate: uid = hex bytes, book_code = exactly 4 digits,
               mode = issue / return / auto (else 400, nothing logged)
  -> 1. MongoDB scan_events.insertOne({..., action: 'pending'})   -- always logged first
  -> 2. card UID?  member found -> rules OK? member_ready / rejected
                   not found    -> "Unknown card ..."
       Book ID?    copy 'issued'   -> mode issue: refused "already issued to <name>. Use Return."
                                      otherwise: RETURN transaction
                   copy on shelf   -> mode return: refused "This book is not issued."
                                      otherwise: member_ready card on SAME device in last 60 s
                                      (read from scan_events)? yes -> ISSUE
                                      no -> mode issue: refused "Scan the member card first"
                                            mode auto:  INFO
                   copy 'lost'     -> refused (issue / return) or INFO (auto)
                   no such copy    -> "No book with ID ...."
  -> 3. scan_events.updateOne({_id}, {$set: {scan_type, action, message, member, copy}})
  -> JSON {action, message, member?, book?, due_date?, fine?}
```

**Borrow rule**: `status = 'active'` AND open loans < `max_books` AND no unpaid fines.

**60-second window** is a MongoDB query, not a variable in server memory, so it survives a
server restart. It uses the latest *card* on that device; if that member was rejected, an
earlier "ready" member does not get the book:
```js
db.scan_events.findOne(
  { device_id: 'dev-1a2b', scan_type: 'member', scanned_at: { $gte: <now - 60 s> } },
  { sort: { scanned_at: -1 } })          // index {device_id: 1, scanned_at: -1}
// -> action 'member_ready'?  then member.member_id gets the book (MySQL transaction)
```

**ISSUE transaction**
```sql
START TRANSACTION;
SELECT status FROM book_copies WHERE copy_id = ? FOR UPDATE;   -- lock the copy
SELECT member_id FROM members WHERE member_id = ? FOR UPDATE;  -- lock the member
-- re-check the borrow rule inside the transaction
INSERT INTO issues (copy_id, member_id, issue_date, due_date)
VALUES (?, ?, NOW(), CURDATE() + INTERVAL 14 DAY);
UPDATE book_copies SET status = 'issued' WHERE copy_id = ?;
COMMIT;    -- on any error: ROLLBACK, nothing changes
```

**RETURN transaction**
```sql
START TRANSACTION;
SELECT ... FROM issues WHERE copy_id = ? AND return_date IS NULL FOR UPDATE;
UPDATE issues SET return_date = NOW() WHERE issue_id = ?;
UPDATE book_copies SET status = 'available' WHERE copy_id = ?;
INSERT INTO fines (issue_id, amount)               -- Rs 2 per late day, only if late
SELECT issue_id, DATEDIFF(DATE(return_date), due_date) * 2
FROM issues WHERE issue_id = ? AND DATE(return_date) > due_date;
COMMIT;
```

**ACID in one line each**: *Atomic*, the loan row and copy status change together or not
at all. *Consistent*, constraints (FK, CHECK, UNIQUE open_copy_id) always hold.
*Isolated*, `FOR UPDATE` row locks stop two phones issuing the same copy or passing the
limit at the same time. *Durable*, after COMMIT, InnoDB keeps it even if the server crashes.

## 5. Quick answers

- **Why prepared statements?** Values are sent separately from the SQL, so typed input
  cannot change the query (SQL injection is impossible). Every query uses `?` placeholders.
- **Why a connection pool?** Opening an SSL connection to Aiven is slow. The pool keeps 5
  open and reuses them.
- **Why RESTRICT and not CASCADE?** CASCADE would silently delete loan and fine history.
- **Why is the fine created on return, not daily?** The amount is only final when the book
  comes back. Q1 shows the fine so far for books still out.
- **Where is the time zone set?** `SET time_zone = '+05:30'` on every pool connection, so
  `NOW()` and `CURDATE()` are Indian time.
- **What if the server crashes in the middle of an issue?** The transaction never
  committed, so MySQL rolls it back. The scan event in MongoDB stays as `pending`.
- **Why one `scanned_code` column for two kinds of value?** A log row is either a card tap or a
  Book ID, never both; `scan_type` says which. Card UIDs (hex with colons) and Book IDs
  (4 digits) can never look the same.
- **How does the dashboard update live?** Every 2 s it calls `/api/activity?since=<time of the newest
  scan shown>` and only gets newer scan events (`scanned_at: {$gt: since}`, index on scanned_at).
- **Where do the contact buttons get their data?** `/api/issues` joins `members`, so each loan
  row carries the borrower's phone and email. The page builds plain links: `tel:+91...`,
  `https://wa.me/91...?text=...` and `mailto:...?subject=...&body=...` with the due date, days
  late and fine so far (days late x Rs 2) already written into the message.
- **Why is "Recent scans on this device" read from the database?** It used to be kept only in
  the page's memory, so a reload (or Android discarding the tab) emptied it even though the scans
  were saved. Now `GET /api/scans/recent` reads this phone's events from MongoDB scan_events.
  Each event already contains the member's name or the book title (embedded at scan time),
  so no join is needed; an unknown card / Book ID simply has `member: null, copy: null`.
- **Why separate Issue and Return buttons if the server can decide by itself?** The librarian
  says what they mean. In issue mode a copy that is already out is refused ("Use Return")
  instead of being returned by mistake, and in return mode a copy on the shelf is refused
  ("This book is not issued."). Both refusals change nothing in the database; they are only logged.
- **Is the 60 s countdown on the page the real rule?** No, it only shows it. The server checks
  the card tap time in scan_events, so a slow phone or a changed clock cannot extend the window.

## 6. MongoDB part (Atlas, database `library_mongo`)

![MongoDB collections](docs/mongo-collections.png)

### Why each piece of data lives where

| data | database | why |
|---|---|---|
| members, books, book_copies, issues, fines, categories | **MySQL** | They reference each other (foreign keys), must obey rules across rows (one open loan per copy, borrow limit, fine only for a late loan) and change **together** in an issue / return **transaction** with row locks. That is exactly what a relational database is for. |
| **scan_events** (every card tap / Book ID) | **MongoDB** | An **append-only event log**: written once, never joined into a transaction, grows forever. Each event stores a snapshot (member name, book title) so lists of scans need no join. Unknown cards are logged too, which a foreign key would forbid. |
| **book_details** (description, keywords, edition, pages, language, reviews) | **MongoDB** | **Flexible, nested** data: long text, a list of keywords, a list of reviews (each an object). In MySQL that would be 3 extra tables (details, keywords, reviews) joined every time a book is opened; here it is **one document read by book_id**. A new field (say, "table of contents") needs no ALTER TABLE. |
| **audit_log** (create / update / delete / reminder_sent) | **MongoDB** | `before` and `after` copies of rows from **any** table: the shape depends on the entity, so a fixed SQL table cannot hold it (it would become one JSON text column). Append-only, read newest-first per entity. |

### Embedded vs referenced

- **Embedded** (stored inside the same document): `book_details.reviews[]` (always shown with the
  book, never on their own, bounded size), and the `member` / `copy` snapshot in each scan event
  (the name *at the time of the scan* is the correct history even if the member is renamed later).
- **Referenced** by id (like a foreign key, but checked by the application):
  `book_details.book_id` -> MySQL `books.book_id` (1 : 1, enforced by a **unique index**),
  `reviews[].member_id` -> MySQL `members`, `audit_log.entity_id` -> the MySQL row that changed.
- Rule of thumb: embed what is read together and owned by the parent; reference what is shared
  or changes on its own (members are shared by many books, so reviews store only id + name).

### Cross-database consistency (there is no foreign key between two databases)

- **Create a book** (`src/routes/books.js`): INSERT into MySQL first, then `insertOne` the details.
  If MongoDB fails, the MySQL row is **deleted again** (a manual rollback / compensation), so no
  book is left without details.
- **Delete a book**: MySQL first. If FK RESTRICT refuses (the book has copies), nothing happens in
  MongoDB either. Only after MySQL really deleted it is the details document deleted.
- **Review**: the API checks the book and the member exist **in MySQL** before `$push`-ing the review.
- **Audit entries** are written **after** the MySQL change succeeded. If MongoDB were down, the
  MySQL change still stands and one history line is missing (logged on the server). A refused
  change (e.g. duplicate name -> 409) writes no audit entry.
- `npm run test:mongo` checks it: every MySQL book has details, no orphan details, every
  reviewer exists in MySQL.

### Validators ($jsonSchema, db/mongo_schema.js) - MongoDB's "CHECK constraints"

`required` fields, `bsonType` (int, string, date, array, object), `enum` (scan_type, action,
entity), `pattern` (Book ID 4 digits, device_id), `minimum` / `maximum` (rating **whole number
1-5**, pages 1-5000). `validationLevel: strict, validationAction: error`: a bad document is
**rejected** (error code 121), e.g. a review with rating 6 or 4.5, an event with action "teleport".

### MongoDB indexes (proof in db/outputs/mongo_explain_before.txt / after.txt)

| index | query | before -> after |
|---|---|---|
| scan_events `{device_id: 1, scanned_at: -1}` | 60 s issue window (every Book ID entered) + recent scans of a phone | SORT <- **COLLSCAN** 31 docs -> LIMIT <- FETCH <- **IXSCAN**, 0-5 docs, no SORT |
| scan_events `{scanned_at: 1}` | daily footfall `$match` (last 7 days), dashboard polling | COLLSCAN -> IXSCAN on scanned_at |
| book_details `{book_id: 1}` **unique** | open a book; one details doc per book | COLLSCAN 18 docs -> EXPRESS_IXSCAN 1 doc |
| book_details **text** on description + keywords | book search by word ("transactions") | regex over every doc (COLLSCAN) -> TEXT_MATCH via the text index, 1 doc |
| audit_log `{entity: 1, entity_id: 1, at: -1}` | History of one member / book, newest first | SORT <- COLLSCAN 28 docs -> IXSCAN 5 docs, no SORT |

Same composite-index rule as MySQL: **equality fields first, then the range / sort field**.

### The 7 aggregation pipelines (db/mongo_queries.js, results in db/outputs/mongo_results.txt)

| # | report | stages to mention |
|---|---|---|
| M1 | daily footfall, last 7 days (moved here from SQL) | `$match` (date range) -> `$group` by `$dateToString` (IST day), `$addToSet` = COUNT(DISTINCT), `$cond` sums -> `$project` -> `$sort` |
| M2 | scans per result | `$group` by action, `$sum`, `$max` -> `$sort` |
| M3 | top-rated books | **`$unwind` reviews** -> `$group` `$avg` rating -> `$match` >= 2 reviews (like HAVING) -> `$sort` -> `$limit` |
| M4 | most used keywords | `$unwind` keywords -> `$group` count -> `$sort` -> `$limit` |
| M5 | most active members at the desk | `$match` member not null -> `$group` by the embedded member.member_id |
| M6 | reminders sent per member | `$match` action reminder_sent on audit_log -> `$group`, `$addToSet` channels |
| M7 | book popularity: reviews vs desk scans | **`$lookup`** book_details -> scan_events (like a LEFT JOIN on copy.book_id), `$size`, `$avg` |

SQL <-> pipeline: WHERE = `$match`, GROUP BY = `$group`, HAVING = `$match` after `$group`,
ORDER BY = `$sort`, LIMIT = `$limit`, JOIN = `$lookup`, SELECT list = `$project`.
Book titles in M3 / M7 come from MySQL: the app runs one `SELECT ... WHERE book_id IN (...)`
after the pipeline (a join done by the application, because the title lives in the other database).

### Quick answers (MongoDB)

- **Why not put everything in MongoDB?** Loans and fines need multi-row rules and transactions
  with foreign keys; MySQL gives those for free and the issue / return code stays simple.
- **Why not put everything in MySQL?** Reviews and keywords would need extra tables and joins,
  the audit log has a different shape per table, and the scan log is an endless append-only
  stream. Documents fit these better and can change shape without ALTER TABLE.
- **Is a scan in MongoDB and a loan in MySQL consistent?** The loan (MySQL) is the truth; the
  scan event is the log of what was tried. The event is written first (`pending`) and updated
  with the result, so even a failed scan is visible.
- **One MongoClient?** `src/mongo.js` connects once at start-up (pool of 5); every route reuses it.
  It is closed when the server stops (SIGINT / SIGTERM), like `pool.end()` for MySQL.
