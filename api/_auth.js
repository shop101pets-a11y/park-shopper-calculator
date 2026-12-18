const crypto = require('crypto');

// One shared team passcode (the TEAM_PASSCODE setting on the server) opens the
// app. Signing in gives the browser a cookie that proves it knew the passcode:
// an expiry time plus an HMAC of that time keyed with the passcode itself. So
// the cookie can't be forged without the passcode, nothing needs storing, and
// changing the passcode locks out every phone at once.

const COOKIE_NAME = 'ps_session';
const SESSION_SECONDS = 60 * 60 * 24 * 30;

function passcode() {
  return (process.env.TEAM_PASSCODE || '').trim();
}

// With no passcode set the app stays locked rather than open.
function isConfigured() {
  return passcode().length > 0;
}

function sign(expiresAt) {
  return crypto.createHmac('sha256', passcode()).update(`park-shopper-session:${expiresAt}`).digest('hex');
}

// Compares in constant time. Both sides are hashed first so they are the same
// length (timingSafeEqual requires that) and the real length isn't revealed.
function sameText(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a)).digest();
  const hashB = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function passcodeMatches(attempt) {
  return isConfigured() && sameText((attempt || '').trim(), passcode());
}

function sessionCookie() {
  const expiresAt = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  return `${COOKIE_NAME}=${expiresAt}.${sign(expiresAt)}; Max-Age=${SESSION_SECONDS}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function clearedCookie() {
  return `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

function readCookie(req, name) {
  const header = (req.headers && req.headers.cookie) || '';
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0) continue;
    if (part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

function isAuthorized(req) {
  if (!isConfigured()) return false;
  const value = readCookie(req, COOKIE_NAME);
  if (!value) return false;
  const [expiresText, signature] = value.split('.');
  const expiresAt = Number(expiresText);
  if (!Number.isFinite(expiresAt) || !signature) return false;
  if (expiresAt < Date.now() / 1000) return false;
  return sameText(signature, sign(expiresAt));
}

// First line of every data endpoint: `if (!requireAuth(req, res)) return;`
function requireAuth(req, res) {
  if (isAuthorized(req)) return true;
  res.setHeader('Cache-Control', 'no-store');
  res.status(401).json({ error: 'Locked - enter the team passcode' });
  return false;
}

module.exports = { requireAuth, isAuthorized, isConfigured, passcodeMatches, sessionCookie, clearedCookie };
