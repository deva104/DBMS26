// scan.js - the Issue / Return page.
// ISSUE : step 1 member card (Web NFC tap or typed UID) -> POST /api/scan {uid, device_id}
//         step 2 Book ID within 60 s                      -> POST /api/scan {book_code, device_id, mode: 'issue'}
// RETURN: Book ID only                                    -> POST /api/scan {book_code, device_id, mode: 'return'}
// CHECK : GET /api/copies/code/:code (read only - nothing is logged or changed)
// The 60-second rule is checked by the SERVER from MongoDB scan_events; the countdown here only shows it.

const $ = (id) => document.getElementById(id);
const WINDOW_SECONDS = 60;

// localStorage can be blocked (private mode) - then we simply do not remember.
function remember(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch (err) {
    return null;
  }
}

// A random id for this phone / PC. The server only issues a book to a card
// that was tapped on the SAME device in the last 60 seconds.
let deviceId = remember('device_id');
if (!deviceId) {
  deviceId = 'dev-' + Math.random().toString(16).slice(2, 10);
  remember('device_id', deviceId);
}
$('deviceId').textContent = deviceId;

let mode = remember('scan_mode') === 'return' ? 'return' : 'issue';
let member = null; // member whose card was accepted; step 2 is open for them
let deadline = 0; // time (ms) when the 60 s window ends
let timer = null;

// Every scan goes through here. body = {uid} for a card or {book_code, mode} for a Book ID.
async function sendScan(body) {
  body.device_id = deviceId;
  try {
    return await api('/api/scan', { method: 'POST', body: body });
  } finally {
    loadRecent(); // the list below comes from scan_events (MongoDB), so refresh it after every scan
  }
}

// ---------- mode: Issue a book / Return a book ----------
function setMode(newMode, focus) {
  mode = newMode;
  remember('scan_mode', newMode);
  $('modeIssue').classList.toggle('on', mode === 'issue');
  $('modeReturn').classList.toggle('on', mode === 'return');
  $('modeIssue').setAttribute('aria-pressed', mode === 'issue');
  $('modeReturn').setAttribute('aria-pressed', mode === 'return');
  $('issuePanel').hidden = mode !== 'issue';
  $('returnPanel').hidden = mode !== 'return';
  $('result').hidden = true;
  resetIssue();
  if (focus && mode === 'return') $('returnCode').focus();
}
$('modeIssue').addEventListener('click', () => setMode('issue', true));
$('modeReturn').addEventListener('click', () => setMode('return', true));

// ---------- result box ----------
function showResult(colour, headline, more) {
  const box = $('result');
  box.className = 'result ' + colour;
  box.innerHTML = '<b>' + esc(headline) + '</b>' + (more ? '<span class="more">' + esc(more) + '</span>' : '');
  box.hidden = false;
}

// ---------- ISSUE step 1: member card ----------
function memberHtml(r) {
  if (!r.member) {
    return (
      '<div class="member no"><div class="name">Unknown card</div>' +
      'Card ' + esc(r.scanned_code) + ' is not registered to any member. ' +
      'Check the UID, or give this card to a member on the Members page.</div>'
    );
  }
  const m = r.member;
  const ok = r.action === 'member_ready';
  const fines = Number(m.unpaid_fines) > 0 ? '<span class="late">' + rs(m.unpaid_fines) + '</span>' : 'None';
  return (
    `<div class="member ${ok ? 'yes' : 'no'}">` +
    `<div class="name">${esc(m.name)}</div>` +
    '<dl class="facts">' +
    `<dt>PRN</dt><dd>${esc(m.prn)}</dd>` +
    `<dt>Department</dt><dd>${esc(m.department)}, ${m.member_type === 'faculty' ? 'Faculty' : 'Student'}</dd>` +
    `<dt>Books out</dt><dd>${m.books_out} of ${m.max_books}</dd>` +
    `<dt>Unpaid fines</dt><dd>${fines}</dd>` +
    '</dl>' +
    (ok
      ? '<div class="verdict ok">OK - can borrow. Now enter the Book ID in step 2.</div>'
      : `<div class="verdict err">Cannot borrow: ${esc(r.reason)}</div>`) +
    '</div>'
  );
}

async function cardRead(uid) {
  if (mode !== 'issue') setMode('issue'); // a member card always means "issue"
  resetIssue();
  $('memberBox').innerHTML = '<p class="small">Checking card ' + esc(uid) + ' ...</p>';
  try {
    const r = await sendScan({ uid: uid });
    $('memberBox').innerHTML = memberHtml(r);
    if (r.action === 'member_ready') openStep2(r.member);
  } catch (err) {
    $('memberBox').innerHTML = '<div class="member no">' + esc(err.message) + '</div>';
  }
}

// typed card UID (works on every browser)
$('cardForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const uid = $('uidInput').value.trim();
  if (!uid) {
    setFieldError($('uidInput'), 'Type the card UID, for example 04:AA:00:01');
    return;
  }
  clearErrors($('cardForm'));
  $('uidInput').value = '';
  cardRead(uid);
});

// ---------- ISSUE step 2: Book ID within 60 s ----------
function openStep2(m) {
  member = m;
  $('cardArea').hidden = true; // keep step 2 on the screen of a phone
  $('step2').classList.remove('off');
  $('issueCode').disabled = false;
  $('issueBtn').disabled = false;
  $('issueCode').value = '';
  $('issueCode').focus();
  $('nextRow').hidden = false;
  deadline = Date.now() + WINDOW_SECONDS * 1000;
  clearInterval(timer);
  timer = setInterval(tick, 1000);
  tick();
}

function tick() {
  const left = Math.ceil((deadline - Date.now()) / 1000);
  if (left <= 0) {
    resetIssue();
    showResult('', 'Time is up', 'The 60 seconds are over. Scan the member card again.');
    return;
  }
  $('countdown').textContent = `Enter within ${WINDOW_SECONDS} s (${left} s left)`;
  $('countdown').className = 'countdown ' + (left <= 10 ? 'err' : 'ok');
}

// back to "step 1, no card yet"
function resetIssue() {
  member = null;
  clearInterval(timer);
  $('cardArea').hidden = false;
  $('memberBox').innerHTML = '';
  $('step2').classList.add('off');
  $('issueCode').value = '';
  $('issueCode').disabled = true;
  $('issueBtn').disabled = true;
  $('countdown').textContent = 'Scan a member card first.';
  $('countdown').className = 'countdown small';
  $('nextRow').hidden = true;
}

$('nextBtn').addEventListener('click', () => {
  resetIssue();
  $('result').hidden = true;
  window.scrollTo(0, 0);
});

$('issueForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('issueCode').value.trim();
  if (!/^[0-9]{4}$/.test(code)) {
    setFieldError($('issueCode'), 'Book ID must be exactly 4 digits, like 1022');
    return;
  }
  clearErrors($('issueForm'));
  $('issueCode').value = '';
  try {
    const r = await sendScan({ book_code: code, mode: 'issue' });
    if (r.action === 'issue') {
      member = r.member;
      $('memberBox').innerHTML = memberHtml({ action: 'member_ready', member: r.member }); // books out +1
      showResult(
        'green',
        `Issued: ${r.book.title} (Book ID ${r.book.book_code}) to ${r.member.name}. Due ${indianDate(r.due_date)}.`,
        `Another book for ${r.member.name}? Enter the next Book ID. Otherwise press Next member.`
      );
    } else if (/Scan the member card first/.test(r.message)) {
      resetIssue(); // the server's 60 s window is over
      showResult('red', 'Scan the member card again', r.message);
    } else {
      showResult('red', r.action === 'unregistered' ? 'Book not found' : 'Not issued', r.message);
    }
  } catch (err) {
    showResult('red', 'Not issued', err.message);
  }
  if (member) $('issueCode').focus();
});

// ---------- RETURN ----------
$('returnForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('returnCode').value.trim();
  if (!/^[0-9]{4}$/.test(code)) {
    setFieldError($('returnCode'), 'Book ID must be exactly 4 digits, like 1022');
    return;
  }
  clearErrors($('returnForm'));
  $('returnCode').value = '';
  try {
    const r = await sendScan({ book_code: code, mode: 'return' });
    if (r.action === 'return') {
      const headline = `Returned: ${r.book.title} (Book ID ${r.book.book_code}) from ${r.member.name}.`;
      if (r.fine) showResult('amber', headline, `Returned ${r.fine.days_late} days late. Fine ${rs(r.fine.amount)} added.`);
      else showResult('green', headline, 'On time. No fine.');
    } else {
      showResult('red', r.action === 'unregistered' ? 'Book not found' : 'Not returned', r.message);
    }
  } catch (err) {
    showResult('red', 'Not returned', err.message);
  }
  $('returnCode').focus();
});

// ---------- CHECK a book (read only) ----------
$('checkForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('checkCode').value.trim();
  const out = $('checkResult');
  if (!/^[0-9]{4}$/.test(code)) {
    setFieldError($('checkCode'), 'Book ID must be exactly 4 digits, like 1015');
    return;
  }
  clearErrors($('checkForm'));
  try {
    const c = await api('/api/copies/code/' + code);
    const late = c.days_late > 0;
    let html =
      `<div class="member"><div class="name">${esc(c.title)}</div><dl class="facts">` +
      `<dt>Book ID</dt><dd>${esc(c.book_code)}</dd>` +
      `<dt>Author</dt><dd>${esc(c.author)}</dd>` +
      `<dt>Shelf</dt><dd>${esc(c.shelf_location || '-')}</dd>` +
      `<dt>Status</dt><dd>${statusBadge(late ? 'overdue' : c.status)}</dd>`;
    if (c.borrower) {
      html +=
        `<dt>With</dt><dd>${esc(c.borrower)} (PRN ${esc(c.prn)})</dd>` +
        `<dt>Due date</dt><dd>${indianDate(c.due_date)}` +
        (late ? ` <span class="late">${c.days_late} days late, fine so far ${rs(c.days_late * 2)}</span>` : '') +
        '</dd></dl>' + contactLinks({ memberId: c.member_id, name: c.borrower, phone: c.phone, email: c.email, title: c.title, code: c.book_code, due: c.due_date, daysLate: c.days_late });
    } else {
      html += '</dl>';
    }
    out.innerHTML = html + '</div>';
  } catch (err) {
    out.innerHTML = '<p class="note err">' + esc(err.message) + '</p>'; // "No book with ID 1234"
  }
});

// ---------- recent scans of THIS device (from MongoDB scan_events, survives a reload) ----------
function scannedWhat(r) {
  if (r.member_name) return twoLines(r.member_name, 'Card ' + r.scanned_code);
  if (r.book_title) return twoLines(r.book_title, 'Book ID ' + r.scanned_code);
  return twoLines(r.scanned_code, r.scan_type === 'member' || r.scanned_code.includes(':') ? 'Unknown card' : 'Unknown Book ID');
}

async function loadRecent() {
  try {
    const rows = await api('/api/scans/recent?device_id=' + encodeURIComponent(deviceId) + '&limit=5');
    $('history').innerHTML = makeTable(
      rows,
      [
        [(r) => esc(shortTime(r.scanned_at)), 'Time'],
        [scannedWhat, 'Scanned'],
        [(r) => actionBadge(r.action, r.message), 'Result'],
      ],
      null,
      'No scans from this device yet.'
    );
  } catch (err) {
    $('history').innerHTML = '<p class="err">Could not load recent scans: ' + esc(err.message) + '</p>';
  }
}

// card UID suggestions for the typed field (name shown next to each UID)
async function loadCardList() {
  try {
    const members = await api('/api/members');
    $('uidList').innerHTML = members
      .filter((m) => m.rfid_uid)
      .map((m) => '<option value="' + esc(m.rfid_uid) + '">' + esc(m.name) + '</option>')
      .join('');
  } catch (err) {
    // suggestions are optional
  }
}

// ---------- Web NFC card tap (Chrome on Android, HTTPS only) ----------
const nfcBtn = $('nfcBtn');
const nfcStatus = $('nfcStatus');
const hasNfc = 'NDEFReader' in window;
let lastUid = '';
let lastTime = 0;

if (!hasNfc) {
  nfcBtn.disabled = true;
  nfcStatus.textContent = 'This browser cannot read NFC cards (needs Chrome on an Android phone). Type the card UID below.';
}

async function startNfc() {
  const reader = new NDEFReader();
  await reader.scan(); // the first time Chrome asks for permission (needs a button tap)
  nfcBtn.hidden = true;
  nfcStatus.className = 'note ok';
  nfcStatus.textContent = 'NFC is on. Hold the member card against the back of the phone.';
  reader.onreading = (event) => {
    const uid = event.serialNumber; // e.g. "04:04:4a:e2:1c:15:91"
    if (!uid) return;
    // a card held near the phone is often read twice - ignore the same card for 3 s
    if (uid === lastUid && Date.now() - lastTime < 3000) return;
    lastUid = uid;
    lastTime = Date.now();
    cardRead(uid);
  };
  reader.onreadingerror = () => {
    nfcStatus.textContent = 'Could not read that card. Hold it still against the phone and try again.';
  };
}

nfcBtn.addEventListener('click', () => {
  startNfc().catch((err) => {
    nfcStatus.className = 'hint err';
    nfcStatus.textContent = 'NFC error: ' + err.message + ' (is NFC switched on in the phone settings?)';
  });
});

// NFC permission already given earlier -> start reading at once, no tap needed after a reload
if (hasNfc && navigator.permissions) {
  navigator.permissions
    .query({ name: 'nfc' })
    .then((p) => {
      if (p.state === 'granted') return startNfc();
    })
    .catch(() => {});
}

setMode(mode, false);
loadRecent();
loadCardList();
