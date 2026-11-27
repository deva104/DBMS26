// books.js - search books (or one copy by Book ID), copies of a book, add / edit books, categories.
const bookForm = document.getElementById('bookForm');
const copyForm = document.getElementById('copyForm');
const listMsg = document.getElementById('listMsg');
const searchInput = document.getElementById('search');
let books = [];
let copies = [];
let currentBook = null; // book whose copies are shown

// Contact links for a copy that is out (row from /api/copies).
function borrowerLinks(c) {
  return contactLinks({ name: c.borrower, phone: c.phone, email: c.email, title: c.title, code: c.book_code, due: c.due_date, daysLate: c.days_late });
}

// ---------- search (its own box; never uses the add / edit form) ----------
async function search(q = '') {
  await Promise.all([loadBooks(q), showCopyMatch(q)]);
}

async function loadBooks(q) {
  books = await api('/api/books?q=' + encodeURIComponent(q));
  const n = books.length + (books.length === 1 ? ' title' : ' titles');
  document.getElementById('searchInfo').textContent = q ? `${n} found for "${q}"` : n;
  document.getElementById('books').innerHTML = makeTable(
    books,
    [
      ['book_id', 'ID'], ['isbn', 'ISBN'], ['title', 'Title'], ['author', 'Author'], ['category', 'Category'],
      ['pub_year', 'Year'], ['copies', 'Copies'], ['available', 'Available'],
    ],
    (b) =>
      `<button onclick="showCopies(${b.book_id})">Copies</button> ` +
      `<button onclick="editBook(${b.book_id})">Edit</button> ` +
      `<button onclick="deleteBook(${b.book_id})">Delete</button>`
  );
}

// A 4-digit search is also a Book ID: show that exact copy and who has it.
async function showCopyMatch(q) {
  const box = document.getElementById('copyMatch');
  if (!/^[0-9]{4}$/.test(q)) {
    box.innerHTML = '';
    return;
  }
  try {
    const c = await api('/api/copies/code/' + q);
    let html =
      `<div class="box"><b>Book ID ${esc(c.book_code)}</b>: "${esc(c.title)}" by ${esc(c.author)}<br>` +
      `Shelf ${esc(c.shelf_location || '?')}, status <b>${esc(c.status)}</b>`;
    if (c.status === 'issued' && c.borrower) {
      html +=
        `<br>With <b>${esc(c.borrower)}</b> (PRN ${esc(c.prn)}), due ${indianDate(c.due_date)}` +
        (c.days_late > 0 ? ` - <span class="late">${c.days_late} days late, fine so far Rs ${c.days_late * 2}</span>` : '') +
        `<br>${borrowerLinks(c)}`;
    }
    box.innerHTML = html + '</div>';
  } catch (err) {
    box.innerHTML = `<p class="small">${esc(err.message)}</p>`; // "No book with ID 1234"
  }
}

wireSearch(document.getElementById('searchForm'), searchInput, search);
document.getElementById('showAll').addEventListener('click', () => {
  searchInput.value = '';
  search('');
});

// ---------- copies of one book ----------
async function showCopies(bookId) {
  currentBook = books.find((b) => b.book_id === bookId);
  copies = await api('/api/copies?book_id=' + bookId);
  document.getElementById('copiesSection').style.display = '';
  document.getElementById('copiesTitle').textContent = 'Copies of "' + currentBook.title + '"';
  document.getElementById('copies').innerHTML = makeTable(
    copies,
    [
      ['book_code', 'Book ID'], ['shelf_location', 'Shelf'], ['status', 'Status'],
      ['borrower', 'Borrower'], ['prn', 'PRN'], ['due_date', 'Due'], ['days_late', 'Days late'],
    ],
    (c) =>
      `<button onclick="editCopy(${c.copy_id})">Edit</button> <button onclick="deleteCopy(${c.copy_id})">Delete</button> ` +
      borrowerLinks(c)
  );
  await clearCopyForm();
  document.getElementById('copiesSection').scrollIntoView();
}

copyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = formData(copyForm);
  const id = data.copy_id;
  delete data.copy_id;
  data.book_id = currentBook.book_id;
  try {
    if (id) await api('/api/copies/' + id, { method: 'PUT', body: data });
    else await api('/api/copies', { method: 'POST', body: data });
    await showCopies(currentBook.book_id);
    await loadBooks(searchInput.value.trim());
    say(document.getElementById('copyMsg'), (id ? 'Copy updated' : 'Copy added') + ' (Book ID ' + data.book_code + ').');
  } catch (err) {
    say(document.getElementById('copyMsg'), err.message, true);
  }
});

// Empty "Add copy" form, with the next free Book ID already filled in.
async function clearCopyForm() {
  copyForm.reset();
  copyForm.elements.copy_id.value = '';
  document.getElementById('copyFormTitle').textContent = 'Add copy';
  document.getElementById('copyMsg').textContent = '';
  try {
    const r = await api('/api/copies/next-code');
    copyForm.elements.book_code.value = r.next_code;
  } catch (err) {
    // leave it empty; the librarian can type one
  }
}
document.getElementById('copyClear').addEventListener('click', clearCopyForm);

function editCopy(id) {
  const copy = copies.find((c) => c.copy_id === id);
  fillForm(copyForm, copy);
  document.getElementById('copyFormTitle').textContent = 'Edit copy with Book ID ' + copy.book_code;
  copyForm.scrollIntoView();
}

async function deleteCopy(id) {
  if (!confirm('Delete copy #' + id + '?')) return;
  try {
    await api('/api/copies/' + id, { method: 'DELETE' });
    await showCopies(currentBook.book_id);
    await loadBooks(searchInput.value.trim());
    say(document.getElementById('copyMsg'), 'Copy deleted.');
  } catch (err) {
    say(document.getElementById('copyMsg'), err.message, true); // e.g. "has loan history"
  }
}

// ---------- add / edit book ----------
bookForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = formData(bookForm);
  const id = data.book_id;
  delete data.book_id;
  try {
    if (id) await api('/api/books/' + id, { method: 'PUT', body: data });
    else await api('/api/books', { method: 'POST', body: data });
    say(document.getElementById('bookMsg'), id ? 'Book updated.' : 'Book added.');
    clearBookForm();
    await Promise.all([loadBooks(searchInput.value.trim()), loadCategories()]);
  } catch (err) {
    say(document.getElementById('bookMsg'), err.message, true);
  }
});

function clearBookForm() {
  bookForm.reset();
  bookForm.elements.book_id.value = '';
  document.getElementById('bookFormTitle').textContent = 'New book';
}
document.getElementById('bookClear').addEventListener('click', clearBookForm);

function editBook(id) {
  fillForm(bookForm, books.find((b) => b.book_id === id));
  document.getElementById('bookFormTitle').textContent = 'Editing book #' + id;
  bookForm.scrollIntoView();
}

async function deleteBook(id) {
  if (!confirm('Delete book #' + id + '?')) return;
  try {
    await api('/api/books/' + id, { method: 'DELETE' });
    say(listMsg, 'Book deleted.');
    await Promise.all([loadBooks(searchInput.value.trim()), loadCategories()]);
  } catch (err) {
    say(listMsg, err.message, true); // e.g. "still has copies"
  }
}

// ---------- categories ----------
// Delete is only offered for categories with 0 books (FK RESTRICT would block it anyway).
async function loadCategories() {
  const cats = await api('/api/categories');
  document.getElementById('catSelect').innerHTML = cats
    .map((c) => `<option value="${c.category_id}">${esc(c.name)}</option>`)
    .join('');
  document.getElementById('cats').innerHTML = makeTable(
    cats,
    [['category_id', 'ID'], ['name', 'Name'], ['books', 'Books']],
    (c) =>
      `<button onclick="renameCategory(${c.category_id})">Rename</button>` +
      (c.books === 0 ? ` <button onclick="deleteCategory(${c.category_id})">Delete</button>` : '')
  );
}

document.getElementById('catForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = document.getElementById('catMsg');
  try {
    await api('/api/categories', { method: 'POST', body: formData(e.target) });
    e.target.reset();
    say(msg, 'Category added.');
    await loadCategories();
  } catch (err) {
    say(msg, err.message, true);
  }
});

async function renameCategory(id) {
  const name = prompt('New name for category #' + id);
  if (!name) return;
  try {
    await api('/api/categories/' + id, { method: 'PUT', body: { name: name } });
    await Promise.all([loadCategories(), loadBooks(searchInput.value.trim())]);
  } catch (err) {
    say(document.getElementById('catMsg'), err.message, true);
  }
}

async function deleteCategory(id) {
  if (!confirm('Delete category #' + id + '?')) return;
  try {
    await api('/api/categories/' + id, { method: 'DELETE' });
    say(document.getElementById('catMsg'), 'Category deleted.');
    await loadCategories();
  } catch (err) {
    say(document.getElementById('catMsg'), err.message, true); // "still has books"
  }
}

loadCategories();
search('');
