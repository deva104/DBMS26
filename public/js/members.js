// members.js - search members, view one member (with contact links), add / edit / delete, pay fines.
const form = document.getElementById('memberForm');
const formMsg = document.getElementById('formMsg');
const listMsg = document.getElementById('listMsg');
const searchInput = document.getElementById('search');
let members = [];

// ---------- search (its own box; never uses the add / edit form) ----------
async function loadMembers(q = '') {
  members = await api('/api/members?q=' + encodeURIComponent(q));
  document.getElementById('searchInfo').textContent = q ? `${members.length} found for "${q}"` : `${members.length} members`;
  document.getElementById('list').innerHTML = makeTable(
    members,
    [
      ['member_id', 'ID'], ['prn', 'PRN'], ['name', 'Name'], ['department', 'Dept'], ['member_type', 'Type'],
      ['phone', 'Phone'], ['rfid_uid', 'Card UID'], ['books_out', 'Out'], ['max_books', 'Max'],
      ['unpaid_fines', 'Fine Rs'], ['status', 'Status'],
    ],
    (m) =>
      `<button onclick="viewMember(${m.member_id})">View</button> ` +
      `<button onclick="editMember(${m.member_id})">Edit</button> ` +
      `<button onclick="deleteMember(${m.member_id})">Delete</button>`
  );
}
wireSearch(document.getElementById('searchForm'), searchInput, loadMembers);
document.getElementById('showAll').addEventListener('click', () => {
  searchInput.value = '';
  loadMembers('');
});

// ---------- one member: books held now (with contact links) and fines ----------
async function viewMember(id) {
  const m = await api('/api/members/' + id);
  document.getElementById('detail').innerHTML =
    `<h3>${esc(m.name)} (${esc(m.prn)}) - books held now</h3>` +
    `<p class="small">Phone ${esc(m.phone || '-')}, email ${esc(m.email)}</p>` +
    makeTable(
      m.current_books,
      [['title', 'Book'], ['book_code', 'Book ID'], ['issue_date', 'Issued'], ['due_date', 'Due'], ['days_late', 'Days late']],
      (b) => contactLinks({ name: m.name, phone: m.phone, email: m.email, title: b.title, code: b.book_code, due: b.due_date, daysLate: b.days_late })
    ) +
    '<h3>All fines of this member</h3>' +
    makeTable(m.fines, [['fine_id', 'Fine'], ['title', 'Book'], ['amount', 'Rs'], ['status', 'Status'], ['paid_on', 'Paid on']]);
  document.getElementById('detail').scrollIntoView();
}

// ---------- add / edit form ----------
// Students need a 12-digit PRN (same rule as the CHECK constraint); faculty use employee ids.
const typeSelect = document.getElementById('typeSelect');
const prnInput = document.getElementById('prnInput');
function updatePrnRule() {
  if (typeSelect.value === 'student') {
    prnInput.pattern = '20[0-9]{2}01070(00[1-9]|0[1-9][0-9]|1[0-9][0-9])';
    prnInput.title = 'PRN must look like 202401070086, last 3 digits 001-199';
    prnInput.placeholder = '202401070086';
  } else {
    prnInput.removeAttribute('pattern');
    prnInput.title = 'Employee id, e.g. FAC-EN-117';
    prnInput.placeholder = 'FAC-EN-117';
  }
}
typeSelect.addEventListener('change', updatePrnRule);
updatePrnRule();

// Save = POST for a new member, PUT when editing (hidden member_id is filled).
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = formData(form);
  const id = data.member_id;
  delete data.member_id;
  try {
    if (id) await api('/api/members/' + id, { method: 'PUT', body: data });
    else await api('/api/members', { method: 'POST', body: data });
    say(formMsg, id ? 'Member updated.' : 'Member added.');
    clearForm();
    await loadMembers(searchInput.value.trim());
  } catch (err) {
    say(formMsg, err.message, true);
  }
});

function clearForm() {
  form.reset();
  form.elements.member_id.value = '';
  document.getElementById('formTitle').textContent = 'New member';
  updatePrnRule();
}
document.getElementById('clearBtn').addEventListener('click', () => {
  clearForm();
  formMsg.textContent = '';
});

function editMember(id) {
  const m = members.find((x) => x.member_id === id);
  fillForm(form, m);
  updatePrnRule();
  document.getElementById('formTitle').textContent = 'Editing member #' + id + ' - ' + m.name;
  formMsg.textContent = '';
  form.scrollIntoView();
}

async function deleteMember(id) {
  if (!confirm('Delete member #' + id + '?')) return;
  try {
    await api('/api/members/' + id, { method: 'DELETE' });
    say(listMsg, 'Member deleted.');
    await loadMembers(searchInput.value.trim());
  } catch (err) {
    say(listMsg, err.message, true); // e.g. "has loan history" from FK RESTRICT
  }
}

// ---------- unpaid fines ----------
async function loadFines() {
  const fines = await api('/api/fines?status=unpaid');
  document.getElementById('fines').innerHTML = makeTable(
    fines,
    [['fine_id', 'Fine'], ['member', 'Member'], ['title', 'Book'], ['due_date', 'Due'], ['return_date', 'Returned'], ['amount', 'Rs']],
    (f) => `<button onclick="payFine(${f.fine_id})">Mark paid</button>`
  );
}

async function payFine(id) {
  try {
    const r = await api('/api/fines/' + id + '/pay', { method: 'POST' });
    say(listMsg, r.message);
    await Promise.all([loadFines(), loadMembers(searchInput.value.trim())]);
  } catch (err) {
    say(listMsg, err.message, true);
  }
}

loadMembers('');
loadFines();
