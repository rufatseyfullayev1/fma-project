// FMA — Fərdi Maliyyə Analitikası: the whole server in one file (config, database, e-mail, web server).
'use strict';
const __mods = {};
// ===== config =====
__mods.config = (() => { const module = { exports: {} };
// FMA server configuration — every value comes from environment variables (see .env.example).
const path = require('path');
const fs = require('fs');

// Minimal .env loader (no extra dependency). Real environment variables take precedence.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  production: env.NODE_ENV === 'production',
  port: int(env.PORT, 3000),
  publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  dataDir: env.DATA_DIR || path.join(__dirname, 'data'),
  // Secret used to hash login codes and session tokens. Required in production.
  secret: env.APP_SECRET || '',
  // Login mode: "match3" = e-mail shows a 3-digit code, site shows 3 options (requested design);
  //             "code6"  = e-mail shows a 6-digit code that the user types (stronger).
  loginMode: env.LOGIN_MODE === 'code6' ? 'code6' : 'match3',
  codeTtlMin: int(env.CODE_TTL_MINUTES, 10),
  sessionDays: int(env.SESSION_DAYS, 30),
  // Comma-separated list, e.g. "gmail.com". Empty = any e-mail address.
  allowedDomains: (env.ALLOWED_EMAIL_DOMAINS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
  smtp: {
    host: env.SMTP_HOST || '',
    port: int(env.SMTP_PORT, 465),
    secure: env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : int(env.SMTP_PORT, 465) === 465,
    user: env.SMTP_USER || '',
    pass: env.SMTP_PASS || '',
    from: env.MAIL_FROM || 'FMA <no-reply@example.com>',
  },
  limits: {
    startsPerEmailHour: int(env.LIMIT_CODES_PER_EMAIL_HOUR, 5),
    startsPerIpHour: int(env.LIMIT_CODES_PER_IP_HOUR, 20),
    wrongPerEmailHour: int(env.LIMIT_WRONG_PER_EMAIL_HOUR, 3),
    modelBytes: 1024 * 1024,
  },
};

return module.exports; })();
// ===== db =====
__mods.db = (() => { const module = { exports: {} };
// SQLite storage (Node's built-in node:sqlite). One file in DATA_DIR; keep it on a persistent disk.
const fs = require('fs');
const path = require('path');
process.removeAllListeners('warning'); // silence the "experimental" notice for node:sqlite
const { DatabaseSync } = require('node:sqlite');
const cfg = __mods.config;

function open(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER,
      plan TEXT NOT NULL DEFAULT 'beta'
    );
    CREATE TABLE IF NOT EXISTS challenges (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      options TEXT NOT NULL,
      ip TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS ix_ch_email ON challenges(email, created_at);
    CREATE INDEX IF NOT EXISTS ix_ch_ip ON challenges(ip, created_at);
    CREATE TABLE IF NOT EXISTS failures (
      email TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_fail ON failures(email, at);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS models (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit (
      at INTEGER NOT NULL,
      user_id INTEGER,
      email TEXT,
      event TEXT NOT NULL,
      ip TEXT
    );
  `);
  return db;
}

module.exports = { open, defaultPath: () => path.join(cfg.dataDir, 'fma.sqlite') };

return module.exports; })();
// ===== mailer =====
__mods.mailer = (() => { const module = { exports: {} };
// E-mail delivery via SMTP (Gmail app password, Zoho, Mailgun, Resend SMTP, etc.).
// Without SMTP settings (development only) codes are printed to the server console.
const nodemailer = require('nodemailer');
const cfg = __mods.config;

let transport = null;
if (cfg.smtp.host) {
  transport = nodemailer.createTransport({
    host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.secure,
    auth: cfg.smtp.user ? { user: cfg.smtp.user, pass: cfg.smtp.pass } : undefined,
  });
}
const outbox = []; // used by tests in development mode

function codeEmail(code, minutes) {
  const subject = `FMA giriş kodu: ${code}`;
  const text = `Salam!\n\nFMA-ya giriş üçün kodunuz: ${code}\n\nSaytda göstərilən rəqəmlərdən bu kodu seçin (və ya yazın). Kod ${minutes} dəqiqə etibarlıdır və yalnız bir dəfə istifadə olunur.\n\nBu sorğunu siz göndərməmisinizsə, bu məktubu nəzərə almayın — hesabınıza heç kim daxil ola bilməyəcək.\n\nFMA — Fərdi Maliyyə Analitikası\nMaliyyə gələcəyinizi bu gündən modelləşdirin.`;
  const html = `<!DOCTYPE html><html><body style="margin:0;background:#F7F9FC;font-family:Arial,Helvetica,sans-serif;color:#0B1F36">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:32px 12px">
  <table role="presentation" width="100%" style="max-width:520px;background:#ffffff;border:1px solid #E2E8F0;border-radius:14px" cellpadding="0" cellspacing="0">
  <tr><td style="background:#0B1F36;border-radius:14px 14px 0 0;padding:20px 28px;color:#ffffff"><b style="font-size:20px">FMA</b><div style="font-size:13px;color:#9FB4CB">Fərdi Maliyyə Analitikası</div></td></tr>
  <tr><td style="padding:28px">
  <p style="margin:0 0 12px;font-size:16px">FMA-ya giriş üçün kodunuz:</p>
  <div style="font-size:44px;font-weight:bold;letter-spacing:10px;color:#0D9488;margin:8px 0 18px">${code}</div>
  <p style="margin:0 0 12px;font-size:15px;line-height:1.5">Saytda göstərilən rəqəmlərdən <b>bu kodu</b> seçin. Kod ${minutes} dəqiqə etibarlıdır və yalnız bir dəfə istifadə olunur.</p>
  <p style="margin:0;font-size:13px;color:#5B6B7F;line-height:1.5">Bu sorğunu siz göndərməmisinizsə, bu məktubu nəzərə almayın — hesabınıza heç kim daxil ola bilməyəcək.</p>
  </td></tr>
  <tr><td style="padding:16px 28px;border-top:1px solid #E2E8F0;font-size:12px;color:#5B6B7F">Maliyyə gələcəyinizi bu gündən modelləşdirin.</td></tr>
  </table></td></tr></table></body></html>`;
  return { subject, text, html };
}

async function sendCode(to, code) {
  const msg = codeEmail(code, cfg.codeTtlMin);
  if (!transport) {
    if (cfg.production) throw new Error('SMTP is not configured');
    outbox.push({ to, code, ...msg });
    console.log(`[dev-mail] ${to} → code ${code}`);
    return;
  }
  await transport.sendMail({ from: cfg.smtp.from, to, subject: msg.subject, text: msg.text, html: msg.html });
}

module.exports = { sendCode, outbox, configured: () => !!transport, verify: () => (transport ? transport.verify() : Promise.resolve(false)) };

return module.exports; })();
// ===== server =====
// FMA web server: static app + e-mail code login + personal cabinet API.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const cfg = __mods.config;
const dbm = __mods.db;
const mailer = __mods.mailer;

const HOUR = 3600e3;
const now = () => Date.now();
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i;

function createApp({ db, secret }) {
  if (!secret) throw new Error('APP_SECRET is required');
  const hmac = s => crypto.createHmac('sha256', secret).update(s).digest('hex');
  const audit = (event, req, extra = {}) => db.prepare('INSERT INTO audit(at,user_id,email,event,ip) VALUES (?,?,?,?,?)').run(now(), extra.userId ?? null, extra.email ?? null, event, req.ip || null);
  const app = express();
  app.disable('x-powered-by');
  if (cfg.production || process.env.TRUST_PROXY) app.set('trust proxy', 1);

  // --- security headers ---
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; worker-src 'self' blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (cfg.production) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.use('/api', express.json({ limit: '1.2mb' }));

  // --- CSRF: state-changing API calls must come from our own page ---
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET') return next();
    if (req.get('X-FMA') !== '1') return res.status(403).json({ error: 'forbidden' });
    const origin = req.get('Origin');
    if (origin && cfg.production && origin !== cfg.publicUrl) return res.status(403).json({ error: 'forbidden' });
    next();
  });

  // --- session ---
  const COOKIE = 'fma_session';
  const readCookie = req => { const m = (req.headers.cookie || '').match(new RegExp('(?:^|; )' + COOKIE + '=([^;]+)')); return m ? m[1] : null; };
  const setCookie = (res, token, maxAgeSec) => res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${cfg.production ? '; Secure' : ''}`);
  app.use((req, res, next) => {
    const t = readCookie(req);
    if (t && /^[a-f0-9]{64}$/.test(t)) {
      const row = db.prepare('SELECT u.id, u.email, u.plan, u.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?').get(hmac('s:' + t), now());
      if (row) req.user = row;
    }
    next();
  });
  const needUser = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'unauthorized' }));

  app.get('/api/config', (req, res) => res.json({ mode: cfg.loginMode, ttlMin: cfg.codeTtlMin, domains: cfg.allowedDomains }));

  // --- login step 1: e-mail → code by e-mail, options on screen ---
  app.post('/api/auth/start', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || email.length > 254) return res.status(400).json({ error: 'invalid_email' });
    if (cfg.allowedDomains.length && !cfg.allowedDomains.includes(email.split('@')[1])) return res.status(400).json({ error: 'domain_not_allowed', domains: cfg.allowedDomains });
    const t = now();
    const fails = db.prepare('SELECT COUNT(*) c FROM failures WHERE email = ? AND at > ?').get(email, t - HOUR).c;
    if (fails >= cfg.limits.wrongPerEmailHour) return res.status(429).json({ error: 'locked', retryMin: 60 });
    const byEmail = db.prepare('SELECT COUNT(*) c FROM challenges WHERE email = ? AND created_at > ?').get(email, t - HOUR).c;
    const byIp = db.prepare('SELECT COUNT(*) c FROM challenges WHERE ip = ? AND created_at > ?').get(req.ip || '', t - HOUR).c;
    if (byEmail >= cfg.limits.startsPerEmailHour || byIp >= cfg.limits.startsPerIpHour) return res.status(429).json({ error: 'too_many', retryMin: 60 });

    const id = crypto.randomBytes(16).toString('hex');
    let code, options = [];
    if (cfg.loginMode === 'code6') code = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
    else {
      code = String(crypto.randomInt(100, 1000));
      const set = new Set([code]);
      while (set.size < 3) set.add(String(crypto.randomInt(100, 1000)));
      options = [...set];
      for (let i = options.length - 1; i > 0; i--) { const j = crypto.randomInt(0, i + 1); [options[i], options[j]] = [options[j], options[i]]; }
    }
    db.prepare('UPDATE challenges SET used = 1 WHERE email = ? AND used = 0').run(email); // older codes stop working
    db.prepare('INSERT INTO challenges(id,email,code_hash,options,ip,created_at,expires_at) VALUES (?,?,?,?,?,?,?)').run(id, email, hmac('c:' + id + ':' + code), JSON.stringify(options), req.ip || '', t, t + cfg.codeTtlMin * 60e3);
    try { await mailer.sendCode(email, code); }
    catch (e) { db.prepare('DELETE FROM challenges WHERE id = ?').run(id); console.error('mail error:', e.message); return res.status(502).json({ error: 'mail_failed' }); }
    audit('code_sent', req, { email });
    res.json({ challengeId: id, mode: cfg.loginMode, options, ttlMin: cfg.codeTtlMin });
  });

  // --- login step 2: user picks (or types) the code ---
  app.post('/api/auth/verify', (req, res) => {
    const id = String(req.body?.challengeId || '');
    const code = String(req.body?.code || '').trim();
    const ch = /^[a-f0-9]{32}$/.test(id) ? db.prepare('SELECT * FROM challenges WHERE id = ?').get(id) : null;
    if (!ch || ch.used || ch.expires_at < now()) return res.status(400).json({ error: 'expired' });
    db.prepare('UPDATE challenges SET used = 1 WHERE id = ?').run(id); // exactly one attempt per code
    const ok = /^\d{3,6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(hmac('c:' + id + ':' + code)), Buffer.from(ch.code_hash));
    if (!ok) {
      db.prepare('INSERT INTO failures(email, at) VALUES (?,?)').run(ch.email, now());
      audit('code_wrong', req, { email: ch.email });
      return res.status(400).json({ error: 'wrong' });
    }
    let user = db.prepare('SELECT id FROM users WHERE email = ?').get(ch.email);
    const isNew = !user;
    if (!user) user = { id: Number(db.prepare('INSERT INTO users(email, created_at) VALUES (?,?)').run(ch.email, now()).lastInsertRowid) };
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), user.id);
    const token = crypto.randomBytes(32).toString('hex');
    const maxAge = cfg.sessionDays * 86400;
    db.prepare('INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(hmac('s:' + token), user.id, now(), now() + maxAge * 1000);
    setCookie(res, token, maxAge);
    audit(isNew ? 'signup' : 'login', req, { userId: user.id, email: ch.email });
    res.json({ ok: true, isNew });
  });

  app.post('/api/auth/logout', (req, res) => {
    const t = readCookie(req);
    if (t) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hmac('s:' + t));
    setCookie(res, '', 0);
    res.json({ ok: true });
  });

  app.get('/api/me', (req, res) => res.json({ user: req.user ? { email: req.user.email, plan: req.user.plan, since: req.user.created_at } : null }));

  // --- personal cabinet: the user's financial model ---
  app.get('/api/model', needUser, (req, res) => {
    const row = db.prepare('SELECT json, updated_at FROM models WHERE user_id = ?').get(req.user.id);
    res.json(row ? { model: JSON.parse(row.json), updatedAt: row.updated_at } : { model: null });
  });
  app.put('/api/model', needUser, (req, res) => {
    const m = req.body?.model;
    if (!m || typeof m !== 'object' || !m.profile || !Array.isArray(m.incomes)) return res.status(400).json({ error: 'invalid_model' });
    const json = JSON.stringify(m);
    if (Buffer.byteLength(json) > cfg.limits.modelBytes) return res.status(413).json({ error: 'too_large' });
    db.prepare('INSERT INTO models(user_id,json,updated_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at').run(req.user.id, json, now());
    res.json({ ok: true });
  });
  app.delete('/api/account', needUser, (req, res) => {
    audit('account_deleted', req, { userId: req.user.id });
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id); // cascades to sessions and models
    db.prepare('DELETE FROM challenges WHERE email = ?').run(req.user.email);
    setCookie(res, '', 0);
    res.json({ ok: true });
  });
  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

  // --- static site ---
  const dist = __dirname;
  app.get('/healthz', (req, res) => res.json({ ok: true }));
  app.get('/thumb.png', (req, res) => res.set('Cache-Control', 'public, max-age=3600').sendFile(path.join(dist, 'thumb.png')));
  let indexHtml = null;
  app.get('*', (req, res) => {
    const f = path.join(dist, 'index.html');
    if (!fs.existsSync(f)) return res.status(500).send('Run "npm run build" first.');
    if (!indexHtml || !cfg.production) indexHtml = fs.readFileSync(f, 'utf8').replace(/%PUBLIC_URL%/g, cfg.publicUrl);
    res.set('Cache-Control', 'no-cache').type('html').send(indexHtml);
  });

  // housekeeping
  const sweep = () => {
    const t = now();
    db.prepare('DELETE FROM challenges WHERE created_at < ?').run(t - 24 * HOUR);
    db.prepare('DELETE FROM failures WHERE at < ?').run(t - 24 * HOUR);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
  };
  const timer = setInterval(sweep, HOUR); timer.unref();
  return app;
}

if (require.main === module) {
  if (cfg.production && !cfg.secret) { console.error('APP_SECRET must be set in production.'); process.exit(1); }
  if (cfg.production && !mailer.configured()) { console.error('SMTP settings must be set in production (see .env.example).'); process.exit(1); }
  const secret = cfg.secret || crypto.randomBytes(32).toString('hex');
  if (!cfg.secret) console.warn('APP_SECRET not set — using a temporary secret (sessions reset on restart).');
  const db = dbm.open(dbm.defaultPath());
  createApp({ db, secret }).listen(cfg.port, () => console.log(`FMA running on ${cfg.publicUrl} (port ${cfg.port}, login mode ${cfg.loginMode}, mail ${mailer.configured() ? 'SMTP' : 'console (dev)'})`));
}

module.exports = { createApp };
