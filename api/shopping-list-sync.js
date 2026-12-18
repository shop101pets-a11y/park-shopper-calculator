const { getSql, ensureSchema, shoppingRequestToJson } = require('./_db');
const { getGoogleAccessToken, extractDriveFileId } = require('./_google');
const { parseFormRows, normalizeTimestamp } = require('./_shopping-list-parser');
const { generateTags } = require('./_ai-tagging');
const { assignUnassigned } = require('./_assignees');
const { requireAuth } = require('./_auth');

module.exports = async (req, res) => {
  if (!requireAuth(req, res)) return;

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const spreadsheetId = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  if (!spreadsheetId) {
    res.status(500).json({ error: 'GOOGLE_SHEETS_SPREADSHEET_ID is not configured on the server' });
    return;
  }

  try {
    const token = await getGoogleAccessToken();
    const authHeader = { Authorization: `Bearer ${token}` };

    // Discover the first sheet's title rather than assuming a fixed name -
    // Google Forms names it "Form Responses 1" by default, but that's
    // editable, and hardcoding it would silently break if renamed.
    const metaRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties.title`,
      { headers: authHeader }
    );
    const meta = await metaRes.json();
    if (!metaRes.ok) {
      throw new Error(meta.error?.message || 'Could not read spreadsheet metadata');
    }
    const sheetTitle = meta.sheets?.[0]?.properties?.title;
    if (!sheetTitle) {
      throw new Error('Spreadsheet has no sheets');
    }

    const valuesRes = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${sheetTitle}'!A:BZ`)}`,
      { headers: authHeader }
    );
    const valuesData = await valuesRes.json();
    if (!valuesRes.ok) {
      throw new Error(valuesData.error?.message || 'Could not read spreadsheet values');
    }

    const [headers, ...rawRows] = valuesData.values || [];
    if (!headers) {
      res.status(200).json({ requests: [], _debug: { rowsFound: 0 } });
      return;
    }

    // Sheets API omits trailing empty cells per row - pad to header length
    // and turn each row into a header-keyed object, matching the shape the
    // shared parser expects (same as the xlsx path).
    const rows = rawRows.map((cells) => {
      const obj = {};
      headers.forEach((h, i) => { obj[h] = cells[i] ?? null; });
      return obj;
    });

    const candidates = parseFormRows(headers, rows, (row) => (
      row.Timestamp ? normalizeTimestamp(new Date(row.Timestamp)) : null
    )).filter((c) => c.item);

    const sql = getSql();
    await ensureSchema(sql);

    let newlyTagged = 0;
    let imagesBackfilled = 0;
    let contactsBackfilled = 0;
    let shippingBackfilled = 0;

    for (const r of candidates) {
      const fileId = extractDriveFileId(r.referenceImageUrl);
      const inserted = await sql`
        INSERT INTO shopping_requests
          (customer, contact_phone, contact_email, contact_instagram, contact_preference,
           item_description, quantity, size, reference_image_url, reference_image_file_id, notes, source, submitted_at,
           shipping_destination)
        VALUES
          (${r.customer}, ${r.phone || null}, ${r.email || null}, ${r.instagram || null}, ${r.contactPreference},
           ${r.item}, ${r.quantity || 1}, ${r.size || null}, ${r.referenceImageUrl || null},
           ${fileId}, ${r.notes || null}, 'google_sheets_sync', ${r.submittedAt || null},
           ${r.shippingAnswer || null})
        ON CONFLICT (submitted_at, item_description) DO NOTHING
        RETURNING id
      `;

      // Only spend an AI call on rows that actually got inserted - a
      // duplicate hit by ON CONFLICT already has (or will get) its tags.
      if (inserted.length) {
        const tags = await generateTags({ itemDescription: r.item, imageFileId: fileId });
        if (tags.length) {
          await sql`UPDATE shopping_requests SET tags = ${tags} WHERE id = ${inserted[0].id}`;
          newlyTagged += 1;
        }
      } else {
        // A duplicate hit means this row already existed - if it was
        // inserted before a parser fix and is missing data the sheet
        // actually has, fill the gap. Each only ever fills a missing value,
        // so neither can overwrite something already set (a photo assigned
        // via the picker, or a customer name edited by hand).
        if (r.referenceImageUrl) {
          const backfilled = await sql`
            UPDATE shopping_requests
            SET reference_image_url = ${r.referenceImageUrl}, reference_image_file_id = ${fileId}
            WHERE submitted_at = ${r.submittedAt || null} AND item_description = ${r.item}
              AND reference_image_file_id IS NULL AND reference_image_url IS NULL
            RETURNING id
          `;
          if (backfilled.length) imagesBackfilled += 1;
        }
        if (r.shippingAnswer) {
          // Rows saved before the form asked this have no answer stored yet.
          const filled = await sql`
            UPDATE shopping_requests SET shipping_destination = ${r.shippingAnswer}
            WHERE submitted_at = ${r.submittedAt || null} AND item_description = ${r.item}
              AND shipping_destination IS NULL
            RETURNING id
          `;
          if (filled.length) shippingBackfilled += 1;
        }
        if (r.customer !== 'Unknown') {
          const fixed = await sql`
            UPDATE shopping_requests
            SET customer = ${r.customer}, contact_phone = ${r.phone || null},
                contact_email = ${r.email || null}, contact_instagram = ${r.instagram || null},
                contact_preference = ${r.contactPreference}
            WHERE submitted_at = ${r.submittedAt || null} AND item_description = ${r.item}
              AND customer = 'Unknown'
            RETURNING id
          `;
          if (fixed.length) contactsBackfilled += 1;
        }
      }
    }

    // New requests (and, the first time, everything) get an owner so nothing
    // sits unassigned - the split stays even as orders keep arriving.
    const assignment = await assignUnassigned(sql);

    // Backfill any older rows saved before AI tagging existed (or where
    // generation failed at the time). Capped per run so a large backlog
    // can't make a single sync take too long.
    const untagged = await sql`
      SELECT id, item_description, reference_image_file_id
      FROM shopping_requests
      WHERE tags = '{}' AND deleted_at IS NULL
      LIMIT 30
    `;
    for (const row of untagged) {
      const tags = await generateTags({ itemDescription: row.item_description, imageFileId: row.reference_image_file_id });
      if (tags.length) {
        await sql`UPDATE shopping_requests SET tags = ${tags} WHERE id = ${row.id}`;
        newlyTagged += 1;
      }
    }

    const persisted = await sql`
      SELECT * FROM shopping_requests
      WHERE deleted_at IS NULL
      ORDER BY submitted_at DESC NULLS LAST, id DESC
    `;

    res.status(200).json({
      requests: persisted.map(shoppingRequestToJson),
      _debug: { rowsInSheet: rawRows.length, candidatesParsed: candidates.length, newlyTagged, imagesBackfilled, contactsBackfilled, shippingBackfilled, assigned: assignment.assigned, load: assignment.load },
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};
