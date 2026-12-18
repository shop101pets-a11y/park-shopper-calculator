const { getSql, ensureSchema } = require('./_db');
const { isAuthorized, isConfigured, passcodeMatches, sessionCookie, clearedCookie } = require('./_auth');

// Too many wrong passcodes from one address in a short time locks that
// address out for a while, so the passcode can't be guessed by brute force.
const MAX_FAILURES = 8; // within the last 15 minutes (see the query below)
const FAILURE_DELAY_MS = 800;

function clientAddress(req) {
  const real = req.headers['x-real-ip'];
  if (real) return String(real);
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || 'unknown';
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');

  // Is this browser already signed in? (The page asks this before showing anything.)
  if (req.method === 'GET') {
    res.status(200).json({ authenticated: isAuthorized(req), configured: isConfigured() });
    return;
  }

  // Lock the app on this browser.
  if (req.method === 'DELETE') {
    res.setHeader('Set-Cookie', clearedCookie());
    res.status(200).json({ authenticated: false });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  if (!isConfigured()) {
    res.status(503).json({ error: 'The team passcode has not been set up on the server yet' });
    return;
  }

  const ip = clientAddress(req);
  let sql = null;
  try {
    sql = getSql();
    await ensureSchema(sql);
    const [{ failures }] = await sql`
      SELECT count(*)::int AS failures FROM auth_attempts
      WHERE ip = ${ip} AND attempted_at > now() - interval '15 minutes'
    `;
    if (failures >= MAX_FAILURES) {
      res.status(429).json({ error: 'Too many tries. Wait a few minutes and try again.' });
      return;
    }
  } catch {
    // If the throttle can't be checked, the passcode check below still stands.
    sql = null;
  }

  const attempt = req.body && typeof req.body.passcode === 'string' ? req.body.passcode : '';
  if (!passcodeMatches(attempt)) {
    if (sql) {
      try {
        await sql`INSERT INTO auth_attempts (ip) VALUES (${ip})`;
        await sql`DELETE FROM auth_attempts WHERE attempted_at < now() - interval '1 day'`;
      } catch {
        // best effort
      }
    }
    await wait(FAILURE_DELAY_MS);
    res.status(401).json({ error: 'That passcode did not work' });
    return;
  }

  if (sql) {
    try {
      await sql`DELETE FROM auth_attempts WHERE ip = ${ip}`;
    } catch {
      // best effort
    }
  }
  res.setHeader('Set-Cookie', sessionCookie());
  res.status(200).json({ authenticated: true });
};
