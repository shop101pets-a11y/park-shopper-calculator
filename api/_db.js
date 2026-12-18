const { neon } = require('@neondatabase/serverless');

let sqlClient = null;

function getSql() {
  if (!sqlClient) {
    if (!process.env.DATABASE_URL) {
      throw new Error('DATABASE_URL is not configured');
    }
    sqlClient = neon(process.env.DATABASE_URL);
  }
  return sqlClient;
}

// The migrations below are all idempotent, so once is enough per warm
// serverless instance - re-running ~20 statements on every request (including
// the Shopping List's frequent refresh checks) just wastes database time.
let schemaReady = null;

function ensureSchema(sql) {
  if (!schemaReady) {
    schemaReady = runSchema(sql).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function runSchema(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS finance_rows (
      id SERIAL PRIMARY KEY,
      order_id TEXT NOT NULL,
      customer TEXT NOT NULL,
      item TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      item_price NUMERIC NOT NULL,
      shopper_fee NUMERIC NOT NULL,
      shipping NUMERIC NOT NULL,
      discount NUMERIC NOT NULL DEFAULT 20,
      shipping_cost NUMERIC NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  // Migration: dedup used to be keyed on (order_id, item name), which
  // silently dropped legitimate rows when an order had multiple line items
  // with the same name (e.g. the same item added separately more than
  // once). Switched to Square's per-line uid, which is always unique.
  // Rows saved under the old scheme have no line_uid and are safe to drop -
  // re-syncing rebuilds them correctly under the new key.
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS line_uid TEXT`;
  await sql`DELETE FROM finance_rows WHERE line_uid IS NULL`;
  await sql`ALTER TABLE finance_rows DROP CONSTRAINT IF EXISTS finance_rows_order_id_item_key`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS finance_rows_order_line_uid_key ON finance_rows (order_id, line_uid)`;

  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS tip NUMERIC NOT NULL DEFAULT 0`;

  // created_at was "when this row was saved to our database," not the
  // actual order date - meaningless for sorting since it depends on when a
  // sync happened to run, not when the customer ordered. order_created_at
  // holds the real date; existing rows get backfilled by sync-orders.js.
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS order_created_at TIMESTAMPTZ`;

  // Square's own processing fee on the payment, split across the order's
  // line items the same way shipping/tip are. Unlike shipping_cost (a
  // manual entry), this is synced data - refreshed on every sync rather
  // than only backfilled when missing.
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS square_fee NUMERIC NOT NULL DEFAULT 0`;

  // Pirate Ship writes tracking info back onto the Square order's shipment
  // fulfillment once a label is bought - often after the initial sync, so
  // this always refreshes rather than only backfilling when missing.
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS tracking_number TEXT`;
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS carrier TEXT`;
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS tracking_url TEXT`;

  // "Finish packing" hides rows from the Tracking tab only - Finances keeps
  // every dollar figure for these orders regardless of packed status.
  await sql`ALTER TABLE finance_rows ADD COLUMN IF NOT EXISTS packed BOOLEAN NOT NULL DEFAULT false`;

  // Shopping List: customer requests sourced from the Google Form export.
  // No canonical "product" table - tags are the retrieval mechanism instead,
  // since a fixed product catalog can't keep up with thousands of rotating
  // park-exclusive items. reference_image_url is the customer's own photo
  // link (Google Drive, from the form) - persistent, unlike session photos.
  await sql`
    CREATE TABLE IF NOT EXISTS shopping_requests (
      id SERIAL PRIMARY KEY,
      customer TEXT NOT NULL,
      contact_phone TEXT,
      contact_email TEXT,
      contact_instagram TEXT,
      contact_preference TEXT NOT NULL DEFAULT 'phone',
      item_description TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      size TEXT,
      reference_image_url TEXT,
      tags TEXT[] NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'requested',
      notes TEXT,
      source TEXT,
      submitted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  // Lets re-syncing/re-importing be safe to run repeatedly - only genuinely
  // new (timestamp, item) pairs get inserted. NULLs don't collide in a
  // Postgres unique index, so manually-added rows (no submitted_at) are
  // unaffected.
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS shopping_requests_submitted_item_key ON shopping_requests (submitted_at, item_description)`;

  // Raw Drive file ID (extracted from whatever URL shape the form gives us),
  // used by the image proxy to fetch content via the Drive API instead of
  // hotlinking the unreliable public thumbnail endpoint.
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS reference_image_file_id TEXT`;

  // Before the minute-precision fix, the same submission could get inserted
  // twice under slightly different timestamps (xlsx reads exact time;
  // Sheets' formatted-string API rounds to the nearest second for display),
  // defeating the dedup index even at second precision. Drop the later-id
  // duplicate of any pair that would collide once normalized, *then*
  // normalize - doing this in the other order makes the UPDATE below
  // violate the unique index itself.
  await sql`
    DELETE FROM shopping_requests a
    USING shopping_requests b
    WHERE a.id > b.id
      AND a.item_description = b.item_description
      AND a.submitted_at IS NOT NULL AND b.submitted_at IS NOT NULL
      AND date_trunc('minute', a.submitted_at) = date_trunc('minute', b.submitted_at)
  `;

  // Normalize every row to minute precision so the dedup key works
  // consistently regardless of which path (xlsx vs. Sheets sync) a row
  // came in through. Idempotent: only touches rows that still need it.
  await sql`
    UPDATE shopping_requests
    SET submitted_at = date_trunc('minute', submitted_at)
    WHERE submitted_at IS NOT NULL AND submitted_at <> date_trunc('minute', submitted_at)
  `;

  // The price the shopper found the item for in-store - set once it's
  // found, used to highlight found-and-priced cards in the UI.
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS price NUMERIC`;

  // Set on every item included in a generated payment link, so a later
  // "refresh from Square" can look up that order's payment status and mark
  // the matching rows paid automatically.
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS square_order_id TEXT`;

  // Soft delete: a deleted row keeps its spot in the (submitted_at,
  // item_description) dedup index instead of freeing it up, so re-syncing
  // the same Google Sheet data never brings back something the shopper
  // deliberately removed. Every read of shopping_requests filters this out.
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`;

  // "Sent" is now labeled "Messaged" in the UI - rename the stored value to
  // match instead of just relabeling it, so the data and the label agree.
  // Permanently idempotent: once no row is left at 'sent', this is a no-op.
  await sql`UPDATE shopping_requests SET status = 'messaged' WHERE status = 'sent'`;

  // The customer's answer to the form's "Shipping" question, kept verbatim:
  // "National (US)" for US, otherwise whatever they typed (a country).
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS shipping_destination TEXT`;

  // Which of the three people is working this request (see _assignees.js).
  // NULL = nobody yet.
  await sql`ALTER TABLE shopping_requests ADD COLUMN IF NOT EXISTS assignee TEXT`;

  // Wrong team-passcode guesses, so repeated failures can be throttled
  // (see session.js).
  await sql`
    CREATE TABLE IF NOT EXISTS auth_attempts (
      id SERIAL PRIMARY KEY,
      ip TEXT NOT NULL,
      attempted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS auth_attempts_ip_time ON auth_attempts (ip, attempted_at)`;

  // Texts started from the app (see _messages.js).
  await sql`
    CREATE TABLE IF NOT EXISTS message_log (
      id SERIAL PRIMARY KEY,
      customer TEXT NOT NULL,
      customer_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      sent_by TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;
  await sql`CREATE INDEX IF NOT EXISTS message_log_customer_time ON message_log (customer_key, created_at DESC)`;
}

function rowToJson(row) {
  return {
    id: row.id,
    orderId: row.order_id,
    customer: row.customer,
    item: row.item,
    quantity: Number(row.quantity),
    itemPrice: Number(row.item_price),
    shopperFee: Number(row.shopper_fee),
    tip: Number(row.tip),
    shipping: Number(row.shipping),
    discount: Number(row.discount),
    shippingCost: Number(row.shipping_cost),
    squareFee: Number(row.square_fee),
    orderDate: row.order_created_at,
    packed: row.packed,
    trackingNumber: row.tracking_number,
    carrier: row.carrier,
    trackingUrl: row.tracking_url,
  };
}

function shoppingRequestToJson(row) {
  return {
    id: row.id,
    customer: row.customer,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    contactInstagram: row.contact_instagram,
    contactPreference: row.contact_preference,
    item: row.item_description,
    quantity: Number(row.quantity),
    size: row.size,
    referenceImageUrl: row.reference_image_url,
    referenceImageFileId: row.reference_image_file_id,
    tags: row.tags || [],
    status: row.status,
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    squareOrderId: row.square_order_id,
    shippingDestination: row.shipping_destination,
    assignee: row.assignee,
    notes: row.notes,
    submittedAt: row.submitted_at,
  };
}

module.exports = { getSql, ensureSchema, rowToJson, shoppingRequestToJson };
