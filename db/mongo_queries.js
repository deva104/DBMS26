// =====================================================================
// mongo_queries.js  -  the 7 MongoDB report queries (aggregation pipelines)
// The MongoDB "queries.sql". Used in two places:
//   * npm run mongo:queries   runs them all, saves db/outputs/mongo_results.txt
//   * GET /api/reports/<name> (Reports page, labelled "MongoDB") runs one of them
// A pipeline is a list of stages; each stage takes the documents coming out of
// the previous one ($match = WHERE, $group = GROUP BY, $sort = ORDER BY,
// $limit = LIMIT, $unwind = one document per array element, $lookup = a join).
// addTitles: the result has book_id but no title - the title lives in MySQL, so
// the app reads it from MySQL afterwards (a join done by the application).
// =====================================================================

// Midnight (Indian time) n days ago, as a Date - like CURDATE() - INTERVAL n DAY
function istMidnightDaysAgo(n) {
  const todayIst = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10);
  const d = new Date(todayIst + 'T00:00:00+05:30');
  d.setUTCDate(d.getUTCDate() - n);
  return d;
}

const MONGO_REPORTS = [
  {
    no: 1,
    name: 'daily_footfall',
    title: 'Daily footfall from scan_events (last 7 days)',
    notes:
      'Footfall = different members who tapped their card that day. $match uses the scanned_at index; ' +
      '$group by the day in Indian time; $addToSet collects distinct member ids (like COUNT(DISTINCT)); $cond counts by action.',
    collection: 'scan_events',
    pipeline: () => [
      { $match: { scanned_at: { $gte: istMidnightDaysAgo(7) } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$scanned_at', timezone: '+05:30' } },
          total_scans: { $sum: 1 },
          members: { $addToSet: { $cond: [{ $eq: ['$scan_type', 'member'] }, '$member.member_id', null] } },
          issues: { $sum: { $cond: [{ $eq: ['$action', 'issue'] }, 1, 0] } },
          returns: { $sum: { $cond: [{ $eq: ['$action', 'return'] }, 1, 0] } },
          refused: { $sum: { $cond: [{ $in: ['$action', ['rejected', 'unregistered']] }, 1, 0] } },
        },
      },
      {
        $project: {
          _id: 0,
          day: '$_id',
          total_scans: '$total_scans',
          members_visited: { $size: { $setDifference: ['$members', [null]] } }, // drop the null of non-card scans
          issues: '$issues',
          returns: '$returns',
          refused: '$refused',
        },
      },
      { $sort: { day: 1 } },
    ],
  },
  {
    no: 2,
    name: 'scans_per_action',
    title: 'Scans per result (all time)',
    notes: 'How the desk is used: one group per action (card OK, issued, returned, refused ...), with the newest scan of each.',
    collection: 'scan_events',
    pipeline: () => [
      { $group: { _id: '$action', scans: { $sum: 1 }, last_scan: { $max: '$scanned_at' } } },
      { $project: { _id: 0, action: '$_id', scans: '$scans', last_scan: '$last_scan' } },
      { $sort: { scans: -1 } },
    ],
  },
  {
    no: 3,
    name: 'top_rated_books',
    title: 'Top-rated books (from reviews)',
    notes: '$unwind turns each embedded review into its own document, $group averages the ratings per book, $match keeps books with at least 2 reviews (like HAVING), then $sort and $limit. Titles come from MySQL.',
    collection: 'book_details',
    addTitles: true,
    pipeline: () => [
      { $unwind: '$reviews' },
      { $group: { _id: '$book_id', avg_rating: { $avg: '$reviews.rating' }, reviews: { $sum: 1 } } },
      { $match: { reviews: { $gte: 2 } } }, // one 5-star review alone should not top the list
      { $sort: { avg_rating: -1, reviews: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, book_id: '$_id', avg_rating: { $round: ['$avg_rating', 1] }, reviews: '$reviews' } },
    ],
  },
  {
    no: 4,
    name: 'keyword_frequency',
    title: 'Most used keywords',
    notes: '$unwind the keywords array (one document per keyword), then count how many books use each keyword.',
    collection: 'book_details',
    pipeline: () => [
      { $unwind: '$keywords' },
      { $group: { _id: '$keywords', books: { $sum: 1 } } },
      { $sort: { books: -1, _id: 1 } },
      { $limit: 10 },
      { $project: { _id: 0, keyword: '$_id', books: '$books' } },
    ],
  },
  {
    no: 5,
    name: 'most_active_members',
    title: 'Most active members at the desk',
    notes: 'Every scan event that names a member (card taps, issues, returns), grouped by the embedded member.member_id. No join needed: the name is stored in the event.',
    collection: 'scan_events',
    pipeline: () => [
      { $match: { member: { $ne: null } } },
      {
        $group: {
          _id: '$member.member_id',
          name: { $first: '$member.name' },
          scans: { $sum: 1 },
          card_taps: { $sum: { $cond: [{ $eq: ['$scan_type', 'member'] }, 1, 0] } },
          refused: { $sum: { $cond: [{ $eq: ['$action', 'rejected'] }, 1, 0] } },
          last_visit: { $max: '$scanned_at' },
        },
      },
      { $sort: { scans: -1, last_visit: -1 } },
      { $limit: 10 },
      { $project: { _id: 0, member_id: '$_id', name: '$name', scans: '$scans', card_taps: '$card_taps', refused: '$refused', last_visit: '$last_visit' } },
    ],
  },
  {
    no: 6,
    name: 'reminders_per_member',
    title: 'Reminders sent per member',
    notes: '$match only the reminder_sent entries of audit_log (Call / WhatsApp / Email buttons), group by member, list the channels used.',
    collection: 'audit_log',
    pipeline: () => [
      { $match: { entity: 'member', action: 'reminder_sent' } },
      {
        $group: {
          _id: '$entity_id',
          name: { $first: '$after.member_name' },
          reminders: { $sum: 1 },
          channels: { $addToSet: '$after.channel' },
          last_sent: { $max: '$at' },
        },
      },
      { $sort: { reminders: -1, last_sent: -1 } },
      { $project: { _id: 0, member_id: '$_id', name: '$name', reminders: '$reminders', channels: '$channels', last_sent: '$last_sent' } },
    ],
  },
  {
    no: 7,
    name: 'book_popularity',
    title: 'Book popularity: reviews vs desk scans ($lookup)',
    notes:
      '$lookup joins two collections: for every book_details document it fetches the scan_events whose copy.book_id ' +
      'is the same book (like a LEFT JOIN). Then reviews, average rating and number of desk scans per book.',
    collection: 'book_details',
    addTitles: true,
    pipeline: () => [
      { $lookup: { from: 'scan_events', localField: 'book_id', foreignField: 'copy.book_id', as: 'desk_scans' } },
      {
        $project: {
          _id: 0,
          book_id: '$book_id',
          desk_scans: { $size: '$desk_scans' },
          reviews: { $size: '$reviews' },
          avg_rating: { $round: [{ $avg: '$reviews.rating' }, 1] },
        },
      },
      { $sort: { desk_scans: -1, reviews: -1, book_id: 1 } },
      { $limit: 10 },
    ],
  },
];

module.exports = { MONGO_REPORTS, istMidnightDaysAgo };
