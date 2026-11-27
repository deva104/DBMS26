// books.js - search books (or one copy by Book ID), view a book with its copies,
// add / edit books and copies, categories.
const bookForm = document.getElementById('bookForm');
const copyForm = document.getElementById('copyForm');
const formCard = document.getElementById('formCard');
const detail = document.getElementById('detail');
const listMsg = document.getElementById('listMsg');
const searchInput = document.getElementById('search');
let books = [];
let copies = [];
let currentBook = null; // book shown in the detail box

// A server error message -> the form field it is about (shown under that field).
const BOOK_RULES = [
  [/keyword/i, 'keywords'], [/pages/i, 'pages'], [/description/i, 'description'], [/edition/i, 'edition'], [/language/i, 'language'],
  [/isbn/i, 'isbn'], [/title/i, 'title'], [/author/i, 'author'], [/year/i, 'pub_year'], [/categor/i, 'category_id'], [/publisher/i, 'publisher'],
];
const COPY_RULES = [[/Book ID|book_code/i, 'book_code'], [/shelf/i, 'shelf_location'], [/issue|status/i, 'status']];

// Call / WhatsApp / Email links for a copy that is out (row from /api/copies).
function borrowerLinks(c) {
  return contactLinks({ memberId: c.member_id, name: c.borrower, phone: c.phone, email: c.email, title: c.title, code: c.book_code, due: c.due_date, daysLate: c.days_late });
}
// "Overdue" instead of "Issued" when the copy is out and late
function copyStatus(c) {
  return statusBadge(c.days_late > 0 ? 'overdue' : c.status);
}

// ---------- search (its own box; never uses the add / edit form) ----------
async function search(q = '') {
  await Promise.all([loadBooks(q), showCopyMatch(q)]);
}

async function loadBooks(q) {
  books = await api('/api/books?q=' + encodeURIComponent(q));
  document.getElementById('listTitle').textContent = q ? `${books.length} found for "${q}"` : `All books (${books.length})`;
  document.getElementById('books').innerHTML = makeTable(
    books,
    [
      [(b) => twoLines(b.title), 'Title'],
      ['author', 'Author'],
      ['category', 'Category'],
      [(b) => {
        const text = `${b.available} of ${b.copies} available`;
        return Number(b.available) === 0 ? `<span class="late">${text}</span>` : text;
      }, 'Copies'],
    ],
    (b) =>
      `<button class="btn-small" onclick="viewBook(${b.book_id})">View</button> ` +
      `<button class="btn-small" onclick="editBook(${b.book_id})">Edit</button>`,
    q ? `No book matches "${q}".` : 'No books yet.'
  );
}

// A 4-digit search is also a Book ID: show that exact copy and who has it.
async function showCopyMatch(q) {
  const box = document.getElementById('copyMatch');
  if (!/^[0-9]{4}$/.test(q)) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  try {
    const c = await api('/api/copies/code/' + q);
    let html =
      `<div class="card-head"><h2>Copy ${esc(c.book_code)}</h2>` +
      `<button class="btn-small" onclick="viewBook(${c.book_id})">View book</button></div>` +
      '<dl class="facts">' +
      `<dt>Title</dt><dd>${esc(c.title)}</dd>` +
      `<dt>Author</dt><dd>${esc(c.author)}</dd>` +
      `<dt>Shelf</dt><dd>${esc(c.shelf_location || '-')}</dd>` +
      `<dt>Status</dt><dd>${copyStatus(c)}</dd>`;
    if (c.borrower) {
      html +=
        `<dt>With</dt><dd>${esc(c.borrower)} (PRN ${esc(c.prn)})</dd>` +
        `<dt>Due date</dt><dd>${indianDate(c.due_date)}</dd>` +
        `<dt>Days late</dt><dd>` +
        (c.days_late > 0 ? `<span class="late">${c.days_late} days, fine so far ${rs(c.days_late * 2)}</span>` : 'Not late') +
        '</dd></dl>' + borrowerLinks(c);
    } else {
      html += '</dl>';
    }
    box.innerHTML = html;
  } catch (err) {
    box.innerHTML = `<h2>Copy ${esc(q)}</h2><p class="empty">${esc(err.message)}.</p>`; // "No book with ID 1234"
  }
}

wireSearch(document.getElementById('searchForm'), searchInput, search);

// ---------- one book with its copies ----------
async function viewBook(bookId, scroll = true) {
  const [book, list] = await Promise.all([api('/api/books/' + bookId), api('/api/copies?book_id=' + bookId)]);
  currentBook = book;
  copies = list;
  const available = copies.filter((c) => c.status === 'available').length;
  document.getElementById('detailTitle').textContent = book.title;
  document.getElementById('detailMsg').textContent = '';
  document.getElementById('detailFacts').innerHTML =
    `<dt>Author</dt><dd>${esc(book.author)}</dd>` +
    `<dt>ISBN</dt><dd>${esc(book.isbn)}</dd>` +
    `<dt>Publisher</dt><dd>${esc(book.publisher || '-')}${book.pub_year ? ', ' + book.pub_year : ''}</dd>` +
    `<dt>Category</dt><dd>${esc(book.category)}</dd>` +
    `<dt>Copies</dt><dd>${available} of ${copies.length} available</dd>` +
    // from MongoDB book_details:
    `<dt>Edition</dt><dd>${esc(book.details.edition || '-')}${book.details.pages ? ', ' + book.details.pages + ' pages' : ''}${book.details.language ? ', ' + esc(book.details.language) : ''}</dd>` +
    `<dt>Rating</dt><dd>${ratingText(book.details.avg_rating, book.details.reviews.length)}</dd>`;
  document.getElementById('detailDescription').textContent = book.details.description || 'No description yet.';
  document.getElementById('detailKeywords').innerHTML = book.details.keywords.length
    ? 'Keywords: ' + book.details.keywords.map((k) => badge(k, 'grey')).join(' ')
    : '';
  showReviews(book.details);
  loadBookHistory(book.book_id);
  document.getElementById('copies').innerHTML = makeTable(
    copies,
    [
      [(c) => `<b>${esc(c.book_code)}</b>`, 'Book ID'],
      [(c) => esc(c.shelf_location || '-'), 'Shelf'],
      [copyStatus, 'Status'],
      [(c) => (c.borrower ? twoLines(c.borrower, 'Due ' + indianDate(c.due_date)) + borrowerLinks(c) : '-'), 'Borrower'],
    ],
    (c) =>
      `<button class="btn-small" onclick="editCopy(${c.copy_id})">Edit</button> ` +
      `<button class="btn-small btn-danger" onclick="deleteCopy(${c.copy_id})">Delete</button>`,
    'No copies yet. Press "+ Add copy".'
  );
  copyForm.hidden = true;
  formCard.hidden = true;
  detail.hidden = false;
  if (scroll) detail.scrollIntoView();
}

// ---------- reviews (embedded in MongoDB book_details) ----------
function showReviews(d) {
  document.getElementById('ratingText').textContent = 'Average: ' + ratingText(d.avg_rating, d.reviews.length);
  document.getElementById('reviews').innerHTML = makeTable(
    d.reviews,
    [
      ['name', 'Member'],
      [(r) => `<span class="nowrap">${r.rating} of 5</span>`, 'Rating'],
      [(r) => esc(r.comment || '-'), 'Comment'],
      [(r) => dateCell(r.date), 'Date'],
    ],
    null,
    'No reviews yet. Add the first one below.'
  );
}

const reviewForm = document.getElementById('reviewForm');
reviewForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearErrors(reviewForm);
  const data = formData(reviewForm);
  try {
    await api('/api/books/' + currentBook.book_id + '/reviews', {
      method: 'POST',
      body: { member_id: Number(data.member_id), rating: Number(data.rating), comment: data.comment },
    });
    reviewForm.reset();
    await viewBook(currentBook.book_id, false);
    say(reviewForm.querySelector('.form-msg'), 'Review saved.');
  } catch (err) {
    say(reviewForm.querySelector('.form-msg'), err.message, true);
  }
});

async function loadMemberOptions() {
  const members = await api('/api/members');
  document.getElementById('r_member').innerHTML = members
    .map((m) => `<option value="${m.member_id}">${esc(m.name)} (${esc(m.prn)})</option>`)
    .join('');
}

// ---------- history (MongoDB audit_log) ----------
async function loadBookHistory(bookId) {
  const box = document.getElementById('bookHistory');
  box.innerHTML = '<p class="empty">Loading...</p>';
  try {
    box.innerHTML = historyTable(await api('/api/audit?entity=book&entity_id=' + bookId));
  } catch (err) {
    box.innerHTML = '<p class="err">' + esc(err.message) + '</p>';
  }
}

document.getElementById('detailClose').addEventListener('click', () => {
  detail.hidden = true;
  currentBook = null;
});
document.getElementById('detailEdit').addEventListener('click', () => openBookForm(currentBook));
document.getElementById('detailDelete').addEventListener('click', async () => {
  if (!confirm(`Delete the book "${currentBook.title}"? This cannot be undone.`)) return;
  try {
    await api('/api/books/' + currentBook.book_id, { method: 'DELETE' });
    detail.hidden = true;
    say(listMsg, 'Book deleted.');
    await Promise.all([loadBooks(searchInput.value.trim()), loadCategories()]);
  } catch (err) {
    say(document.getElementById('detailMsg'), err.message, true); // "This book still has copies..."
  }
});

// ---------- add / edit a copy ----------
async function openCopyForm(copy) {
  copyForm.reset();
  clearErrors(copyForm);
  copyForm.elements.copy_id.value = '';
  if (copy) {
    fillForm(copyForm, copy);
  } else {
    try {
      const r = await api('/api/copies/next-code'); // next free 4-digit Book ID
      copyForm.elements.book_code.value = r.next_code;
    } catch (err) {
      // leave it empty; the librarian can type one
    }
  }
  document.getElementById('copyFormTitle').textContent = copy ? 'Edit copy ' + copy.book_code : 'Add copy';
  copyForm.hidden = false;
  copyForm.scrollIntoView();
  copyForm.elements.shelf_location.focus();
}
document.getElementById('addCopyBtn').addEventListener('click', () => openCopyForm(null));
document.getElementById('copyCancel').addEventListener('click', () => {
  copyForm.hidden = true;
});

function editCopy(id) {
  openCopyForm(copies.find((c) => c.copy_id === id));
}

copyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!checkForm(copyForm)) return;
  const data = formData(copyForm);
  const id = data.copy_id;
  delete data.copy_id;
  data.book_id = currentBook.book_id;
  try {
    if (id) await api('/api/copies/' + id, { method: 'PUT', body: data });
    else await api('/api/copies', { method: 'POST', body: data });
    await Promise.all([viewBook(currentBook.book_id), loadBooks(searchInput.value.trim())]);
    say(document.getElementById('detailMsg'), (id ? 'Saved copy ' : 'Added copy ') + data.book_code + '.');
  } catch (err) {
    showFormError(copyForm, err.message, COPY_RULES);
  }
});

async function deleteCopy(id) {
  const copy = copies.find((c) => c.copy_id === id);
  if (!confirm('Delete copy ' + copy.book_code + '? This cannot be undone.')) return;
  try {
    await api('/api/copies/' + id, { method: 'DELETE' });
    await Promise.all([viewBook(currentBook.book_id), loadBooks(searchInput.value.trim())]);
    say(document.getElementById('detailMsg'), 'Copy ' + copy.book_code + ' deleted.');
  } catch (err) {
    say(document.getElementById('detailMsg'), err.message, true); // "has loan history... Mark it as lost instead."
  }
}

// ---------- add / edit a book (hidden until "+ Add book" or "Edit") ----------
function openBookForm(book) {
  bookForm.reset();
  clearErrors(bookForm);
  // the details (description, keywords, ...) come from MongoDB, inside book.details
  if (book) fillForm(bookForm, { ...book, ...(book.details || {}), keywords: ((book.details || {}).keywords || []).join(', ') });
  else bookForm.elements.book_id.value = '';
  document.getElementById('formTitle').textContent = book ? 'Edit book: ' + book.title : 'Add book';
  detail.hidden = true;
  formCard.hidden = false;
  formCard.scrollIntoView();
  bookForm.elements.title.focus();
}
document.getElementById('addBtn').addEventListener('click', () => openBookForm(null));
document.getElementById('cancelBtn').addEventListener('click', () => {
  formCard.hidden = true;
});

async function editBook(id) {
  openBookForm(await api('/api/books/' + id)); // full book incl. its MongoDB details
}

bookForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!checkForm(bookForm)) return;
  const data = formData(bookForm);
  const id = data.book_id;
  delete data.book_id;
  try {
    if (id) await api('/api/books/' + id, { method: 'PUT', body: data });
    else await api('/api/books', { method: 'POST', body: data });
    formCard.hidden = true;
    say(listMsg, (id ? 'Saved changes to "' : 'Added "') + data.title + '".');
    await Promise.all([loadBooks(searchInput.value.trim()), loadCategories()]);
    listMsg.scrollIntoView();
  } catch (err) {
    showFormError(bookForm, err.message, BOOK_RULES);
  }
});

// ---------- categories ----------
// Delete is only offered for categories with 0 books (FK RESTRICT would block it anyway).
const catForm = document.getElementById('catForm');
const catMsg = catForm.querySelector('.form-msg');

async function loadCategories() {
  const cats = await api('/api/categories');
  document.getElementById('b_cat').innerHTML = cats
    .map((c) => `<option value="${c.category_id}">${esc(c.name)}</option>`)
    .join('');
  document.getElementById('cats').innerHTML = makeTable(
    cats,
    [['name', 'Name'], [(c) => String(c.books), 'Books']],
    (c) =>
      `<button class="btn-small" onclick="renameCategory(${c.category_id})">Rename</button>` +
      (c.books === 0 ? ` <button class="btn-small btn-danger" onclick="deleteCategory(${c.category_id})">Delete</button>` : ''),
    'No categories yet.'
  );
}

catForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!checkForm(catForm)) return;
  try {
    const name = formData(catForm).name;
    await api('/api/categories', { method: 'POST', body: { name: name } });
    catForm.reset();
    await loadCategories();
    say(catMsg, 'Category "' + name + '" added.');
  } catch (err) {
    setFieldError(catForm.elements.name, err.message); // e.g. "already exists"
  }
});

async function renameCategory(id) {
  const current = document.querySelector(`#b_cat option[value="${id}"]`).textContent;
  const name = prompt('New name for the category "' + current + '"', current);
  if (!name || name.trim() === current) return;
  try {
    await api('/api/categories/' + id, { method: 'PUT', body: { name: name.trim() } });
    await Promise.all([loadCategories(), loadBooks(searchInput.value.trim())]);
    say(catMsg, 'Category renamed.');
  } catch (err) {
    say(catMsg, err.message, true);
  }
}

async function deleteCategory(id) {
  if (!confirm('Delete this category?')) return;
  try {
    await api('/api/categories/' + id, { method: 'DELETE' });
    await loadCategories();
    say(catMsg, 'Category deleted.');
  } catch (err) {
    say(catMsg, err.message, true); // "still has books"
  }
}

loadCategories();
loadMemberOptions();
search('');
