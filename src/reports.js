// reports.js - the report queries of BOTH databases.
//   MySQL  : the 6 SQL queries in db/queries.sql
//   MongoDB: the 7 aggregation pipelines in db/mongo_queries.js
// One source of truth each: "npm run db:queries" / "npm run mongo:queries" and the
// website's Reports page (GET /api/reports/:name) run exactly the same queries.
const fs = require('fs');
const path = require('path');
const { pool } = require('./db');
const { mongo, istString } = require('./mongo');
const { MONGO_REPORTS } = require('../db/mongo_queries');

const QUERIES_FILE = path.join(__dirname, '..', 'db', 'queries.sql');

// Split queries.sql into blocks that start with "-- Qn name: title".
function loadReports() {
  const lines = fs.readFileSync(QUERIES_FILE, 'utf8').split(/\r?\n/);
  const reports = [];
  let current = null;
  for (const line of lines) {
    const header = line.match(/^-- Q(\d+) (\w+): (.+)$/);
    if (header) {
      current = { no: Number(header[1]), name: header[2], title: header[3].trim(), notes: [], sqlLines: [] };
      reports.push(current);
    } else if (current && line.startsWith('--')) {
      current.notes.push(line.replace(/^--\s?/, ''));
    } else if (current) {
      current.sqlLines.push(line);
    }
  }
  return reports.map((r) => ({
    no: r.no,
    name: r.name,
    title: r.title,
    notes: r.notes.join(' '),
    sql: r.sqlLines.join('\n').trim().replace(/;$/, ''),
  }));
}

// The pipeline as you would type it in mongosh, e.g. db.scan_events.aggregate([...])
function pipelineText(report) {
  const json = JSON.stringify(report.pipeline(), null, 2).replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, 'ISODate("$1")');
  return `db.${report.collection}.aggregate(${json})`;
}

// One result document -> one flat table row (dates in Indian time, arrays as "a, b").
function flatten(doc) {
  const row = {};
  for (const [key, value] of Object.entries(doc)) {
    if (value instanceof Date) row[key] = istString(value);
    else if (Array.isArray(value)) row[key] = value.join(', ');
    else if (value && typeof value === 'object') row[key] = JSON.stringify(value);
    else row[key] = value;
  }
  return row;
}

// Run one MongoDB report. When the documents carry a book_id, the book title is
// read from MySQL (there is no join across two databases, so the app does it).
async function runMongoReport(report) {
  let docs = await mongo().collection(report.collection).aggregate(report.pipeline()).toArray();
  if (report.addTitles && docs.length > 0) {
    const ids = [...new Set(docs.map((d) => d.book_id))];
    const [books] = await pool.execute(
      `SELECT book_id, title FROM books WHERE book_id IN (${ids.map(() => '?').join(', ')})`,
      ids
    );
    const titles = new Map(books.map((b) => [b.book_id, b.title]));
    docs = docs.map(({ book_id, ...rest }) => ({ book_id, title: titles.get(book_id) || '(book deleted in MySQL)', ...rest }));
  }
  const rows = docs.map(flatten);
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return { columns, rows };
}

module.exports = { loadReports, MONGO_REPORTS, pipelineText, runMongoReport };
