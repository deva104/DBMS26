// =====================================================================
// mongo_schema.js  -  the MongoDB part of the database (MongoDB Atlas)
// The MongoDB "schema.sql + indexes.sql": one $jsonSchema validator and the
// indexes for each collection. "npm run mongo:setup" applies this file.
//
// Why these 3 collections are in MongoDB and not in MySQL:
//   scan_events   an append-only event log: written once per tap, never joined in a
//                 transaction, grows forever; each event carries a small snapshot
//                 (member name, book title) so reading it needs no join.
//   book_details  flexible, nested data that differs per book: a long description,
//                 a list of keywords and a list of reviews (an array of objects)
//                 that would need 2 extra tables in MySQL.
//   audit_log     "before" and "after" copies of rows from ANY table: the shape of
//                 the document depends on the entity, so a fixed table cannot hold it.
// The members, books, copies, loans and fines stay in MySQL: they need foreign keys,
// CHECK constraints and multi-row transactions (issue / return).
//
// References between the two databases (there is NO foreign key across databases):
//   book_details.book_id     -> MySQL books.book_id   (1 : 1)
//   reviews[].member_id      -> MySQL members.member_id
//   scan_events.member.member_id / copy.copy_id / copy.book_id -> MySQL ids (snapshot)
//   audit_log.entity_id      -> the id of the MySQL row that changed
// The application keeps them consistent (src/routes/books.js creates and deletes a
// book's details together with the MySQL row, and checks member ids before a review).
// =====================================================================

const VALIDATORS = {
  // ---------------------------------------------------------------------
  // scan_events: one document per card tap / Book ID entered at the desk
  // (replaces the old MySQL scan_logs table)
  // ---------------------------------------------------------------------
  scan_events: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['scanned_code', 'device_id', 'scan_type', 'action', 'scanned_at'],
      properties: {
        scanned_code: { bsonType: 'string', minLength: 1, maxLength: 32, description: 'card UID or 4-digit Book ID' },
        device_id: { bsonType: 'string', pattern: '^[A-Za-z0-9_-]{3,40}$' },
        scan_type: { enum: ['member', 'book', 'unknown'] },
        // 'pending' exists only for a moment: the event is inserted first, then updated
        action: { enum: ['pending', 'member_ready', 'issue', 'return', 'info', 'unregistered', 'rejected'] },
        message: { bsonType: ['string', 'null'], maxLength: 255 },
        // EMBEDDED snapshot of who / what was scanned (null when unknown)
        member: {
          bsonType: ['object', 'null'],
          required: ['member_id', 'name'],
          properties: { member_id: { bsonType: 'int', minimum: 1 }, name: { bsonType: 'string' } },
        },
        copy: {
          bsonType: ['object', 'null'],
          required: ['copy_id', 'book_code', 'title'],
          properties: {
            copy_id: { bsonType: 'int', minimum: 1 },
            book_id: { bsonType: 'int', minimum: 1 },
            book_code: { bsonType: 'string', pattern: '^[0-9]{4}$' },
            title: { bsonType: 'string' },
          },
        },
        fine_amount: { bsonType: 'number', minimum: 0 },
        scanned_at: { bsonType: 'date' },
      },
    },
  },

  // ---------------------------------------------------------------------
  // book_details: exactly one document per MySQL book (book_id)
  // ---------------------------------------------------------------------
  book_details: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['book_id', 'description', 'keywords', 'reviews'],
      properties: {
        book_id: { bsonType: 'int', minimum: 1, description: 'MySQL books.book_id' },
        description: { bsonType: 'string', maxLength: 2000 },
        keywords: { bsonType: 'array', maxItems: 20, items: { bsonType: 'string', minLength: 1, maxLength: 40 } },
        edition: { bsonType: ['string', 'null'], maxLength: 40 },
        pages: { bsonType: ['int', 'null'], minimum: 1, maximum: 5000 },
        language: { bsonType: ['string', 'null'], maxLength: 30 },
        // reviews are EMBEDDED: always read together with the book, never on their own
        reviews: {
          bsonType: 'array',
          items: {
            bsonType: 'object',
            required: ['member_id', 'name', 'rating', 'date'],
            properties: {
              member_id: { bsonType: 'int', minimum: 1, description: 'MySQL members.member_id' },
              name: { bsonType: 'string' },
              rating: { bsonType: 'int', minimum: 1, maximum: 5, description: 'whole stars 1-5' },
              comment: { bsonType: ['string', 'null'], maxLength: 500 },
              date: { bsonType: 'date' },
            },
          },
        },
      },
    },
  },

  // ---------------------------------------------------------------------
  // audit_log: one entry per change made through the API, and per reminder sent
  // ---------------------------------------------------------------------
  audit_log: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['entity', 'entity_id', 'action', 'at'],
      properties: {
        entity: { enum: ['category', 'book', 'copy', 'member', 'fine'] },
        entity_id: { bsonType: 'int', minimum: 1 },
        action: { enum: ['create', 'update', 'delete', 'reminder_sent'] },
        before: { bsonType: ['object', 'null'], description: 'row before the change (null for create)' },
        after: { bsonType: ['object', 'null'], description: 'row after the change (null for delete)' },
        at: { bsonType: 'date' },
      },
    },
  },
};

// Indexes, each with the query it is for. (_id is always indexed by MongoDB.)
const INDEXES = {
  scan_events: [
    // 60-second issue window (runs on EVERY Book ID entered):
    //   find({device_id, scan_type: 'member', scanned_at: {$gte: now - 60 s}}).sort({scanned_at: -1}).limit(1)
    // and "Recent scans on this device": find({device_id}).sort({scanned_at: -1}).limit(5).
    // Equality on device_id first, then the time range / sort: MongoDB jumps to this
    // device's newest events instead of reading the whole, ever-growing log.
    { key: { device_id: 1, scanned_at: -1 }, name: 'device_time' },
    // Daily footfall report ($match on the last 7 days) and dashboard polling
    // (events newer than the last one shown): a range on scanned_at only.
    { key: { scanned_at: 1 }, name: 'scanned_at' },
  ],
  book_details: [
    // Every book view loads its details by book_id. UNIQUE = at most one details
    // document per MySQL book (the 1:1 rule a foreign key would give in SQL).
    { key: { book_id: 1 }, name: 'book_id_unique', unique: true },
    // Book search: words in the description or keywords ("normalization", "8085").
    // A text index splits the text into words, so {$text: {$search: ...}} is a
    // lookup instead of a regex over every document. Keywords count 3x.
    { key: { description: 'text', keywords: 'text' }, name: 'details_text', weights: { keywords: 3, description: 1 } },
  ],
  audit_log: [
    // History of one member / book on its page, newest first:
    //   find({entity: 'member', entity_id: 9}).sort({at: -1})
    { key: { entity: 1, entity_id: 1, at: -1 }, name: 'entity_history' },
  ],
};

module.exports = { VALIDATORS, INDEXES };
