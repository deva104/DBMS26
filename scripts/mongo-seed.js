// npm run mongo:seed   (run AFTER npm run db:setup - it uses the MySQL ids)
// Fills the 3 MongoDB collections with sample documents that match the MySQL seed:
//   book_details  all 18 books (book_id 1-18), reviews written by real member ids
//   scan_events   31 desk scans over the last 7 days (the old scan_logs rows)
//   audit_log     history entries for members, books, copies, fines + reminders
// Names and titles are read from MySQL, so both databases always agree.
const { pool } = require('../src/db');
const { connectMongo, closeMongo } = require('../src/mongo');

// ---------- dates (Indian time) ----------
const todayIst = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10); // yyyy-mm-dd in IST
function istDate(daysAgo, time) {
  const day = new Date(todayIst + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() - daysAgo);
  return new Date(day.toISOString().slice(0, 10) + 'T' + time + '+05:30');
}
const ddmmyyyy = (d) => new Date(d.getTime() + 330 * 60 * 1000).toISOString().slice(0, 10).split('-').reverse().join('-');

// ---------- book_details: [book_id, edition, pages, description, keywords] ----------
const DETAILS = [
  [1, '7th', 1376, 'Standard text on database design: the relational model, SQL, ER modelling, normalization, indexing, query processing, transactions and recovery.', ['dbms', 'sql', 'normalization', 'transactions', 'er model', 'indexing']],
  [2, '10th', 976, 'Processes, threads, CPU scheduling, synchronization, deadlocks, memory management, file systems and protection, with Linux and Windows examples.', ['operating systems', 'scheduling', 'deadlocks', 'memory', 'threads']],
  [3, '3rd', 1312, 'Design and analysis of algorithms: sorting, graph algorithms, dynamic programming, greedy methods and NP-completeness, with pseudocode and proofs.', ['algorithms', 'sorting', 'graphs', 'dynamic programming', 'complexity']],
  [4, '5th', 960, 'Computer networks layer by layer: physical, data link, MAC, network (IP, routing), transport (TCP, UDP), application layer and network security.', ['networks', 'tcp/ip', 'routing', 'osi model', 'security']],
  [5, '17th', 520, 'Beginner friendly C programming: data types, control flow, functions, pointers, arrays, strings, structures and file handling with many exercises.', ['c programming', 'pointers', 'beginner', 'exercises']],
  [6, '2nd', 560, 'Data structures in C: arrays, linked lists, stacks, queues, trees, heaps, graphs, hashing, searching and sorting, with complete programs.', ['data structures', 'c programming', 'linked lists', 'trees', 'graphs']],
  [7, '11th', 912, 'Semiconductor diodes, BJTs, FETs, amplifiers, feedback, oscillators and op-amps, with solved examples for electronics students.', ['electronics', 'diodes', 'transistors', 'amplifiers', 'op-amps']],
  [8, '6th', 704, 'Boolean algebra, combinational and sequential logic, registers, counters, memory and an introduction to Verilog HDL.', ['digital logic', 'boolean algebra', 'flip-flops', 'verilog', 'counters']],
  [9, '2nd', 957, 'Continuous and discrete signals and systems: convolution, Fourier series and transform, Laplace and z-transform, sampling and filtering.', ['signals', 'fourier', 'laplace', 'z-transform', 'sampling']],
  [10, '6th', 840, 'The 8085 microprocessor: architecture, instruction set, assembly programming, interrupts and interfacing with memory and peripherals.', ['microprocessor', '8085', 'assembly', 'interfacing']],
  [11, '6th', 1104, 'Stress and strain, bending, shear force, torsion, columns and deflection of beams, with many solved university problems.', ['strength of materials', 'stress', 'bending', 'torsion', 'mechanics']],
  [12, '5th', 1072, 'Kinematics and dynamics of machines: mechanisms, cams, gears, gear trains, governors, balancing and vibrations.', ['theory of machines', 'mechanisms', 'gears', 'cams', 'vibrations']],
  [13, '6th', 896, 'Laws of thermodynamics, entropy, properties of steam, gas and vapour power cycles, refrigeration and psychrometry.', ['thermodynamics', 'entropy', 'power cycles', 'refrigeration']],
  [14, '17th', 744, 'Chain, compass and plane table surveying, levelling, contouring and theodolite work for civil engineering students.', ['surveying', 'levelling', 'theodolite', 'civil']],
  [15, '3rd', 688, 'Design of steel structures as per IS 800: tension and compression members, beams, connections, plate girders and roof trusses.', ['steel structures', 'is 800', 'design', 'civil']],
  [16, '44th', 1238, 'Engineering mathematics reference: calculus, differential equations, linear algebra, complex numbers, transforms and numerical methods.', ['mathematics', 'calculus', 'differential equations', 'numerical methods']],
  [17, '10th', 1283, 'Advanced engineering mathematics: ODEs, linear algebra, vector calculus, Fourier analysis, PDEs, complex analysis and statistics.', ['mathematics', 'linear algebra', 'vector calculus', 'complex analysis']],
  [18, '1st', 720, 'First-year engineering physics: optics, interference, diffraction, lasers, quantum mechanics, semiconductors and superconductivity.', ['physics', 'optics', 'lasers', 'quantum mechanics', 'semiconductors']],
];

// ---------- reviews: [book_id, member_id, rating 1-5, days ago, comment] ----------
const REVIEWS = [
  [1, 1, 5, 40, 'Best book for the DBMS lab and viva. The normalization chapter is very clear.'],
  [1, 4, 4, 30, 'Detailed but long. Read the SQL chapters first.'],
  [1, 17, 5, 6, 'Transactions and indexing explained really well.'],
  [1, 15, 5, 55, 'Reference text for the course. Recommended to every batch.'],
  [2, 2, 4, 35, 'Good diagrams for scheduling and deadlocks.'],
  [2, 6, 3, 20, 'Heavy for a first read, the slides help.'],
  [3, 1, 5, 12, 'Hard but worth it. Dynamic programming chapter is excellent.'],
  [3, 10, 4, 25, 'Use it with online lectures, proofs are long.'],
  [3, 15, 5, 70, 'The algorithms bible.'],
  [4, 4, 4, 18, 'Easy language, good for TCP/IP.'],
  [4, 13, 4, 9, 'Helpful for the CN practical exam.'],
  [5, 6, 5, 45, 'Perfect first programming book.'],
  [5, 14, 4, 15, 'Lots of exercises, good for practice.'],
  [6, 12, 4, 22, 'Programs compile without changes, nice.'],
  [7, 2, 4, 28, 'Clear explanation of BJT biasing.'],
  [7, 18, 5, 5, 'Solved examples are very useful for ENTC.'],
  [8, 7, 5, 33, 'Best book for digital electronics.'],
  [9, 9, 2, 40, 'Too mathematical for me.'],
  [9, 7, 4, 16, 'Good once you know Laplace transforms.'],
  [10, 12, 4, 26, 'Must have for the 8085 lab.'],
  [11, 3, 5, 48, 'Lots of solved university problems.'],
  [11, 11, 4, 19, 'Good for numericals.'],
  [12, 16, 4, 60, 'Standard text for TOM.'],
  [13, 3, 4, 11, 'Steam tables chapter is useful.'],
  [14, 5, 5, 38, 'Clear diagrams for levelling.'],
  [15, 11, 3, 24, 'Needs more worked examples.'],
  [16, 8, 5, 14, 'Every engineering student needs this.'],
  [16, 17, 4, 8, 'Good for M1 and M2.'],
  [17, 10, 4, 27, 'Great for vector calculus.'],
  [18, 13, 4, 31, 'Covers the whole first-year syllabus.'],
];

// ---------- scan_events: the 31 desk scans of the last 7 days ----------
// [days ago, time, scanned_code, device, scan_type, action, message, member_id for issue/return, fine]
// Member and copy snapshots are filled in from MySQL below.
const SCANS = [
  [7, '10:00:00', '04:AA:00:06', 'desk-pc-01', 'member', 'member_ready', 'Ananya Kale - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [7, '10:20:00', '1013', 'desk-pc-01', 'book', 'info', 'Book ID 1013: "Electronic Devices and Circuit Theory (11th Ed.)" by Robert L. Boylestad, Louis Nashelsky - shelf EC-1A - 1 of 2 copies available'],
  [7, '13:30:00', '04:AA:00:16', 'desk-pc-01', 'member', 'member_ready', 'Prof. Sanjay Gaikwad - ready to issue (0 of 5 books out). Enter a Book ID within 60 s.'],
  [6, '10:05:00', '1003', 'desk-pc-01', 'book', 'return', 'Returned "Database System Concepts (7th Ed.)" (Book ID 1003) from Sneha Patil. Late by 2 days, fine Rs 4', 2, 4],
  [6, '11:20:33', '04:7C:1E:A2', 'phone-a91f3c', 'unknown', 'unregistered', 'Unknown card 04:7C:1E:A2 - not registered to any member'],
  [6, '15:42:10', '04:AA:00:09', 'desk-pc-01', 'member', 'rejected', 'Yash Shinde - cannot borrow: member is blocked'],
  [5, '11:01:48', '04:AA:00:01', 'desk-pc-01', 'member', 'member_ready', 'Aarav Kulkarni - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [5, '11:02:10', '1001', 'desk-pc-01', 'book', 'issue', 'Issued "Database System Concepts (7th Ed.)" (Book ID 1001) to Aarav Kulkarni. Due {due9}', 1],
  [5, '12:15:00', '1005', 'phone-a91f3c', 'book', 'info', 'Book ID 1005: "Operating System Concepts (10th Ed.)" by Abraham Silberschatz, Peter B. Galvin, Greg Gagne - shelf CS-1B - 2 of 2 copies available'],
  [5, '16:30:20', '04:AA:00:08', 'desk-pc-01', 'member', 'rejected', 'Tanvi Gokhale - cannot borrow: unpaid fine of Rs 8'],
  [4, '09:45:00', '04:AA:00:15', 'desk-pc-01', 'member', 'member_ready', 'Dr. Meera Deshpande - ready to issue (0 of 5 books out). Enter a Book ID within 60 s.'],
  [4, '10:10:00', '1014', 'phone-a91f3c', 'book', 'info', 'Book ID 1014: "Digital Design (6th Ed.)" by M. Morris Mano, Michael D. Ciletti - shelf EC-1B - 1 of 1 copies available'],
  [4, '13:05:00', '04:AA:00:11', 'desk-pc-01', 'member', 'rejected', 'Pratik More - cannot borrow: unpaid fine of Rs 10'],
  [4, '14:30:00', '04:AA:00:07', 'desk-pc-01', 'member', 'member_ready', 'Siddharth Pawar - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [3, '14:20:05', '04:AA:00:01', 'desk-pc-01', 'member', 'member_ready', 'Aarav Kulkarni - ready to issue (1 of 3 books out). Enter a Book ID within 60 s.'],
  [3, '14:20:30', '1006', 'desk-pc-01', 'book', 'issue', 'Issued "Introduction to Algorithms (3rd Ed.)" (Book ID 1006) to Aarav Kulkarni. Due {due11}', 1],
  [3, '15:00:00', '1052', 'phone-a91f3c', 'unknown', 'unregistered', 'No book with ID 1052'],
  [3, '16:10:00', '1010', 'phone-a91f3c', 'book', 'info', 'Book ID 1010: "Let Us C (17th Ed.)" by Yashavant Kanetkar - shelf CS-2B - 2 of 2 copies available'],
  [2, '10:30:00', '04:AA:00:04', 'desk-pc-01', 'member', 'member_ready', 'Priya Joshi - ready to issue (1 of 3 books out). Enter a Book ID within 60 s.'],
  [2, '10:31:30', '1011', 'desk-pc-01', 'book', 'info', 'Book ID 1011: "Data Structures Using C (2nd Ed.)" by Reema Thareja - shelf CS-2C - 1 of 1 copies available'],
  [2, '11:45:00', '04:AA:00:09', 'desk-pc-01', 'member', 'rejected', 'Yash Shinde - cannot borrow: member is blocked'],
  [2, '12:00:00', '04:AA:00:12', 'desk-pc-01', 'member', 'member_ready', 'Neha Chavan - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [2, '15:15:00', '04:AA:00:13', 'phone-a91f3c', 'member', 'member_ready', 'Aditya Sawant - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [2, '15:16:10', '1009', 'phone-a91f3c', 'book', 'info', 'Book ID 1009: "Let Us C (17th Ed.)" by Yashavant Kanetkar - shelf CS-2B - 2 of 2 copies available'],
  [1, '09:30:00', '04:AA:00:10', 'desk-pc-01', 'member', 'member_ready', 'Isha Bhosale - ready to issue (1 of 3 books out). Enter a Book ID within 60 s.'],
  [1, '09:50:00', '1016', 'desk-pc-01', 'book', 'info', 'Book ID 1016: "Microprocessor Architecture, Programming and Applications with the 8085" by Ramesh S. Gaonkar - shelf EC-2A - 1 of 1 copies available'],
  [1, '11:00:00', '04:AA:00:03', 'desk-pc-01', 'member', 'member_ready', 'Rohan Deshmukh - ready to issue (1 of 3 books out). Enter a Book ID within 60 s.'],
  [1, '12:40:00', '04:E1:77:30', 'phone-a91f3c', 'unknown', 'unregistered', 'Unknown card 04:E1:77:30 - not registered to any member'],
  [1, '14:00:00', '04:AA:00:08', 'desk-pc-01', 'member', 'rejected', 'Tanvi Gokhale - cannot borrow: unpaid fine of Rs 8'],
  [1, '16:20:00', '04:AA:00:14', 'desk-pc-01', 'member', 'member_ready', 'Kavya Apte - ready to issue (0 of 3 books out). Enter a Book ID within 60 s.'],
  [1, '16:45:00', '1020', 'desk-pc-01', 'book', 'info', 'Book ID 1020: "Engineering Thermodynamics (6th Ed.)" by P. K. Nag - shelf ME-1C - 1 of 1 copies available'],
];

async function main() {
  const db = await connectMongo();

  // ids, names and titles from MySQL (the MySQL seed must already be loaded)
  const [members] = await pool.query('SELECT member_id, name, rfid_uid, status, member_type, max_books FROM members');
  const [copies] = await pool.query(
    'SELECT c.copy_id, c.book_id, c.book_code, c.status, b.title FROM book_copies c JOIN books b ON b.book_id = c.book_id'
  );
  const [books] = await pool.query('SELECT book_id, title, isbn FROM books');
  const [fines] = await pool.query(
    `SELECT f.fine_id, f.amount, f.paid_on, i.member_id, m.name FROM fines f
     JOIN issues i ON i.issue_id = f.issue_id JOIN members m ON m.member_id = i.member_id
     WHERE f.status = 'paid'`
  );
  const [overdue] = await pool.query(
    `SELECT i.member_id, m.name, c.book_code, b.title, DATEDIFF(CURDATE(), i.due_date) AS days_late
     FROM issues i JOIN members m ON m.member_id = i.member_id
     JOIN book_copies c ON c.copy_id = i.copy_id JOIN books b ON b.book_id = c.book_id
     WHERE i.return_date IS NULL AND i.due_date < CURDATE() ORDER BY days_late DESC`
  );
  if (books.length !== 18) throw new Error('Run "npm run db:setup" first (expected 18 books in MySQL)');
  const memberById = new Map(members.map((m) => [m.member_id, m]));
  const memberByUid = new Map(members.map((m) => [m.rfid_uid, m]));
  const copyByCode = new Map(copies.map((c) => [c.book_code, c]));

  // empty the collections (validators and indexes stay)
  for (const name of ['book_details', 'scan_events', 'audit_log']) await db.collection(name).deleteMany({});

  // ---------- book_details ----------
  const details = DETAILS.map(([bookId, edition, pages, description, keywords]) => ({
    book_id: bookId,
    description,
    keywords,
    edition,
    pages,
    language: 'English',
    reviews: REVIEWS.filter((r) => r[0] === bookId).map(([, memberId, rating, daysAgo, comment]) => ({
      member_id: memberId,
      name: memberById.get(memberId).name,
      rating,
      comment,
      date: istDate(daysAgo, '12:00:00'),
    })),
  }));
  await db.collection('book_details').insertMany(details);

  // ---------- scan_events ----------
  const events = SCANS.map(([daysAgo, time, code, device, scanType, action, message, memberId, fine]) => {
    const at = istDate(daysAgo, time);
    const copy = copyByCode.get(code);
    let member = null;
    if (scanType === 'member') member = memberByUid.get(code);
    if (memberId) member = memberById.get(memberId); // borrower of an issue / return
    const due = (days) => ddmmyyyy(new Date(istDate(daysAgo, time).getTime() + days * 86400000));
    const doc = {
      scanned_code: code,
      device_id: device,
      scan_type: scanType,
      action,
      message: message.replace('{due9}', due(14)).replace('{due11}', due(14)),
      member: member ? { member_id: member.member_id, name: member.name } : null,
      copy: scanType === 'book' && copy ? { copy_id: copy.copy_id, book_id: copy.book_id, book_code: copy.book_code, title: copy.title } : null,
      scanned_at: at,
    };
    if (fine) doc.fine_amount = fine;
    return doc;
  });
  await db.collection('scan_events').insertMany(events);

  // ---------- audit_log ----------
  const pick = (m) => ({ name: m.name, status: m.status, member_type: m.member_type, max_books: m.max_books, rfid_uid: m.rfid_uid });
  const audit = [];
  const add = (daysAgo, time, entity, id, action, before, after) =>
    audit.push({ entity, entity_id: id, action, before, after, at: istDate(daysAgo, time) });

  // new members registered this month (with their cards)
  for (const [id, days] of [[12, 28], [13, 27], [14, 27], [17, 21], [18, 21]]) {
    add(days, '11:00:00', 'member', id, 'create', null, pick(memberById.get(id)));
  }
  const yash = memberById.get(9);
  add(20, '15:30:00', 'member', 9, 'update', { ...pick(yash), status: 'active' }, pick(yash)); // blocked
  const sahil = memberById.get(18);
  add(9, '10:15:00', 'member', 18, 'update', { ...pick(sahil), member_type: 'faculty', max_books: 5 }, pick(sahil));
  add(9, '10:20:00', 'member', 17, 'update', { ...pick(memberById.get(17)), rfid_uid: '04:AA:00:17' }, pick(memberById.get(17)));
  // books and copies
  for (const id of [16, 17, 18]) {
    const b = books.find((x) => x.book_id === id);
    add(25, '12:00:00', 'book', id, 'create', null, { title: b.title, isbn: b.isbn });
  }
  const lost = copyByCode.get('1019');
  add(15, '16:00:00', 'copy', lost.copy_id, 'update', { book_code: '1019', status: 'available' }, { book_code: '1019', status: 'lost' });
  add(8, '12:30:00', 'copy', copyByCode.get('1025').copy_id, 'create', null, { book_code: '1025', status: 'available' });
  add(14, '17:00:00', 'category', 6, 'update', { name: 'Physics' }, { name: 'Physics & Chemistry' });
  // fines paid at the counter
  for (const f of fines) {
    const paidOn = new Date(String(f.paid_on).replace(' ', 'T') + '+05:30');
    audit.push({
      entity: 'fine', entity_id: f.fine_id, action: 'update',
      before: { status: 'unpaid', amount: Number(f.amount), member_id: f.member_id },
      after: { status: 'paid', amount: Number(f.amount), member_id: f.member_id, member_name: f.name },
      at: paidOn,
    });
  }
  // reminders sent to borrowers of overdue books (Call / WhatsApp / Email buttons)
  const channels = [['whatsapp', 4], ['email', 3], ['call', 2], ['whatsapp', 1]]; // days ago (never in the future)
  overdue.forEach((o, n) => {
    const reminders = n === 0 ? channels : channels.slice(n % 2, n % 2 + 2); // the most overdue gets the most
    for (const [channel, daysAgo] of reminders) {
      add(daysAgo, `1${n}:${10 + daysAgo}:00`, 'member', o.member_id, 'reminder_sent', null, {
        channel, member_name: o.name, book_code: o.book_code, title: o.title, days_late: Math.max(Number(o.days_late) - daysAgo, 1),
      });
    }
  });
  await db.collection('audit_log').insertMany(audit);

  const reviews = details.reduce((n, d) => n + d.reviews.length, 0);
  console.log(`book_details: ${details.length} documents (${reviews} embedded reviews)`);
  console.log(`scan_events : ${events.length} documents`);
  console.log(`audit_log   : ${audit.length} documents`);
}

main()
  .catch((err) => {
    console.error('mongo:seed failed:', err.message);
    if (err.errInfo) console.error(JSON.stringify(err.errInfo, null, 1).slice(0, 1500));
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeMongo();
    await pool.end();
  });
