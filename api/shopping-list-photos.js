const { getSql, ensureSchema, shoppingRequestToJson } = require('./_db');
const { archiveRequestImage, listFilesInFolder, moveFileToFolder } = require('./_google');
const { requireAuth } = require('./_auth');

// The photo helpers for the Shopping List, in one function (the host caps how
// many functions a project can have):
//   GET                          - photos waiting in the shared "drop photos here" folder
//   POST { action: 'assign' }    - give a request one of those photos
//   POST { action: 'discard' }   - move a photo out of the folder without using it
module.exports = async (req, res) => {
  if (!requireAuth(req, res)) return;

  if (req.method === 'GET') {
    await listPhotos(res);
    return;
  }

  if (req.method === 'POST') {
    const action = req.body && req.body.action;
    if (action === 'assign') {
      await assignPhoto(req, res);
    } else if (action === 'discard') {
      await discardPhoto(req, res);
    } else {
      res.status(400).json({ error: "action must be 'assign' or 'discard'" });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
};

// Lists every photo sitting in the shared "drop photos here" Drive folder.
// These are reusable templates, not one-time uploads - the shopper can add
// photos to that folder themselves (their own Google account, so no
// service-account storage-quota issue) and assign the same one to as many
// no-photo cards as apply, any number of times.
async function listPhotos(res) {
  const folderId = process.env.GOOGLE_DRIVE_UPLOAD_FOLDER_ID;
  if (!folderId) {
    res.status(500).json({ error: 'GOOGLE_DRIVE_UPLOAD_FOLDER_ID is not configured on the server' });
    return;
  }

  try {
    const photos = await listFilesInFolder(folderId);
    res.status(200).json({ photos });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function assignPhoto(req, res) {
  const { id, fileId } = req.body || {};
  if (!id || !fileId) {
    res.status(400).json({ error: 'id and fileId are required' });
    return;
  }

  try {
    const sql = getSql();
    await ensureSchema(sql);

    const existing = await sql`
      SELECT reference_image_file_id FROM shopping_requests
      WHERE id = ${id} AND deleted_at IS NULL
    `;
    if (!existing.length) {
      res.status(404).json({ error: 'Request not found' });
      return;
    }

    const previousFileId = existing[0].reference_image_file_id;

    const updated = await sql`
      UPDATE shopping_requests
      SET reference_image_file_id = ${fileId}, reference_image_url = null
      WHERE id = ${id}
      RETURNING *
    `;

    // Whatever photo this replaces (if any) is done being useful here -
    // archive it the same way a delete would, best-effort.
    if (previousFileId && previousFileId !== fileId) {
      await archiveRequestImage({ referenceImageFileId: previousFileId, referenceImageUrl: null });
    }

    res.status(200).json({ request: shoppingRequestToJson(updated[0]) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// Moves a photo out of the "drop photos here" folder into the done folder
// without assigning it to anything - for photos that turned out to not be
// needed (duplicates, wrong item, etc.) and shouldn't keep showing up as an
// option on every no-photo card.
async function discardPhoto(req, res) {
  const doneFolderId = process.env.GOOGLE_DRIVE_DONE_FOLDER_ID;
  if (!doneFolderId) {
    res.status(500).json({ error: 'GOOGLE_DRIVE_DONE_FOLDER_ID is not configured on the server' });
    return;
  }

  const { fileId } = req.body || {};
  if (!fileId) {
    res.status(400).json({ error: 'fileId is required' });
    return;
  }

  try {
    await moveFileToFolder(fileId, doneFolderId);
    res.status(200).json({ moved: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}
