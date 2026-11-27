// common.js - small helpers used by every page

// Call our API. Throws an Error with the server's message when the request fails.
async function api(path, options = {}) {
  const opts = { method: options.method || 'GET', headers: {} };
  if (options.body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
  return data;
}

// Escape text before putting it into HTML.
function esc(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// ---------- formatting: dates as dd-mm-yyyy, money as Rs 52 ----------

// '2026-11-30' (or '2026-11-30 10:15:00') -> '30-11-2026'
function indianDate(value) {
  const p = String(value || '').slice(0, 10).split('-');
  return p.length === 3 ? p[2] + '-' + p[1] + '-' + p[0] : '';
}

// same, as HTML that never breaks over two lines inside a table cell
function dateCell(value) {
  return '<span class="nowrap">' + indianDate(value) + '</span>';
}

// '2026-11-27 20:16:25' -> '20:16' today, '26-11-2026 20:16' on other days
function shortTime(value) {
  const s = String(value || '');
  const today = new Date().toLocaleDateString('en-CA'); // yyyy-mm-dd on this device
  return s.slice(0, 10) === today ? s.slice(11, 16) : indianDate(s) + ' ' + s.slice(11, 16);
}

// 52 or '52.00' -> 'Rs 52'
function rs(value) {
  const n = Number(value || 0);
  return 'Rs ' + (Number.isInteger(n) ? n : n.toFixed(2));
}

// ---------- badges with plain words ----------

function badge(text, colour) {
  return `<span class="badge b-${colour}">${esc(text)}</span>`;
}

// Status values from the database -> coloured badge
const STATUS_BADGES = {
  available: ['Available', 'green'],
  issued: ['Issued', 'blue'],
  overdue: ['Overdue', 'red'],
  lost: ['Lost', 'grey'],
  active: ['Active', 'green'],
  blocked: ['Blocked', 'red'],
  paid: ['Paid', 'green'],
  unpaid: ['Unpaid', 'red'],
};
function statusBadge(status) {
  const [text, colour] = STATUS_BADGES[status] || [status, 'grey'];
  return badge(text, colour);
}

// scan_events.action -> plain English badge (never show "member_ready" to people)
const ACTION_BADGES = {
  member_ready: ['Card OK', 'green'],
  issue: ['Issued', 'blue'],
  return: ['Returned', 'green'],
  info: ['Info only', 'grey'],
  rejected: ['Refused', 'red'],
  unregistered: ['Not found', 'red'],
  pending: ['Pending', 'grey'],
};
function actionBadge(action, message) {
  if (action === 'return' && /late/i.test(message || '')) return badge('Returned late', 'amber');
  const [text, colour] = ACTION_BADGES[action] || [action, 'grey'];
  return badge(text, colour);
}

// ---------- tables ----------

// Build an HTML table.
// columns: [[key or function(row), 'Heading'], ...]
//   key      -> the value is escaped and shown as text
//   function -> returns ready HTML (the function must escape what it shows)
// actions(row) may return HTML for a last column of buttons.
// empty = text shown when there are no rows, e.g. 'No overdue books'.
function makeTable(rows, columns, actions, empty = 'Nothing to show.') {
  if (!rows || rows.length === 0) return '<p class="empty">' + esc(empty) + '</p>';
  let html = '<div class="wrap"><table><tr>';
  for (const [, label] of columns) html += '<th>' + esc(label) + '</th>';
  if (actions) html += '<th></th>';
  html += '</tr>';
  for (const row of rows) {
    html += '<tr>';
    for (const [col] of columns) html += '<td>' + (typeof col === 'function' ? col(row) : esc(row[col])) + '</td>';
    if (actions) html += '<td class="act">' + actions(row) + '</td>';
    html += '</tr>';
  }
  return html + '</table></div>';
}

// "Name" with a smaller second line under it, for table cells
function twoLines(main, sub) {
  return '<div class="two">' + esc(main) + (sub ? '<span class="sub">' + esc(sub) + '</span>' : '') + '</div>';
}

// ---------- forms ----------

// Read all named inputs of a form into an object.
function formData(form) {
  const data = {};
  for (const el of form.elements) {
    if (el.name) data[el.name] = el.value.trim();
  }
  return data;
}

// Put an object's values into the form's inputs with the same names.
function fillForm(form, obj) {
  for (const el of form.elements) {
    if (el.name) el.value = obj[el.name] === null || obj[el.name] === undefined ? '' : obj[el.name];
  }
}

// Show an error message under one input (inside its .field box).
function setFieldError(input, message) {
  const field = input.closest('.field') || input.parentElement;
  let box = field.querySelector('.field-err');
  if (!box) {
    box = document.createElement('small');
    box.className = 'field-err';
    field.appendChild(box);
  }
  box.textContent = message;
  input.classList.add('bad');
}

function clearErrors(form) {
  form.querySelectorAll('.field-err').forEach((e) => e.remove());
  form.querySelectorAll('.bad').forEach((e) => e.classList.remove('bad'));
  const msg = form.querySelector('.form-msg');
  if (msg) msg.textContent = '';
}

// Check required / pattern rules of every input (the form has "novalidate"),
// and write the problem under each wrong field. Returns true when all is fine.
function checkForm(form) {
  clearErrors(form);
  let ok = true;
  for (const el of form.elements) {
    if (!el.name || el.type === 'hidden' || el.checkValidity()) continue;
    setFieldError(el, el.validity.patternMismatch && el.title ? el.title : el.validationMessage);
    if (ok) el.focus();
    ok = false;
  }
  return ok;
}

// A server error -> under the field it is about (first rule whose pattern matches),
// otherwise in the form's general message line.  rules: [[/PRN/i, 'prn'], ...]
function showFormError(form, message, rules) {
  for (const [pattern, name] of rules) {
    if (pattern.test(message) && form.elements[name]) {
      setFieldError(form.elements[name], message);
      form.elements[name].focus();
      return;
    }
  }
  say(form.querySelector('.form-msg'), message, true);
}

// Show a message in an element (green ok / red error).
function say(el, text, isError) {
  el.className = (el.classList.contains('form-msg') ? 'form-msg ' : '') + 'note ' + (isError ? 'err' : 'ok');
  el.textContent = text;
}

// Run fn(text) while the user types (after a short pause), and at once on Enter / Search.
function wireSearch(form, input, fn) {
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(input.value.trim()), 300);
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    fn(input.value.trim());
  });
}

// ---------- contact a borrower ----------

// Call / WhatsApp / Email links for the borrower of a book that is out.
// b = { memberId, name, phone, email, title, code, due, daysLate }
// Each link first tells the server (POST /api/reminders -> MongoDB audit_log), then opens.
function contactLinks(b) {
  if (!b.name) return '';
  const due = indianDate(b.due);
  const late = Number(b.daysLate) > 0;
  const msg = late
    ? `Hello ${b.name}, the library book "${b.title}" (Book ID ${b.code}) was due on ${due}. ` +
      `It is ${b.daysLate} days late, fine so far Rs ${b.daysLate * 2}. Please return it soon. - MITAoE Library`
    : `Hello ${b.name}, a reminder that the library book "${b.title}" (Book ID ${b.code}) ` +
      `is due on ${due}. Please return it on time. - MITAoE Library`;
  const subject = late ? `Overdue library book: ${b.title}` : `Library book due on ${due}`;
  const data = `data-member="${esc(b.memberId || '')}" data-code="${esc(b.code)}" data-title="${esc(b.title)}" data-late="${Number(b.daysLate) || 0}" onclick="logReminder(this)"`;
  let html = '<span class="nowrap">';
  if (b.phone) {
    html += `<a class="btn btn-small" data-channel="call" ${data} href="tel:+91${esc(b.phone)}">Call</a> `;
    html += `<a class="btn btn-small" data-channel="whatsapp" ${data} href="https://wa.me/91${esc(b.phone)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a> `;
  }
  if (b.email) {
    html += `<a class="btn btn-small" data-channel="email" ${data} href="mailto:${esc(b.email)}?subject=${encodeURIComponent(subject)}&amp;body=${encodeURIComponent(msg)}">Email</a>`;
  }
  return html + '</span>';
}

// Save "reminder sent" in the audit log. keepalive lets the request finish even
// though the browser is already opening the phone / WhatsApp / mail app.
function logReminder(link) {
  const d = link.dataset;
  if (!d.member) return;
  fetch('/api/reminders', {
    method: 'POST',
    keepalive: true,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ member_id: Number(d.member), channel: d.channel, book_code: d.code, title: d.title, days_late: Number(d.late) }),
  }).catch(() => {}); // never stop the call / message because of this
}

// ---------- History (MongoDB audit_log) ----------

const AUDIT_BADGES = {
  create: ['Created', 'green'],
  update: ['Changed', 'blue'],
  delete: ['Deleted', 'red'],
  reminder_sent: ['Reminder sent', 'amber'],
};
const CHANNELS = { call: 'Phone call', whatsapp: 'WhatsApp', email: 'Email' };

// One audit entry in plain words, e.g. "status: active -> blocked"
function auditDetails(a) {
  const before = a.before || {};
  const after = a.after || {};
  if (a.action === 'reminder_sent') {
    return (CHANNELS[after.channel] || after.channel) + (after.book_code ? ' about Book ID ' + after.book_code : '') +
      (after.days_late ? ` (${after.days_late} days late)` : '');
  }
  if (after.review) return `Review: ${after.review.rating} of 5 stars by ${after.review.name}`;
  if (a.action === 'create') return 'Added' + (after.name ? ': ' + after.name : after.title ? ': ' + after.title : '');
  if (a.action === 'delete') return 'Removed';
  const changes = Object.keys(after)
    .filter((k) => k in before && String(before[k] ?? '') !== String(after[k] ?? ''))
    .map((k) => `${k.replace(/_/g, ' ')}: ${before[k] ?? '-'} -> ${after[k] ?? '-'}`);
  return changes.length ? changes.join('; ') : 'Saved (no visible field changed)';
}

function historyTable(rows) {
  return makeTable(
    rows,
    [
      [(a) => `<span class="nowrap">${esc(indianDate(a.at))} ${esc(String(a.at).slice(11, 16))}</span>`, 'When'],
      [(a) => badge(...(AUDIT_BADGES[a.action] || [a.action, 'grey'])), 'What'],
      [(a) => esc(auditDetails(a)), 'Details'],
    ],
    null,
    'No changes recorded yet.'
  );
}

// 4.5 -> "4.5 of 5 (12 reviews)"
function ratingText(avg, count) {
  if (!count) return 'No reviews yet';
  return `${avg} of 5 (${count} ${count === 1 ? 'review' : 'reviews'})`;
}
