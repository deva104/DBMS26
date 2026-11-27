// members.js - search members, view one member (books held, fines), add / edit / delete.
const form = document.getElementById('memberForm');
const formCard = document.getElementById('formCard');
const detail = document.getElementById('detail');
const listMsg = document.getElementById('listMsg');
const searchInput = document.getElementById('search');
let members = [];
let viewedId = null; // member shown in the detail box

// A server error message -> the form field it is about (shown under that field).
const FIELD_RULES = [
  [/PRN/i, 'prn'],
  [/email/i, 'email'],
  [/phone/i, 'phone'],
  [/card uid|rfid_uid/i, 'rfid_uid'],
  [/max_books/i, 'max_books'],
  [/department/i, 'department'],
  [/^name/i, 'name'],
];

// ---------- search + results ----------
async function loadMembers(q = '') {
  members = await api('/api/members?q=' + encodeURIComponent(q));
  document.getElementById('listTitle').textContent = q
    ? `${members.length} found for "${q}"`
    : `All members (${members.length})`;
  document.getElementById('list').innerHTML = makeTable(
    members,
    [
      [(m) => twoLines(m.name), 'Name'],
      ['prn', 'PRN'],
      ['department', 'Dept'],
      [(m) => (m.member_type === 'faculty' ? 'Faculty' : 'Student'), 'Type'],
      [(m) => `${m.books_out} of ${m.max_books}`, 'Books out'],
      [(m) => (Number(m.unpaid_fines) > 0 ? `<span class="late">${rs(m.unpaid_fines)}</span>` : 'None'), 'Fines'],
      [(m) => statusBadge(m.status), 'Status'],
    ],
    (m) =>
      `<button class="btn-small" onclick="viewMember(${m.member_id})">View</button> ` +
      `<button class="btn-small" onclick="editMember(${m.member_id})">Edit</button>`,
    q ? `No member matches "${q}".` : 'No members yet.'
  );
}
wireSearch(document.getElementById('searchForm'), searchInput, loadMembers);

// ---------- one member: details, books held now (with contact links), fines ----------
async function viewMember(id) {
  const m = await api('/api/members/' + id);
  viewedId = id;
  formCard.hidden = true;
  detail.innerHTML =
    '<div class="card-head">' +
    `<h2>${esc(m.name)} ${statusBadge(m.status)}</h2>` +
    '<div class="buttons">' +
    `<button onclick="editMember(${id})">Edit</button>` +
    `<button class="btn-danger" onclick="deleteMember(${id})">Delete member</button>` +
    '<button onclick="closeDetail()">Close</button>' +
    '</div></div>' +
    '<p id="detailMsg" class="form-msg"></p>' +
    '<dl class="facts">' +
    `<dt>PRN</dt><dd>${esc(m.prn)}</dd>` +
    `<dt>Type</dt><dd>${m.member_type === 'faculty' ? 'Faculty' : 'Student'}, ${esc(m.department)}</dd>` +
    `<dt>Email</dt><dd>${esc(m.email)}</dd>` +
    `<dt>Phone</dt><dd>${esc(m.phone || '-')}</dd>` +
    `<dt>Card UID</dt><dd>${esc(m.rfid_uid || 'No card yet')}</dd>` +
    `<dt>May borrow</dt><dd>${m.max_books} books at a time</dd>` +
    `<dt>Member since</dt><dd>${indianDate(m.joined_on)}</dd>` +
    '</dl>' +
    '<h3>Books held now</h3>' +
    makeTable(
      m.current_books,
      [
        [(b) => twoLines(b.title, 'Book ID ' + b.book_code), 'Book'],
        [(b) => dateCell(b.due_date), 'Due date'],
        [(b) => (b.days_late > 0 ? `<span class="late">${b.days_late} days late</span>` : 'On time'), 'Status'],
        [(b) => contactLinks({ memberId: m.member_id, name: m.name, phone: m.phone, email: m.email, title: b.title, code: b.book_code, due: b.due_date, daysLate: b.days_late }), 'Contact'],
      ],
      null,
      'No books right now.'
    ) +
    '<h3>Fines</h3>' +
    makeTable(
      m.fines,
      [
        ['title', 'Book'],
        [(f) => rs(f.amount), 'Amount'],
        [(f) => statusBadge(f.status), 'Status'],
        [(f) => (f.paid_on ? dateCell(f.paid_on) : '-'), 'Paid on'],
      ],
      (f) => (f.status === 'unpaid' ? `<button class="btn-small btn-primary" onclick="payFine(${f.fine_id})">Mark paid</button>` : ''),
      'No fines.'
    ) +
    '<h3>History</h3>' +
    '<p class="small">Every change to this member and every reminder sent, from the MongoDB audit log.</p>' +
    '<div id="memberHistory"><p class="empty">Loading...</p></div>';
  detail.hidden = false;
  detail.scrollIntoView();
  loadHistory(id);
}

// GET /api/audit -> MongoDB audit_log entries of this member, newest first
async function loadHistory(id) {
  try {
    const rows = await api('/api/audit?entity=member&entity_id=' + id);
    document.getElementById('memberHistory').innerHTML = historyTable(rows);
  } catch (err) {
    document.getElementById('memberHistory').innerHTML = '<p class="err">' + esc(err.message) + '</p>';
  }
}

function closeDetail() {
  detail.hidden = true;
  viewedId = null;
}

async function deleteMember(id) {
  if (!confirm('Delete this member? This cannot be undone.')) return;
  try {
    await api('/api/members/' + id, { method: 'DELETE' });
    closeDetail();
    say(listMsg, 'Member deleted.');
    await loadMembers(searchInput.value.trim());
  } catch (err) {
    say(document.getElementById('detailMsg'), err.message, true); // "has loan history ... Block them instead."
  }
}

async function payFine(fineId) {
  try {
    const r = await api('/api/fines/' + fineId + '/pay', { method: 'POST' });
    await Promise.all([viewMember(viewedId), loadMembers(searchInput.value.trim())]);
    say(document.getElementById('detailMsg'), r.message + '.');
  } catch (err) {
    say(document.getElementById('detailMsg'), err.message, true);
  }
}

// ---------- add / edit form (hidden until "+ Add member" or "Edit") ----------
// Students need the 12-digit PRN (same rule as the CHECK constraint); faculty use employee IDs.
const typeSelect = document.getElementById('f_type');
const prnInput = document.getElementById('f_prn');
function updatePrnRule() {
  if (typeSelect.value === 'student') {
    prnInput.pattern = '20[0-9]{2}01070(00[1-9]|0[1-9][0-9]|1[0-9][0-9])';
    prnInput.title = 'PRN must look like 202401070086, last 3 digits 001-199';
    prnInput.placeholder = '202401070086';
    document.getElementById('prnHint').textContent =
      '12 digits: admission year + 01070 + roll number 001-199, e.g. 202401070086.';
  } else {
    prnInput.removeAttribute('pattern');
    prnInput.title = '';
    prnInput.placeholder = 'FAC-EN-117';
    document.getElementById('prnHint').textContent = 'Faculty: employee ID, e.g. FAC-EN-117.';
  }
}
typeSelect.addEventListener('change', updatePrnRule);

function openForm(m) {
  form.reset();
  clearErrors(form);
  if (m) fillForm(form, m);
  else form.elements.member_id.value = '';
  updatePrnRule();
  document.getElementById('formTitle').textContent = m ? 'Edit member: ' + m.name : 'Add member';
  detail.hidden = true;
  formCard.hidden = false;
  formCard.scrollIntoView();
  form.elements.name.focus();
}

document.getElementById('addBtn').addEventListener('click', () => openForm(null));
document.getElementById('cancelBtn').addEventListener('click', () => {
  formCard.hidden = true;
});

async function editMember(id) {
  openForm(members.find((x) => x.member_id === id) || (await api('/api/members/' + id)));
}

// Save = POST for a new member, PUT when editing (hidden member_id is filled).
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!checkForm(form)) return; // required / PRN pattern / phone pattern, shown under each field
  const data = formData(form);
  const id = data.member_id;
  delete data.member_id;
  try {
    if (id) await api('/api/members/' + id, { method: 'PUT', body: data });
    else await api('/api/members', { method: 'POST', body: data });
    formCard.hidden = true;
    say(listMsg, (id ? 'Saved changes to ' : 'Added member ') + data.name + '.');
    await loadMembers(searchInput.value.trim());
    listMsg.scrollIntoView();
  } catch (err) {
    showFormError(form, err.message, FIELD_RULES);
  }
});

loadMembers('');
