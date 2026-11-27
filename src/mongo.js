// mongo.js - ONE shared MongoClient for the whole app (MongoDB Atlas).
// MySQL keeps the relational, transactional core (members, books, copies, loans, fines).
// MongoDB keeps 3 document collections:
//   scan_events   every card tap / Book ID entered (append-only event log)
//   book_details  description, keywords and reviews of a book (flexible, nested)
//   audit_log     who changed what (create / update / delete / reminder_sent)
require('dotenv').config({ quiet: true });
const dns = require('dns');
const { MongoClient } = require('mongodb');

// A mongodb+srv:// address needs a DNS "SRV" lookup. Some home routers / local DNS
// proxies refuse those (error "querySrv ECONNREFUSED"). Optional fix: DNS_SERVERS=8.8.8.8,1.1.1.1
if (process.env.DNS_SERVERS) dns.setServers(process.env.DNS_SERVERS.split(',').map((s) => s.trim()));

let client = null;
let db = null;

// Connect once (at start-up). Every later call returns the same database handle.
async function connectMongo() {
  if (db) return db;
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set (see .env.example)');
  client = new MongoClient(process.env.MONGODB_URI, {
    maxPoolSize: 5, // like the MySQL pool: a few connections, reused
    serverSelectionTimeoutMS: 10000,
  });
  await client.connect();
  db = client.db(process.env.MONGODB_DB || 'library_mongo');
  return db;
}

// The database handle; connectMongo() must have run first.
function mongo() {
  if (!db) throw new Error('MongoDB is not connected yet');
  return db;
}

async function closeMongo() {
  if (client) await client.close();
  client = null;
  db = null;
}

// Write one audit_log entry. Called AFTER the MySQL change succeeded.
// There is no transaction across two databases, so if this write fails we only log
// the error: the MySQL change (the real data) stays, one history line is missing.
// Returns true when the entry was saved.
async function audit(entity, entityId, action, before, after) {
  try {
    await mongo()
      .collection('audit_log')
      .insertOne({ entity, entity_id: Number(entityId), action, before: before || null, after: after || null, at: new Date() });
    return true;
  } catch (err) {
    console.error('audit_log write failed:', err.message);
    return false;
  }
}

// JS Date -> '2026-11-28 14:05:09' in Indian time (the format the web pages expect,
// same as the MySQL DATETIME strings).
function istString(date) {
  if (!date) return null;
  const ist = new Date(new Date(date).getTime() + 330 * 60 * 1000); // UTC + 5:30
  return ist.toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { connectMongo, mongo, closeMongo, audit, istString };
