// scan.js - scan desk page.
// Step 1: a member card UID comes from Web NFC (or is typed)  -> POST /api/scan {uid, device_id}
// Step 2: the librarian types the 4-digit Book ID              -> POST /api/scan {book_code, device_id}

// A random id for this phone / PC, remembered in localStorage. The server uses it
// to match "card tap" and "Book ID" made on the SAME device within 60 seconds.
let deviceId = localStorage.getItem('device_id');
if (!deviceId) {
  deviceId = 'dev-' + Math.random().toString(16).slice(2, 10);
  localStorage.setItem('device_id', deviceId);
}
document.getElementById('deviceId').textContent = deviceId;

const resultBox = document.getElementById('result');
const windowMsg = document.getElementById('windowMsg');
const codeInput = document.getElementById('codeInput');
const uidInput = document.getElementById('uidInput');
const COLOURS = { member_ready: 'green', issue: 'green', return: 'green', info: 'grey', rejected: 'red', unregistered: 'red' };
let windowTimer = null;

// The ONE function every scan goes through - NFC card taps, typed card UIDs and Book IDs.
// body is {uid: ...} for a card or {book_code: ...} for a Book ID
async function sendScan(body) {
  const shown = body.uid || body.book_code;
  resultBox.className = 'msg grey';
  resultBox.textContent = 'Checking ' + shown + ' ...';
  try {
    body.device_id = deviceId;
    const r = await api('/api/scan', { method: 'POST', body: body });
    resultBox.className = 'msg ' + (COLOURS[r.action] || 'grey');
    resultBox.innerHTML = '<b>' + esc(r.action.replace('_', ' ').toUpperCase()) + '</b><br>' + esc(r.message);
    afterResult(r);
  } catch (err) {
    resultBox.className = 'msg red';
    resultBox.textContent = 'Error: ' + err.message;
  }
  await loadRecent(); // refresh "Last 5 scans" from the database after every scan
}

// "Last 5 scans" of THIS device, read from scan_logs (GET /api/scans/recent).
// Because it comes from the database it survives a page reload.
async function loadRecent() {
  const box = document.getElementById('history');
  try {
    const rows = await api('/api/scans/recent?device_id=' + encodeURIComponent(deviceId) + '&limit=5');
    for (const r of rows) r.when = indianDate(r.scanned_at).slice(0, 5) + ' ' + String(r.scanned_at).slice(11, 19);
    box.innerHTML = rows.length
      ? makeTable(rows, [['when', 'Time'], ['scanned_code', 'Card / Book ID'], ['action', 'Result'], ['message', 'Message']])
      : '<p class="small">No scans from this device yet.</p>';
  } catch (err) {
    box.innerHTML = '<p class="err">Could not load recent scans: ' + esc(err.message) + '</p>';
  }
}
loadRecent();

// After a card is accepted, the next Book ID within 60 s is issued to that member.
function afterResult(r) {
  if (r.action === 'member_ready') {
    windowMsg.textContent = ' - Enter Book ID within 60 s for ' + r.member.name;
    codeInput.focus();
    clearTimeout(windowTimer);
    windowTimer = setTimeout(() => {
      windowMsg.textContent = ' - 60 s are over, tap the card again to issue.';
    }, 60000);
  } else if (r.action === 'rejected' && r.member && !r.book) {
    // a rejected card closes the window (the server checks the latest card on this device)
    clearTimeout(windowTimer);
    windowMsg.textContent = '';
  }
}


// ---------- Step 1: typed card UID (works on any browser) ----------
document.getElementById('cardForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const uid = uidInput.value.trim();
  if (uid) sendScan({ uid: uid });
  uidInput.value = '';
});

// ---------- Step 2: typed 4-digit Book ID ----------
document.getElementById('bookForm').addEventListener('submit', (e) => {
  e.preventDefault(); // the browser already checked pattern="[0-9]{4}"
  sendScan({ book_code: codeInput.value.trim() });
  codeInput.value = '';
  codeInput.focus();
});

// Suggestions: member card UIDs, and Book IDs with their titles.
async function loadSuggestions() {
  try {
    const [members, copies] = await Promise.all([api('/api/members'), api('/api/copies')]);
    document.getElementById('uidList').innerHTML = members
      .filter((m) => m.rfid_uid)
      .map((m) => '<option value="' + esc(m.rfid_uid) + '">' + esc(m.name) + '</option>')
      .join('');
    document.getElementById('codeList').innerHTML = copies
      .map((c) => '<option value="' + esc(c.book_code) + '">' + esc(c.title) + ' (' + c.status + ')</option>')
      .join('');
  } catch (err) {
    // suggestions are optional
  }
}
loadSuggestions();

// ---------- Step 1: Web NFC card tap (Chrome on Android, HTTPS only) ----------
const nfcBtn = document.getElementById('nfcBtn');
const nfcStatus = document.getElementById('nfcStatus');
const nfcSupported = 'NDEFReader' in window;
if (!nfcSupported) {
  nfcStatus.textContent = 'Web NFC is not supported here (it needs Chrome on Android over HTTPS). Type the card UID instead.';
}

let lastUid = '';
let lastTime = 0;

nfcBtn.addEventListener('click', async () => {
  if (!nfcSupported) {
    resultBox.className = 'msg red';
    resultBox.textContent = 'Web NFC is not supported on this browser/device. Use Chrome on an Android phone, or type the card UID.';
    return;
  }
  try {
    const reader = new NDEFReader();
    await reader.scan(); // Chrome asks for NFC permission the first time (needs a button tap)
    nfcBtn.disabled = true;
    nfcStatus.textContent = 'NFC is on. Hold a member card against the back of the phone.';

    reader.onreading = (event) => {
      const uid = event.serialNumber; // e.g. "04:04:4a:e2:1c:15:91"
      if (!uid) {
        nfcStatus.textContent = 'This card has no serial number.';
        return;
      }
      // the same card is often read twice while it is held near the phone - ignore repeats for 3 s
      if (uid === lastUid && Date.now() - lastTime < 3000) return;
      lastUid = uid;
      lastTime = Date.now();
      sendScan({ uid: uid });
    };
    reader.onreadingerror = () => {
      nfcStatus.textContent = 'Could not read that card. Try again (the card may need to be NDEF formatted).';
    };
  } catch (err) {
    nfcStatus.textContent = 'NFC error: ' + err.message + ' (is NFC switched on in phone settings?)';
  }
});
