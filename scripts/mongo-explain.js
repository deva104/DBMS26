// npm run mongo:explain
// Shows what the MongoDB indexes change, like db:indexes does for MySQL:
//   1. drop our indexes (only _id stays)       -> explain("executionStats")  -> mongo_explain_before.txt
//   2. create the indexes from db/mongo_schema.js -> explain again            -> mongo_explain_after.txt
// Look at: winning plan (COLLSCAN = read every document, IXSCAN = use an index),
// totalDocsExamined vs nReturned, and whether a separate SORT stage is needed.
const fs = require('fs');
const path = require('path');
const { connectMongo, closeMongo } = require('../src/mongo');
const { INDEXES } = require('../db/mongo_schema');

const minuteAgo = () => new Date(Date.now() - 60 * 1000);
const weekAgo = () => new Date(Date.now() - 7 * 86400000);

// The queries the app runs. "before" is used when the plain query needs an index
// to run at all ($text only works when a text index exists).
const QUERIES = [
  {
    title: 'A. 60-second issue window (runs on EVERY Book ID entered)',
    shell: "db.scan_events.find({device_id: 'desk-pc-01', scan_type: 'member', scanned_at: {$gte: <now - 60 s>}}).sort({scanned_at: -1}).limit(1)",
    run: (db) => db.collection('scan_events').find({ device_id: 'desk-pc-01', scan_type: 'member', scanned_at: { $gte: minuteAgo() } }).sort({ scanned_at: -1 }).limit(1),
  },
  {
    title: 'B. Recent scans on this device (Issue / Return page)',
    shell: "db.scan_events.find({device_id: 'desk-pc-01'}).sort({scanned_at: -1}).limit(5)",
    run: (db) => db.collection('scan_events').find({ device_id: 'desk-pc-01' }).sort({ scanned_at: -1 }).limit(5),
  },
  {
    title: 'C. Daily footfall: the $match of the last 7 days (also dashboard polling)',
    shell: 'db.scan_events.find({scanned_at: {$gte: <7 days ago>}})',
    run: (db) => db.collection('scan_events').find({ scanned_at: { $gte: weekAgo() } }),
  },
  {
    title: 'D. Book page: details of one book by book_id',
    shell: 'db.book_details.find({book_id: 7})',
    run: (db) => db.collection('book_details').find({ book_id: 7 }),
  },
  {
    title: 'E. Book search by word ("transactions")',
    shell: "after: db.book_details.find({$text: {$search: 'transactions'}})   before (no text index, $text is not allowed): db.book_details.find({$or: [{description: /transactions/i}, {keywords: /transactions/i}]})",
    run: (db) => db.collection('book_details').find({ $text: { $search: 'transactions' } }),
    before: (db) => db.collection('book_details').find({ $or: [{ description: /transactions/i }, { keywords: /transactions/i }] }),
  },
  {
    title: 'F. History of one member (audit_log), newest first',
    shell: "db.audit_log.find({entity: 'member', entity_id: 9}).sort({at: -1})",
    run: (db) => db.collection('audit_log').find({ entity: 'member', entity_id: 9 }).sort({ at: -1 }),
  },
];

// Walk the winning plan: "LIMIT <- FETCH <- IXSCAN (device_time)"
function planText(stage) {
  const parts = [];
  for (let s = stage; s; s = s.inputStage || (s.inputStages && s.inputStages[0])) {
    parts.push(s.stage + (s.indexName ? ` (index ${s.indexName})` : ''));
  }
  return parts.join(' <- ');
}

async function explainAll(db, heading, useBefore) {
  let text = `${heading}\nGenerated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST\n`;
  for (const q of QUERIES) {
    const cursor = useBefore && q.before ? q.before(db) : q.run(db);
    const e = await cursor.explain('executionStats');
    const winning = e.queryPlanner.winningPlan.queryPlan || e.queryPlanner.winningPlan;
    const st = e.executionStats;
    text +=
      `\n${'='.repeat(78)}\n${q.title}\n${q.shell}\n\n` +
      `winning plan       : ${planText(winning)}\n` +
      `nReturned          : ${st.nReturned}\n` +
      `totalKeysExamined  : ${st.totalKeysExamined}\n` +
      `totalDocsExamined  : ${st.totalDocsExamined}\n` +
      `executionTimeMillis: ${st.executionTimeMillis}\n` +
      `\nexecutionStats (without the stage tree):\n` +
      JSON.stringify({ ...st, executionStages: undefined, allPlansExecution: undefined }, null, 2) +
      '\n';
  }
  return text;
}

async function main() {
  const db = await connectMongo();
  const out = path.join(__dirname, '..', 'db', 'outputs');

  // 1. BEFORE: drop our indexes (MongoDB keeps the _id index)
  for (const name of Object.keys(INDEXES)) await db.collection(name).dropIndexes();
  fs.writeFileSync(path.join(out, 'mongo_explain_before.txt'), await explainAll(db, 'MongoDB explain("executionStats") BEFORE creating the indexes (only _id is indexed)', true));
  console.log('Saved db/outputs/mongo_explain_before.txt');

  // 2. AFTER: create the indexes again
  for (const [name, indexes] of Object.entries(INDEXES)) await db.collection(name).createIndexes(indexes);
  fs.writeFileSync(path.join(out, 'mongo_explain_after.txt'), await explainAll(db, 'MongoDB explain("executionStats") AFTER creating the indexes from db/mongo_schema.js', false));
  console.log('Saved db/outputs/mongo_explain_after.txt');
}

main()
  .catch((err) => {
    console.error('mongo:explain failed:', err.message);
    process.exitCode = 1;
  })
  .finally(closeMongo);
