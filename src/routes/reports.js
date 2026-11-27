// /api/reports - 6 MySQL queries (db/queries.sql) + 7 MongoDB pipelines (db/mongo_queries.js)
const router = require('express').Router();
const { pool } = require('../db');
const { httpError, toId } = require('../helpers');
const { loadReports, MONGO_REPORTS, pipelineText, runMongoReport } = require('../reports');

const sqlReports = loadReports(); // read db/queries.sql once at start-up

// GET /api/reports  - every report, labelled with the database it runs on
router.get('/', (req, res) => {
  res.json([
    ...sqlReports.map((r) => ({ no: r.no, name: r.name, title: r.title, notes: r.notes, db: 'MySQL' })),
    ...MONGO_REPORTS.map((r) => ({ no: r.no, name: r.name, title: r.title, notes: r.notes, db: 'MongoDB' })),
  ]);
});

// GET /api/reports/:name?member_id=1  - run one report
router.get('/:name', async (req, res) => {
  const mongoReport = MONGO_REPORTS.find((r) => r.name === req.params.name);
  if (mongoReport) {
    const { columns, rows } = await runMongoReport(mongoReport);
    const query = pipelineText(mongoReport);
    return res.json({ name: mongoReport.name, title: mongoReport.title, notes: mongoReport.notes, db: 'MongoDB', query, columns, rows });
  }

  const report = sqlReports.find((r) => r.name === req.params.name);
  if (!report) throw httpError(404, 'No report called ' + req.params.name);

  // queries.sql uses the session variable @member_id (handy in MySQL Workbench).
  // Here it becomes a ? placeholder so the value goes in as a prepared-statement parameter.
  let sql = report.sql;
  const params = [];
  if (sql.includes('@member_id')) {
    sql = sql.replace(/@member_id/g, '?');
    params.push(toId(req.query.member_id || 1, 'member_id'));
  }

  const [rows, fields] = await pool.execute(sql, params);
  res.json({
    name: report.name,
    title: report.title,
    notes: report.notes,
    db: 'MySQL',
    sql: report.sql,
    query: report.sql,
    columns: fields.map((f) => f.name),
    rows,
  });
});

module.exports = router;
