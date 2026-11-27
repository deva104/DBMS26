// reports.js - pick a report: 6 MySQL queries (db/queries.sql) or 7 MongoDB
// aggregation pipelines (db/mongo_queries.js); show the table and the query.
const select = document.getElementById('reportSelect');
const memberBox = document.getElementById('memberBox');

// Friendly name + one line of explanation for each report (keys = names in queries.sql)
const ABOUT = {
  overdue_books: ['Overdue books and fines due', 'Books not returned by their due date, who has them, and the fine so far (Rs 2 per day).'],
  top_borrowed: ['Most borrowed books (top 10)', 'The titles issued the most times, counting every loan ever made.'],
  category_issues: ['Loans per category', 'How many times books of each category were issued. Categories with no loans show 0.'],
  member_books: ['Books a member holds now', 'The books one member has at the moment, with due dates. Pick the member.'],
  fines_per_month: ['Fines collected per month', 'Paid fines added up by the month in which they were paid.'],
  zero_available: ['Titles with no copy on the shelf', 'Books whose every copy is issued or lost, so nobody can borrow one right now.'],
  // MongoDB
  daily_footfall: ['Daily visitors (last 7 days)', 'From the scan events: scans per day, different members who tapped their card, issues, returns and refusals.'],
  scans_per_action: ['Scans per result', 'How the desk is used: card taps, issues, returns, refusals ... with the newest scan of each.'],
  top_rated_books: ['Top-rated books', 'Average star rating from the reviews, for books with at least 2 reviews.'],
  keyword_frequency: ['Most used keywords', 'Which keywords appear on the most books.'],
  most_active_members: ['Most active members', 'Members who appear in the most desk scans (card taps, issues, returns).'],
  reminders_per_member: ['Reminders sent per member', 'Call / WhatsApp / Email reminders sent to each member, from the audit log.'],
  book_popularity: ['Book popularity: reviews vs desk scans', 'Joins two collections ($lookup): reviews, average rating and desk scans of each book.'],
};

// column name from SQL -> table heading, e.g. fine_due_rs -> "Fine due", book_code -> "Book ID"
function heading(col) {
  if (col === 'book_code') return 'Book ID';
  if (col === 'prn') return 'PRN';
  const words = col.replace(/_rs$/, '').replace(/_id$/, ' ID').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// value -> plain text: dates as dd-mm-yyyy, money as Rs 52, months as Nov 2026
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function cell(col, value) {
  if (value === null || value === undefined) return '-';
  const s = String(value);
  if (/_rs$/.test(col)) return rs(value);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(s)) return indianDate(s) + ' ' + s.slice(11, 16);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return indianDate(s);
  if (col === 'month' && /^\d{4}-\d{2}$/.test(s)) return MONTHS[Number(s.slice(5)) - 1] + ' ' + s.slice(0, 4);
  return s;
}

let dbOf = {}; // report name -> 'MySQL' | 'MongoDB'

function showAbout() {
  document.getElementById('about').textContent = (dbOf[select.value] ? dbOf[select.value] + ': ' : '') + (ABOUT[select.value] || ['', ''])[1];
  memberBox.hidden = select.value !== 'member_books';
}

async function init() {
  const [reports, members] = await Promise.all([api('/api/reports'), api('/api/members')]);
  // one group per database, so it is clear where each report runs
  const group = (db, label) =>
    `<optgroup label="${label}">` +
    reports
      .filter((r) => r.db === db)
      .map((r) => `<option value="${r.name}">${esc((ABOUT[r.name] || [r.title])[0])}</option>`)
      .join('') +
    '</optgroup>';
  select.innerHTML = group('MySQL', 'MySQL - SQL queries') + group('MongoDB', 'MongoDB - aggregation pipelines');
  dbOf = Object.fromEntries(reports.map((r) => [r.name, r.db]));
  document.getElementById('memberSelect').innerHTML = members
    .map((m) => `<option value="${m.member_id}">${esc(m.name)} (${m.books_out} books out)</option>`)
    .join('');
  select.addEventListener('change', showAbout);
  showAbout();
  runReport();
}

async function runReport() {
  const form = document.getElementById('reportForm');
  let url = '/api/reports/' + select.value;
  if (select.value === 'member_books') url += '?member_id=' + document.getElementById('memberSelect').value;
  try {
    const r = await api(url);
    clearErrors(form);
    let title = (ABOUT[r.name] || [r.title])[0];
    if (r.name === 'member_books') title += ': ' + document.getElementById('memberSelect').selectedOptions[0].text.replace(/ \(.*\)$/, '');
    document.getElementById('resultTitle').innerHTML = esc(title) + ' ' + badge(r.db, r.db === 'MySQL' ? 'blue' : 'green');
    document.getElementById('result').innerHTML = makeTable(
      r.rows,
      r.columns.map((c) => [(row) => {
        const v = cell(c, row[c]);
        if (/^(\d|Rs )/.test(v)) return '<span class="nowrap">' + esc(v) + '</span>'; // dates and money stay on one line
        return v.length > 10 ? '<div class="two">' + esc(v) + '</div>' : esc(v); // long text gets a readable width
      }, heading(c)]),
      null,
      'This report has no rows right now.'
    );
    document.getElementById('rowCount').textContent = r.rows.length === 1 ? '1 row' : r.rows.length + ' rows';
    document.getElementById('notes').textContent = r.notes;
    document.getElementById('sql').textContent = r.query; // SQL, or the pipeline as typed in mongosh
    document.getElementById('resultCard').hidden = false;
  } catch (err) {
    say(form.querySelector('.form-msg'), err.message, true);
  }
}

document.getElementById('reportForm').addEventListener('submit', (e) => {
  e.preventDefault();
  runReport();
});

init();
