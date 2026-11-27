// dashboard.js - polls GET /api/activity?since=<time of the newest scan shown> every 2 seconds.
// (scans come from MongoDB scan_events, the counts and loan lists from MySQL)
// New scans are added on top; the issued / overdue lists reload when something changed.

let lastAt = ''; // scanned_at of the newest scan we have shown ('' = none yet)
let lastCounts = ''; // counts from the previous poll, to notice changes
let logs = [];
let lastOk = 0; // time of the last successful poll

const memberCell = (r) => twoLines(r.member, 'PRN ' + r.prn);
const bookCell = (r) => twoLines(r.title, 'Book ID ' + r.book_code);
const dueCell = (r) => dateCell(r.due_date);
// Call / WhatsApp / Email links for one loan row from /api/issues
const contactCell = (r) =>
  contactLinks({ memberId: r.member_id, name: r.member, phone: r.phone, email: r.email, title: r.title, code: r.book_code, due: r.due_date, daysLate: r.days_late });

async function loadLists() {
  const [open, overdue] = await Promise.all([api('/api/issues?status=open'), api('/api/issues?status=overdue')]);
  document.getElementById('overdue').innerHTML = makeTable(
    overdue,
    [
      [memberCell, 'Member'],
      [bookCell, 'Book'],
      [dueCell, 'Due date'],
      [(r) => `<span class="late">${r.days_late}</span>`, 'Days late'],
      [(r) => rs(r.days_late * 2), 'Fine so far'],
      [contactCell, 'Contact'],
    ],
    null,
    'No overdue books.'
  );
  document.getElementById('issued').innerHTML = makeTable(
    open,
    [
      [memberCell, 'Member'],
      [bookCell, 'Book'],
      [dueCell, 'Due date'],
      [(r) => statusBadge(r.days_late > 0 ? 'overdue' : 'issued'), 'Status'],
      [contactCell, 'Contact'],
    ],
    null,
    'No books are issued right now.'
  );
}

function showCounts(c) {
  document.getElementById('c_members').textContent = c.members;
  document.getElementById('c_books').textContent = c.books;
  document.getElementById('c_out').textContent = c.copies_out;
  document.getElementById('c_out_label').textContent = 'Copies issued (of ' + c.copies + ')';
  document.getElementById('c_overdue').textContent = c.overdue;
  document.getElementById('overdueBox').classList.toggle('alert', c.overdue > 0); // red when > 0
  document.getElementById('c_fines').textContent = c.unpaid_fines;
  document.getElementById('c_fines_label').textContent = 'Unpaid fines (' + rs(c.unpaid_amount) + ')';
}

function showLogs() {
  document.getElementById('logs').innerHTML = makeTable(
    logs,
    [
      [(r) => esc(shortTime(r.scanned_at)), 'Time'],
      ['message', 'What happened'],
      [(r) => actionBadge(r.action, r.message), 'Result'],
    ],
    null,
    'No scans yet.'
  );
}

async function poll() {
  try {
    const data = await api('/api/activity?since=' + encodeURIComponent(lastAt));

    const countsText = JSON.stringify(data.counts);
    const changed = data.logs.length > 0 || countsText !== lastCounts;

    if (data.logs.length > 0 || lastAt === '') {
      logs = data.logs.concat(logs).slice(0, 10); // newest first, keep 10
      showLogs();
    }
    lastAt = data.last_at || lastAt;
    showCounts(data.counts);
    if (changed) await loadLists();
    lastCounts = countsText;
    lastOk = Date.now();
    showStatus();
  } catch (err) {
    showStatus(err.message);
  }
}

// "Updated a few seconds ago", or a red warning when the server stops answering
function showStatus(error) {
  const el = document.getElementById('status');
  const age = Math.round((Date.now() - lastOk) / 1000);
  if (lastOk && age < 10) {
    el.textContent = 'Updated a few seconds ago (refreshes every 2 s).';
    el.className = 'small status';
  } else {
    el.textContent = lastOk ? `Not updated for ${age} s - is the server running?` : 'Server not reachable: ' + (error || '');
    el.className = 'err status';
  }
}

poll();
setInterval(poll, 2000);
setInterval(showStatus, 1000);
