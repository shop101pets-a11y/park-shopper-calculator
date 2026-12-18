// Every text started from the app is written down: who started it, when, which
// kind it was, and the exact wording. That is what lets the app warn "Sam
// already texted this customer 20 minutes ago" before a second person does it.

const KINDS = ['items', 'tracking'];

// "Dee  Lopez " and "dee lopez" are the same customer.
function customerKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

// The most recent message of each kind to each customer, from the last
// 60 days - small enough to ride along with the list.
async function lastMessagesByCustomer(sql) {
  const rows = await sql`
    SELECT DISTINCT ON (customer_key, kind) customer_key, kind, sent_by, created_at
    FROM message_log
    WHERE created_at > now() - interval '60 days'
    ORDER BY customer_key, kind, created_at DESC
  `;
  const byCustomer = {};
  for (const row of rows) {
    if (!byCustomer[row.customer_key]) byCustomer[row.customer_key] = {};
    byCustomer[row.customer_key][row.kind] = { by: row.sent_by, at: row.created_at };
  }
  return byCustomer;
}

module.exports = { KINDS, customerKey, lastMessagesByCustomer };
