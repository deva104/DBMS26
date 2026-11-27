// npm run mongo:queries
// Runs the 7 MongoDB aggregation pipelines from db/mongo_queries.js against Atlas and
// saves the results as readable tables in db/outputs/mongo_results.txt.
const fs = require('fs');
const path = require('path');
const { formatTable } = require('./lib');
const { pool } = require('../src/db');
const { connectMongo, closeMongo } = require('../src/mongo');
const { MONGO_REPORTS, pipelineText, runMongoReport } = require('../src/reports');

async function main() {
  const db = await connectMongo();
  let text =
    'Results of db/mongo_queries.js (MongoDB aggregation pipelines)\n' +
    `Database: ${db.databaseName}\n` +
    `Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST\n` +
    'Dates are shown in Indian time. Book titles are read from MySQL (application-side join).\n';
  for (const r of MONGO_REPORTS) {
    const { columns, rows } = await runMongoReport(r);
    // keep the column order of the result for the text table
    const ordered = rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c]])));
    text += `\n${'='.repeat(78)}\nM${r.no}. ${r.title}\n${r.notes}\n\n${pipelineText(r)}\n\n${formatTable(ordered)}`;
    console.log(`M${r.no} ${r.name.padEnd(22)} ${rows.length} rows`);
  }
  const out = path.join(__dirname, '..', 'db', 'outputs', 'mongo_results.txt');
  fs.writeFileSync(out, text);
  console.log('Saved db/outputs/mongo_results.txt');
}

main()
  .catch((err) => {
    console.error('mongo:queries failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongo();
    await pool.end();
  });
