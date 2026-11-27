// test-utils.js - tiny test helpers: start the app on a free port, call the API, count pass/fail.
const app = require('../src/server');
const { pool } = require('../src/db');
const { connectMongo, closeMongo, mongo } = require('../src/mongo');

let baseUrl = '';
let server = null;
const results = { pass: 0, fail: 0 };

// Normally the app is started here on a free port. Set TEST_URL to test a
// deployed copy instead, e.g. TEST_URL=https://lms-rfid.onrender.com npm run test:scan
// (it must use the same database as your .env, because tests prepare rows directly).
async function startServer() {
  await connectMongo(); // the app (and the tests' own checks) need MongoDB too
  if (process.env.TEST_URL) {
    baseUrl = process.env.TEST_URL.replace(/\/$/, '');
    console.log('Testing deployed app at ' + baseUrl);
    return baseUrl;
  }
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve); // port 0 = any free port
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  return baseUrl;
}

async function stopServer() {
  if (server) await new Promise((resolve) => server.close(resolve));
}

// Remove the audit_log entries that the tests wrote about their own TEST rows
// (names / titles starting with TEST, ISBN TEST-..., Book IDs 9990-9999, PRN 2099...).
async function cleanupTestAudit() {
  const t = /^TEST/i;
  await mongo().collection('audit_log').deleteMany({
    $or: [
      { 'after.name': t }, { 'before.name': t }, { 'after.title': t }, { 'before.title': t },
      { 'after.isbn': /^TEST-/ }, { 'before.isbn': /^TEST-/ },
      { 'after.book_code': /^999[0-9]$/ }, { 'before.book_code': /^999[0-9]$/ },
      { 'after.prn': /^(TEST-|2099)/ }, { 'before.prn': /^(TEST-|2099)/ },
      { 'after.member_name': t }, { 'after.review.comment': t },
    ],
  });
}

// At the very end of a test: close the MySQL pool and the MongoDB client.
async function closeDatabases() {
  await closeMongo();
  await pool.end();
}

// api('POST', '/api/scan', { uid, device_id }) -> { status, body }
async function api(method, path, body) {
  const res = await fetch(baseUrl + path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return { status: res.status, body: json };
}

// Print PASS/FAIL for one check.
function check(name, ok, detail = '') {
  if (ok) {
    results.pass++;
    console.log('  PASS  ' + name);
  } else {
    results.fail++;
    console.log('  FAIL  ' + name + (detail ? '\n        -> ' + detail : ''));
  }
  return ok;
}

function summary() {
  console.log(`\n${results.pass} passed, ${results.fail} failed`);
  return results.fail === 0;
}

module.exports = { startServer, stopServer, closeDatabases, cleanupTestAudit, api, check, summary };
