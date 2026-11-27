// reports.js - pick one of the 7 reports from db/queries.sql, show its table (and its SQL).
const select = document.getElementById('reportSelect');
const memberBox = document.getElementById('memberBox');

// Friendly name + one line of explanation for each report (keys = names in queries.sql)
const ABOUT = {
  overdue_books: ['Overdue books and fines due', 'Books not returned by their due date, who has them, and the fine so far (Rs 2 per day).'],
  top_borrowed: ['Most borrowed books (top 10)', 'The titles issued the most times, counting every loan ever made.'],
  category_issues: ['Loans per category', 'How many times books of each category were issued. Categories with no loans show 0.'],
  member_books: ['Books a member holds now', 'The books one member has at the moment, with due dates. Pick the member.'],
  fines_per_month: ['Fines collected per month', 'Paid fines added up by the month in which they were paid.'],
  daily_footfall: ['Daily visitors (last 7 days)', 'From the scan log: scans per day, members who tapped their card, issues, returns and refusals.'],
  zero_available: ['Titles with no copy on the shelf', 'Books whose every copy is issued or lost, so nobody can borrow one right now.'],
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

function showAbout() {
  document.getElementById('about').textContent = (ABOUT[select.value] || ['', ''])[1];
  memberBox.hidden = select.value !== 'member_books';
}

async function init() {
  const [reports, members] = await Promise.all([api('/api/reports'), api('/api/members')]);
  select.innerHTML = reports
    .map((r) => `<option value="${r.name}">${esc((ABOUT[r.name] || [r.title])[0])}</option>`)
    .join('');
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
    document.getElementById('resultTitle').textContent = title;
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
    document.getElementById('sql').textContent = r.sql;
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
