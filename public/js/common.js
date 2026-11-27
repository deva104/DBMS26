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

// scan_logs.action -> plain English badge (never show "member_ready" to people)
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
// b = { name, phone, email, title, code, due, daysLate }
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
  let html = '<span class="nowrap">';
  if (b.phone) {
    html += `<a class="btn btn-small" href="tel:+91${esc(b.phone)}">Call</a> `;
    html += `<a class="btn btn-small" href="https://wa.me/91${esc(b.phone)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a> `;
  }
  if (b.email) {
    html += `<a class="btn btn-small" href="mailto:${esc(b.email)}?subject=${encodeURIComponent(subject)}&amp;body=${encodeURIComponent(msg)}">Email</a>`;
  }
  return html + '</span>';
}
