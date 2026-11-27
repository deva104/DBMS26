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

// Build an HTML table.
// columns: [['key', 'Heading'], ...]; actions(row) may return extra HTML for a last column.
function makeTable(rows, columns, actions) {
  if (!rows || rows.length === 0) return '<p class="small">No rows.</p>';
  let html = '<div class="wrap"><table><tr>';
  for (const [, label] of columns) html += '<th>' + esc(label) + '</th>';
  if (actions) html += '<th></th>';
  html += '</tr>';
  for (const row of rows) {
    html += '<tr>';
    for (const [key] of columns) html += '<td>' + esc(row[key]) + '</td>';
    if (actions) html += '<td class="act">' + actions(row) + '</td>';
    html += '</tr>';
  }
  return html + '</table></div>';
}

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

// '2026-11-30' (or '2026-11-30 10:15:00') -> '30-11-2026'
function indianDate(value) {
  const p = String(value || '').slice(0, 10).split('-');
  return p.length === 3 ? p[2] + '-' + p[1] + '-' + p[0] : '';
}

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
  let html = '';
  if (b.phone) {
    html += `<a class="btn" href="tel:+91${esc(b.phone)}">Call</a>`;
    html += `<a class="btn" href="https://wa.me/91${esc(b.phone)}?text=${encodeURIComponent(msg)}" target="_blank" rel="noopener">WhatsApp</a>`;
  }
  if (b.email) {
    html += `<a class="btn" href="mailto:${esc(b.email)}?subject=${encodeURIComponent(subject)}&amp;body=${encodeURIComponent(msg)}">Email</a>`;
  }
  return html;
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

// Show a message in an element (class ok / err).
function say(el, text, isError) {
  el.className = isError ? 'err' : 'ok';
  el.textContent = text;
}
