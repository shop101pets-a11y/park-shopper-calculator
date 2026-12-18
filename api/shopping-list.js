const { getSql, ensureSchema, shoppingRequestToJson } = require('./_db');
const { archiveRequestImage } = require('./_google');
const { ASSIGNEES } = require('./_assignees');
const { requireAuth } = require('./_auth');
const { KINDS, customerKey, lastMessagesByCustomer } = require('./_messages');

const PATCHABLE_COLUMNS = {
  assignee: 'assignee',
  tags: 'tags',
  status: 'status',
  notes: 'notes',
  customer: 'customer',
  contactPhone: 'contact_phone',
  contactEmail: 'contact_email',
  contactInstagram: 'contact_instagram',
  contactPreference: 'contact_preference',
  price: 'price',
  squareOrderId: 'square_order_id',
};

module.exports = async (req, res) => {
  if (!requireAuth(req, res)) return;

  try {
    const sql = getSql();
    await ensureSchema(sql);

    if (req.method === 'GET') {
      // Cheap change check for the live refresh: a fingerprint of every
      // active row (all columns, so any edit changes it) plus the newest
      // message-log entry, computed in the database, so the phone only
      // downloads the full list when something differs.
      if (req.query?.check) {
        const [{ version, latest_message: latestMessage }] = await sql`
          SELECT md5(coalesce(string_agg(t::text, '|' ORDER BY t.id), '')) AS version,
                 (SELECT coalesce(max(id), 0) FROM message_log) AS latest_message
          FROM shopping_requests t
          WHERE t.deleted_at IS NULL
        `;
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({ version: `${version}:${latestMessage}` });
        return;
      }

      // Everything texted to one customer, newest first.
      if (req.query?.messages) {
        const rows = await sql`
          SELECT id, customer, kind, sent_by, body, created_at
          FROM message_log
          WHERE customer_key = ${customerKey(req.query.messages)}
          ORDER BY created_at DESC, id DESC
          LIMIT 30
        `;
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({
          messages: rows.map((r) => ({ id: r.id, kind: r.kind, sentBy: r.sent_by, body: r.body, at: r.created_at })),
        });
        return;
      }

      const rows = await sql`
        SELECT * FROM shopping_requests
        WHERE deleted_at IS NULL
        ORDER BY submitted_at DESC NULLS LAST, id DESC
      `;
      res.status(200).json({
        requests: rows.map(shoppingRequestToJson),
        lastMessages: await lastMessagesByCustomer(sql),
      });
      return;
    }

    // Records that someone started a text to a customer.
    if (req.method === 'POST') {
      const { action, customer, kind, body, sentBy } = req.body || {};
      if (action !== 'log-message') {
        res.status(400).json({ error: "action must be 'log-message'" });
        return;
      }
      if (typeof customer !== 'string' || !customer.trim() || customer.length > 200) {
        res.status(400).json({ error: 'customer is required' });
        return;
      }
      if (!KINDS.includes(kind)) {
        res.status(400).json({ error: `kind must be one of: ${KINDS.join(', ')}` });
        return;
      }
      if (!ASSIGNEES.includes(sentBy)) {
        res.status(400).json({ error: `sentBy must be one of: ${ASSIGNEES.join(', ')}` });
        return;
      }
      if (typeof body !== 'string' || !body.trim()) {
        res.status(400).json({ error: 'body is required' });
        return;
      }

      const [row] = await sql`
        INSERT INTO message_log (customer, customer_key, kind, sent_by, body)
        VALUES (${customer.trim()}, ${customerKey(customer)}, ${kind}, ${sentBy}, ${body.slice(0, 2000)})
        RETURNING id, created_at
      `;
      res.status(201).json({ message: { id: row.id, at: row.created_at } });
      return;
    }

    if (req.method === 'PATCH') {
      const { id, field, value, customer } = req.body || {};

      // Reassigning a customer moves all of their active requests together.
      if (field === 'assignee' && customer) {
        const person = value || null;
        if (person !== null && !ASSIGNEES.includes(person)) {
          res.status(400).json({ error: `assignee must be one of: ${ASSIGNEES.join(', ')} (or empty)` });
          return;
        }
        const moved = await sql`
          UPDATE shopping_requests SET assignee = ${person}
          WHERE customer = ${customer} AND deleted_at IS NULL
          RETURNING id
        `;
        res.status(200).json({ updated: moved.length });
        return;
      }

      if (!id || !PATCHABLE_COLUMNS[field]) {
        res.status(400).json({ error: `id and a valid field (${Object.keys(PATCHABLE_COLUMNS).join(', ')}) are required` });
        return;
      }

      let updated;
      switch (field) {
        case 'tags':
          updated = await sql`UPDATE shopping_requests SET tags = ${Array.isArray(value) ? value : []} WHERE id = ${id} RETURNING *`;
          break;
        case 'status':
          updated = await sql`UPDATE shopping_requests SET status = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'notes':
          updated = await sql`UPDATE shopping_requests SET notes = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'customer':
          updated = await sql`UPDATE shopping_requests SET customer = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'contactPhone':
          updated = await sql`UPDATE shopping_requests SET contact_phone = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'contactEmail':
          updated = await sql`UPDATE shopping_requests SET contact_email = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'contactInstagram':
          updated = await sql`UPDATE shopping_requests SET contact_instagram = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'contactPreference':
          updated = await sql`UPDATE shopping_requests SET contact_preference = ${value} WHERE id = ${id} RETURNING *`;
          break;
        case 'price': {
          const price = value === '' || value === null || value === undefined ? null : Number(value);
          if (price !== null && !Number.isFinite(price)) {
            res.status(400).json({ error: 'price must be a number' });
            return;
          }
          updated = await sql`UPDATE shopping_requests SET price = ${price} WHERE id = ${id} RETURNING *`;
          break;
        }
        case 'assignee': {
          const person = value || null;
          if (person !== null && !ASSIGNEES.includes(person)) {
            res.status(400).json({ error: `assignee must be one of: ${ASSIGNEES.join(', ')} (or empty)` });
            return;
          }
          updated = await sql`UPDATE shopping_requests SET assignee = ${person} WHERE id = ${id} RETURNING *`;
          break;
        }
        case 'squareOrderId':
          updated = await sql`UPDATE shopping_requests SET square_order_id = ${value} WHERE id = ${id} RETURNING *`;
          break;
      }

      if (!updated.length) {
        res.status(404).json({ error: 'Request not found' });
        return;
      }
      res.status(200).json({ request: shoppingRequestToJson(updated[0]) });
      return;
    }

    if (req.method === 'DELETE') {
      const { id } = req.body || {};
      if (!id) {
        res.status(400).json({ error: 'id is required' });
        return;
      }
      // Soft delete rather than removing the row - it stays in the
      // (submitted_at, item_description) dedup index, so re-syncing the
      // same Google Sheet response never re-inserts it as if it were new.
      const updated = await sql`
        UPDATE shopping_requests SET deleted_at = now()
        WHERE id = ${id} AND deleted_at IS NULL
        RETURNING id, reference_image_file_id, reference_image_url
      `;
      if (!updated.length) {
        res.status(404).json({ error: 'Request not found' });
        return;
      }
      await archiveRequestImage({
        referenceImageFileId: updated[0].reference_image_file_id,
        referenceImageUrl: updated[0].reference_image_url,
      });
      res.status(200).json({ deleted: true });
      return;
    }

    res.status(405).json({ error: 'Method not allowed' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
