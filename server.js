const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
require('dotenv').config();

const app = express();
app.set('trust proxy', 1);
const runtimeLogs = [];
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'robotech.db');
const SESSION_DAYS = 7;
const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const MAIL_FROM = process.env.MAIL_FROM || process.env.SMTP_USER;
const SMTP_CONFIGURED = Boolean(SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS && MAIL_FROM);
function recordLog(level, message) {
  runtimeLogs.unshift({ at: new Date().toISOString(), level, message: String(message).slice(0, 500) });
  if (runtimeLogs.length > 250) runtimeLogs.pop();
}
const mailer = SMTP_HOST ? nodemailer.createTransport({
  host: SMTP_HOST,
  port: SMTP_PORT,
  secure: process.env.SMTP_SECURE === 'true',
  auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined
}) : null;

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('Could not connect to SQLite database:', err.message);
    process.exit(1);
  }
  db.run('PRAGMA foreign_keys = ON');
  console.log(`SQLite ready: ${DB_PATH}`);
});

const run = (sql, params = []) => new Promise((resolve, reject) => {
  db.run(sql, params, function (error) {
    if (error) reject(error);
    else resolve({ lastID: this.lastID, changes: this.changes });
  });
});
const get = (sql, params = []) => new Promise((resolve, reject) => {
  db.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
});
const all = (sql, params = []) => new Promise((resolve, reject) => {
  db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
});
const hashPassword = (password, salt = crypto.randomBytes(16).toString('hex')) => new Promise((resolve, reject) => {
  crypto.scrypt(password, salt, 64, (error, key) => error ? reject(error) : resolve(`${salt}:${key.toString('hex')}`));
});
const verifyPassword = async (password, stored) => {
  const [salt, key] = String(stored || '').split(':');
  if (!salt || !key) return false;
  const candidate = Buffer.from(await hashPassword(password, salt).then((value) => value.split(':')[1]), 'hex');
  const expected = Buffer.from(key, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
};

async function initializeDatabase() {
  await run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'technician', 'customer')),
    approved INTEGER NOT NULL DEFAULT 1,
    email_verified INTEGER NOT NULL DEFAULT 1,
    suspended INTEGER NOT NULL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  const userColumns = await all('PRAGMA table_info(users)');
  if (!userColumns.some((column) => column.name === 'email_verified')) {
    await run('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1');
  }
  if (!userColumns.some((column) => column.name === 'suspended')) {
    await run('ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0');
  }
  await run(`CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS email_verification_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    code_salt TEXT,
    attempts INTEGER NOT NULL DEFAULT 0
  )`);
  const verificationColumns = await all('PRAGMA table_info(email_verification_tokens)');
  if (!verificationColumns.some((column) => column.name === 'code_salt')) {
    await run('ALTER TABLE email_verification_tokens ADD COLUMN code_salt TEXT');
  }
  if (!verificationColumns.some((column) => column.name === 'attempts')) {
    await run('ALTER TABLE email_verification_tokens ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0');
  }
  await run(`CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    code_salt TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(`CREATE TABLE IF NOT EXISTS service_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT UNIQUE,
    customer TEXT NOT NULL,
    area TEXT,
    service TEXT,
    technician TEXT,
    phone TEXT,
    status TEXT DEFAULT 'Pending',
    tone TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  const orderColumns = await all('PRAGMA table_info(service_orders)');
  if (!orderColumns.some((column) => column.name === 'phone')) {
    await run('ALTER TABLE service_orders ADD COLUMN phone TEXT');
  }
  await run(`CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id TEXT NOT NULL REFERENCES service_orders(order_id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price INTEGER NOT NULL
  )`);
  await run(`CREATE TABLE IF NOT EXISTS technicians (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    initials TEXT,
    skill TEXT,
    jobs INTEGER DEFAULT 0,
    capacity INTEGER DEFAULT 0
  )`);
  await run(`CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    area TEXT,
    phone TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(`CREATE TABLE IF NOT EXISTS store_products (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price INTEGER NOT NULL CHECK (price > 0),
    image_url TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  await run(`CREATE TABLE IF NOT EXISTS service_catalog (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    description TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);

  const orders = [
    ['SO-2483', 'Acme Offices', 'Kilimani, Nairobi', 'CCTV Installation', 'Unassigned', 'Pending', 'pending'],
    ['SO-2482', 'Grace Wambui', 'Runda, Nairobi', 'Solar Installation', 'Peter Mwangi', 'Scheduled', 'scheduled'],
    ['SO-2481', 'Greenline Apartments', 'Westlands, Nairobi', 'Access Control', 'Wanjiku Njeri', 'In Progress', 'progress'],
    ['SO-2480', 'David Ochieng', 'Thika, Kiambu', 'Networking', 'Brian Kiptoo', 'Assigned', 'assigned']
  ];
  for (const order of orders) {
    await run(`INSERT OR IGNORE INTO service_orders (order_id, customer, area, service, technician, status, tone)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, order);
  }
  const technicians = [
    ['Wanjiku Njeri', 'WN', 'CCTV · Access control', 4, 78],
    ['Peter Mwangi', 'PM', 'Solar · Electrical', 3, 58],
    ['Brian Kiptoo', 'BK', 'Networking · Fiber', 5, 91],
    ['Mary Akinyi', 'MA', 'IT · Smart home', 2, 42]
  ];
  for (const technician of technicians) {
    await run('INSERT OR IGNORE INTO technicians (name, initials, skill, jobs, capacity) VALUES (?, ?, ?, ?, ?)', technician);
  }
  const products = [
    ['camera-4mp', '4MP CCTV Camera', 'Security', 'Clear 4MP surveillance for homes and businesses.', 8500],
    ['nvr-8ch', '8-Channel Network Recorder', 'Security', 'Record and manage up to eight network cameras.', 26500],
    ['solar-1kw', '1kW Solar Starter Kit', 'Power', 'A practical starter kit for reliable backup power.', 78500],
    ['wifi-router', 'Dual-Band Wi-Fi Router', 'Networking', 'Fast dual-band Wi-Fi for connected homes and offices.', 6200],
    ['cat6-box', 'Cat6 Cable Box · 305m', 'Networking', '305 metres of Cat6 cable for structured installations.', 19800],
    ['access-kit', 'Smart Access Control Kit', 'Security', 'Keyless access control for doors and small sites.', 34200]
  ];
  for (const product of products) {
    await run(`INSERT OR IGNORE INTO store_products (id, name, category, description, price)
      VALUES (?, ?, ?, ?, ?)`, product);
  }
  const services = [
    ['CCTV Installation', 'CCTV planning, installation and monitoring setup.'],
    ['Solar Installation', 'Solar sizing, installation and backup power commissioning.'],
    ['Networking', 'Structured cabling, Wi-Fi coverage and fiber connectivity.'],
    ['Access Control', 'Access control planning and installation.'],
    ['Electrical Installation', 'Electrical upgrades, repairs and commissioning.'],
    ['IT Support', 'Practical IT setup and ongoing technical support.']
  ];
  for (const service of services) {
    await run('INSERT OR IGNORE INTO service_catalog (name, description) VALUES (?, ?)', service);
  }

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword && !adminPassword.startsWith('SET_') && !adminPassword.startsWith('replace-with-')) {
    const existing = await get('SELECT id FROM users WHERE email = ?', [adminEmail]);
    if (!existing) {
      await run('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)', [
        process.env.ADMIN_NAME || 'Robotech Administrator', adminEmail, await hashPassword(adminPassword), 'admin'
      ]);
      console.log(`Initial administrator created for ${adminEmail}`);
    }
  }
}

app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/data', (req, res) => res.sendStatus(404));
app.use(express.static(__dirname));
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/') || req.path === '/api/admin/logs') return next();
  const startedAt = Date.now();
  res.on('finish', () => {
    recordLog(res.statusCode >= 500 ? 'error' : 'info',
      `${req.method} ${req.path} ${res.statusCode} ${Date.now() - startedAt}ms`);
  });
  next();
});

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
async function createVerificationCode(userId) {
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const codeHash = (await hashPassword(code, salt)).split(':')[1];
  await run('INSERT INTO email_verification_tokens (token_hash, user_id, expires_at, code_salt, attempts) VALUES (?, ?, ?, ?, 0)',
    [codeHash, userId, expiresAt, salt]);
  return code;
}
async function sendVerificationEmail(email, name, code) {
  if (!mailer || !SMTP_CONFIGURED) {
    if (process.env.NODE_ENV === 'production') throw new Error('Verification email is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS, and MAIL_FROM in .env.');
    console.log(`Development verification code for ${email}: ${code}`);
    return false;
  }
  await mailer.sendMail({
    from: MAIL_FROM,
    to: email,
    subject: 'Your Robotech verification code',
    text: `Hello ${name}, your Robotech verification code is ${code}. It expires in 10 minutes.`,
    html: `<p>Hello ${String(name).replace(/[&<>"']/g, '')},</p><p>Your Robotech verification code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>This code expires in 10 minutes.</p>`
  });
  return true;
}
async function sendPasswordResetEmail(email, name, code) {
  if (!mailer || !SMTP_CONFIGURED) {
    if (process.env.NODE_ENV === 'production') throw new Error('Password recovery email is not configured.');
    console.log(`Development password reset code for ${email}: ${code}`);
    return false;
  }
  await mailer.sendMail({
    from: MAIL_FROM,
    to: email,
    subject: 'Your Robotech password reset code',
    text: `Hello ${name}, your Robotech password reset code is ${code}. It expires in 10 minutes. If you did not request this, ignore this email.`,
    html: `<p>Hello ${String(name).replace(/[&<>"']/g, '')},</p><p>Your Robotech password reset code is:</p><p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p><p>This code expires in 10 minutes. If you did not request this, ignore this email.</p>`
  });
  return true;
}
async function createPasswordResetCode(userId) {
  const code = String(crypto.randomInt(100000, 1000000));
  const salt = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const codeHash = (await hashPassword(code, salt)).split(':')[1];
  await run('INSERT INTO password_reset_tokens (token_hash, user_id, expires_at, code_salt) VALUES (?, ?, ?, ?)',
    [codeHash, userId, expiresAt, salt]);
  return code;
}
function authRequired(req, res, next) {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '') || req.cookies?.robotech_session;
  if (!token) return res.status(401).json({ error: 'Please sign in.' });
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  asyncRoute(async () => {
    const user = await get(`SELECT users.id, users.name, users.email, users.role, users.approved, users.email_verified, users.suspended
      FROM sessions JOIN users ON users.id = sessions.user_id
      WHERE sessions.token_hash = ? AND sessions.expires_at > datetime('now')`, [tokenHash]);
    if (!user || !user.email_verified || !user.approved || user.suspended) return res.status(401).json({ error: 'Session expired or account not verified, approved, or active.' });
    req.user = user;
    next();
  })(req, res, next);
}
const allowRoles = (...roles) => (req, res, next) => roles.includes(req.user.role)
  ? next()
  : res.status(403).json({ error: 'You do not have permission to do that.' });

app.get('/health', (req, res) => res.json({ status: 'ok', platform: process.platform, uptime: process.uptime() }));
app.get('/api/health', (req, res) => res.json({ status: 'ok', platform: process.platform, uptime: process.uptime() }));

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const requestedRole = req.body.role === 'technician' ? 'technician' : 'customer';
  if (name.length < 2 || !/^\S+@\S+\.\S+$/.test(email) || password.length < 10) {
    return res.status(400).json({ error: 'Enter your name, a valid email, and a password of at least 10 characters.' });
  }
  if (password.length > 128) return res.status(400).json({ error: 'Password must be 128 characters or fewer.' });
  if (process.env.NODE_ENV === 'production' && (!mailer || !SMTP_CONFIGURED)) {
    return res.status(503).json({ error: 'Account verification email is not configured. Please contact the site administrator.' });
  }
  const passwordHash = await hashPassword(password);
  try {
    const result = await run('INSERT INTO users (name, email, password_hash, role, approved, email_verified) VALUES (?, ?, ?, ?, ?, 0)',
      [name, email, passwordHash, requestedRole, requestedRole === 'customer' ? 1 : 0]);
    const verificationCode = await createVerificationCode(result.lastID);
    let emailSent;
    try {
      emailSent = await sendVerificationEmail(email, name, verificationCode);
    } catch (error) {
      await run('DELETE FROM users WHERE id = ?', [result.lastID]);
      throw error;
    }
    const message = requestedRole === 'technician'
      ? 'Enter the six-digit code sent to your email within 10 minutes. Your application will then wait for admin approval.'
      : 'Enter the six-digit code sent to your email within 10 minutes to finish creating your account.';
    res.status(201).json({ pending: true, message, ...(emailSent ? {} : { verificationCode }) });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'An account with that email already exists.' });
    if (error.message.includes('Verification email is not configured')) return res.status(503).json({ error: error.message });
    throw error;
  }
}));

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString().replace('T', ' ').slice(0, 19);
  await run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', [tokenHash, userId, expires]);
  return token;
}
const publicUser = ({ id, name, email, role }) => ({ id, name, email, role });

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (password.length > 128) return res.status(400).json({ error: 'Invalid email or password.' });
  const user = await get('SELECT * FROM users WHERE email = ?', [email]);
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  if (user.suspended) return res.status(403).json({ error: 'This account has been suspended. Contact Robotech support.' });
  if (!user.email_verified) return res.status(403).json({ error: 'Verify your email address before signing in.' });
  if (!user.approved) return res.status(403).json({ error: 'Your technician account is waiting for administrator approval.' });
  res.json({ token: await createSession(user.id), user: publicUser(user) });
}));

app.post('/api/auth/forgot-password', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  if (process.env.NODE_ENV === 'production' && !SMTP_CONFIGURED) {
    return res.status(503).json({ error: 'Password recovery email is not configured. Contact the administrator.' });
  }
  const genericMessage = 'If a verified account exists for that email, a password reset code has been sent.';
  const user = await get('SELECT id, name, email FROM users WHERE email = ? AND email_verified = 1', [email]);
  if (!user) return res.json({ message: genericMessage });

  const recentRequest = await get(`SELECT created_at FROM password_reset_tokens
    WHERE user_id = ? AND created_at > datetime('now', '-60 seconds')`, [user.id]);
  if (recentRequest) return res.json({ message: genericMessage });

  await run('DELETE FROM password_reset_tokens WHERE user_id = ?', [user.id]);
  const code = await createPasswordResetCode(user.id);
  const emailSent = await sendPasswordResetEmail(user.email, user.name, code);
  res.json({ message: genericMessage, ...(!emailSent ? { developmentCode: code } : {}) });
}));

app.post('/api/auth/reset-password', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  const newPassword = String(req.body.newPassword || '');
  if (!/^\S+@\S+\.\S+$/.test(email) || !/^\d{6}$/.test(code) || newPassword.length < 10 || newPassword.length > 128) {
    return res.status(400).json({ error: 'Enter the account email, six-digit code, and a password between 10 and 128 characters.' });
  }
  const record = await get(`SELECT password_reset_tokens.user_id, password_reset_tokens.token_hash,
      password_reset_tokens.code_salt, password_reset_tokens.attempts
    FROM password_reset_tokens JOIN users ON users.id = password_reset_tokens.user_id
    WHERE users.email = ? AND password_reset_tokens.expires_at > datetime('now')`, [email]);
  if (!record || record.attempts >= 5) {
    return res.status(400).json({ error: 'That reset code is invalid or expired. Request a new code.' });
  }
  const candidate = Buffer.from((await hashPassword(code, record.code_salt)).split(':')[1], 'hex');
  const expected = Buffer.from(record.token_hash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    const attempts = record.attempts + 1;
    if (attempts >= 5) await run('DELETE FROM password_reset_tokens WHERE user_id = ?', [record.user_id]);
    else await run('UPDATE password_reset_tokens SET attempts = ? WHERE user_id = ?', [attempts, record.user_id]);
    return res.status(400).json({ error: attempts >= 5 ? 'Too many incorrect codes. Request a new reset code.' : `Incorrect code. ${5 - attempts} attempts remaining.` });
  }
  await run('UPDATE users SET password_hash = ? WHERE id = ?', [await hashPassword(newPassword), record.user_id]);
  await run('DELETE FROM password_reset_tokens WHERE user_id = ?', [record.user_id]);
  await run('DELETE FROM sessions WHERE user_id = ?', [record.user_id]);
  res.json({ reset: true, message: 'Password updated. Sign in with your new password.' });
}));

app.get('/api/auth/verify-email', asyncRoute(async (req, res) => {
  const token = String(req.query.token || '');
  if (!/^[a-f0-9]{64}$/.test(token)) return res.status(400).json({ error: 'Verification link is invalid or expired.' });
  const verification = await get(`SELECT user_id FROM email_verification_tokens
    WHERE token_hash = ? AND expires_at > datetime('now')`, [hashToken(token)]);
  if (!verification) return res.status(400).json({ error: 'Verification link is invalid or expired.' });
  await run('UPDATE users SET email_verified = 1 WHERE id = ?', [verification.user_id]);
  await run('DELETE FROM email_verification_tokens WHERE user_id = ?', [verification.user_id]);
  res.json({ verified: true, message: 'Email verified. You can now sign in.' });
}));

app.post('/api/auth/verify-email', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '').trim();
  if (!/^\S+@\S+\.\S+$/.test(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: 'Enter the email address and its six-digit verification code.' });
  }
  const record = await get(`SELECT email_verification_tokens.user_id, email_verification_tokens.token_hash,
      email_verification_tokens.code_salt, email_verification_tokens.attempts
    FROM email_verification_tokens JOIN users ON users.id = email_verification_tokens.user_id
    WHERE users.email = ? AND email_verification_tokens.expires_at > datetime('now')`, [email]);
  if (!record || !record.code_salt || record.attempts >= 5) {
    return res.status(400).json({ error: 'That code is invalid or expired. Request a new code.' });
  }
  const candidate = Buffer.from((await hashPassword(code, record.code_salt)).split(':')[1], 'hex');
  const expected = Buffer.from(record.token_hash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    const attempts = record.attempts + 1;
    if (attempts >= 5) await run('DELETE FROM email_verification_tokens WHERE user_id = ?', [record.user_id]);
    else await run('UPDATE email_verification_tokens SET attempts = ? WHERE user_id = ?', [attempts, record.user_id]);
    return res.status(400).json({ error: attempts >= 5 ? 'Too many incorrect codes. Register again to request a new code.' : `Incorrect code. ${5 - attempts} attempts remaining.` });
  }
  await run('UPDATE users SET email_verified = 1 WHERE id = ?', [record.user_id]);
  await run('DELETE FROM email_verification_tokens WHERE user_id = ?', [record.user_id]);
  res.json({ verified: true, message: 'Email verified. You can now sign in.' });
}));

app.post('/api/auth/resend-verification', asyncRoute(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'Enter a valid registration email.' });
  const user = await get('SELECT id, name, email, email_verified FROM users WHERE email = ?', [email]);
  if (!user || user.email_verified) return res.json({ message: 'If that account needs verification, a new code has been sent.' });
  if (process.env.NODE_ENV === 'production' && !SMTP_CONFIGURED) {
    return res.status(503).json({ error: 'Email sending is not configured. Contact the site administrator.' });
  }
  await run('DELETE FROM email_verification_tokens WHERE user_id = ?', [user.id]);
  const code = await createVerificationCode(user.id);
  const emailSent = await sendVerificationEmail(user.email, user.name, code);
  res.json({ message: 'A new verification code was sent.', ...(!emailSent ? { verificationCode: code } : {}) });
}));

app.get('/api/auth/me', authRequired, (req, res) => res.json({ user: publicUser(req.user) }));
app.post('/api/auth/logout', authRequired, asyncRoute(async (req, res) => {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (token) await run('DELETE FROM sessions WHERE token_hash = ?', [crypto.createHash('sha256').update(token).digest('hex')]);
  res.json({ ok: true });
}));

app.get('/api/orders', authRequired, asyncRoute(async (req, res) => {
  if (req.user.role === 'admin') return res.json(await all('SELECT * FROM service_orders ORDER BY created_at DESC'));
  if (req.user.role === 'technician') {
    return res.json(await all('SELECT * FROM service_orders WHERE technician = ? ORDER BY created_at DESC', [req.user.name]));
  }
  res.json(await all('SELECT * FROM service_orders WHERE customer = ? ORDER BY created_at DESC', [req.user.name]));
}));
app.get('/api/technicians', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all(`SELECT technicians.*, users.id AS user_id, COALESCE(users.suspended, 0) AS suspended
    FROM technicians LEFT JOIN users ON users.id = (
      SELECT id FROM users WHERE role = 'technician' AND lower(name) = lower(technicians.name) ORDER BY id DESC LIMIT 1
    ) ORDER BY technicians.name ASC`));
}));
app.post('/api/orders', authRequired, allowRoles('admin', 'customer'), asyncRoute(async (req, res) => {
  const customer = req.user.role === 'customer' ? req.user.name : String(req.body.customer || '').trim();
  const area = String(req.body.area || '').trim().slice(0, 120);
  const service = String(req.body.service || '').trim();
  if (!customer || !service) return res.status(400).json({ error: 'Customer and service are required.' });
  const availableService = await get('SELECT id FROM service_catalog WHERE name = ? COLLATE NOCASE AND active = 1', [service]);
  if (!availableService) return res.status(400).json({ error: 'Choose an active service from the service list.' });
  const orderId = `SO-${Date.now()}`;
  await run(`INSERT INTO service_orders (order_id, customer, area, service, technician, status, tone)
    VALUES (?, ?, ?, ?, 'Unassigned', 'Pending', 'pending')`, [orderId, customer, area || 'Nairobi', service]);
  res.status(201).json({ order_id: orderId, customer, area: area || 'Nairobi', service, technician: 'Unassigned', status: 'Pending', tone: 'pending' });
}));
app.get('/api/store/products', asyncRoute(async (req, res) => {
  res.json(await all(`SELECT id, name, category, description, price, image_url
    FROM store_products WHERE active = 1 ORDER BY created_at DESC`));
}));
app.get('/api/store/services', asyncRoute(async (req, res) => {
  res.json(await all('SELECT id, name, description FROM service_catalog WHERE active = 1 ORDER BY name'));
}));
app.get('/api/store/orders', authRequired, allowRoles('customer'), asyncRoute(async (req, res) => {
  const rows = await all(`SELECT service_orders.order_id, service_orders.status, service_orders.created_at,
      order_items.product_id, order_items.product_name, order_items.quantity, order_items.unit_price
    FROM service_orders JOIN order_items ON order_items.order_id = service_orders.order_id
    WHERE service_orders.customer = ? ORDER BY service_orders.created_at DESC`, [req.user.name]);
  res.json(rows);
}));
app.post('/api/store/orders', authRequired, allowRoles('customer'), asyncRoute(async (req, res) => {
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  const area = String(req.body.area || '').trim().slice(0, 120);
  const phone = String(req.body.phone || '').trim().slice(0, 40);
  if (!items.length || items.length > 20 || !area || !phone) {
    return res.status(400).json({ error: 'Your cart, phone number, and delivery area are required.' });
  }
  const quantities = new Map();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 50) {
      return res.status(400).json({ error: 'Cart contains an invalid product or quantity.' });
    }
    quantities.set(item.id, (quantities.get(item.id) || 0) + item.quantity);
  }
  const normalized = [];
  for (const [productId, quantity] of quantities) {
    const product = await get(`SELECT id, name, price FROM store_products WHERE id = ? AND active = 1`, [productId]);
    if (!product || quantity > 50) return res.status(400).json({ error: 'Cart contains an unavailable product or quantity.' });
    normalized.push({ ...product, quantity });
  }
  const orderId = `WEB-${Date.now()}`;
  const total = normalized.reduce((sum, item) => sum + item.price * item.quantity, 0);
  await run('BEGIN IMMEDIATE');
  try {
    await run(`INSERT INTO service_orders (order_id, customer, area, service, technician, phone, status, tone)
      VALUES (?, ?, ?, ?, 'Unassigned', ?, 'Pending', 'pending')`, [orderId, req.user.name, area, 'Online product order', phone]);
    for (const item of normalized) {
      await run(`INSERT INTO order_items (order_id, product_id, product_name, quantity, unit_price)
        VALUES (?, ?, ?, ?, ?)`, [orderId, item.id, item.name, item.quantity, item.price]);
    }
    await run('COMMIT');
  } catch (error) {
    await run('ROLLBACK');
    throw error;
  }
  res.status(201).json({ orderId, status: 'Pending', total, currency: 'KES', items: normalized });
}));
app.patch('/api/orders/:orderId', authRequired, allowRoles('admin', 'technician'), asyncRoute(async (req, res) => {
  const { status, technician } = req.body;
  const hasTechnician = Object.prototype.hasOwnProperty.call(req.body, 'technician');
  if (!status && !hasTechnician) return res.status(400).json({ error: 'No update fields provided.' });
  const updates = [];
  const values = [];
  const statusTones = { Pending: 'pending', Scheduled: 'scheduled', 'In Progress': 'progress', Assigned: 'assigned', Completed: 'completed', Cancelled: 'cancelled' };
  if (status) {
    if (typeof status !== 'string' || !Object.prototype.hasOwnProperty.call(statusTones, status)) {
      return res.status(400).json({ error: 'Choose a valid order status.' });
    }
    updates.push('status = ?', 'tone = ?');
    values.push(status, statusTones[status]);
  }
  if (hasTechnician) {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can assign technicians.' });
    const assignedTechnician = String(technician || '').trim() || 'Unassigned';
    if (assignedTechnician !== 'Unassigned') {
      const available = await get(`SELECT technicians.name FROM technicians
        LEFT JOIN users ON users.id = (
          SELECT id FROM users WHERE role = 'technician' AND lower(name) = lower(technicians.name) ORDER BY id DESC LIMIT 1
        ) WHERE technicians.name = ? AND COALESCE(users.suspended, 0) = 0`, [assignedTechnician]);
      if (!available) return res.status(400).json({ error: 'Choose an active technician.' });
    }
    updates.push('technician = ?');
    values.push(assignedTechnician);
  }
  values.push(req.params.orderId);
  const assignment = req.user.role === 'technician' ? ' AND technician = ?' : '';
  if (req.user.role === 'technician') values.push(req.user.name);
  const result = await run(`UPDATE service_orders SET ${updates.join(', ')} WHERE order_id = ?${assignment}`, values);
  if (!result.changes) return res.status(404).json({ error: 'Order not found or not assigned to you.' });
  res.json({ updated: true, order_id: req.params.orderId });
}));
app.get('/api/admin/technician-applications', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all("SELECT id, name, email, created_at FROM users WHERE role = 'technician' AND approved = 0 ORDER BY created_at"));
}));
app.post('/api/admin/technicians/:id/approve', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const application = await get("SELECT id, name FROM users WHERE id = ? AND role = 'technician' AND approved = 0", [req.params.id]);
  if (!application) return res.status(404).json({ error: 'Technician application not found.' });
  await run('UPDATE users SET approved = 1 WHERE id = ?', [application.id]);
  await run('INSERT OR IGNORE INTO technicians (name, initials, skill, jobs, capacity) VALUES (?, ?, ?, 0, 0)',
    [application.name, application.name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase(), 'New technician']);
  res.json({ approved: true });
}));

app.get('/api/admin/customers', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all(`SELECT users.id, users.name, users.email, users.email_verified, users.suspended, users.created_at,
      COUNT(service_orders.id) AS order_count,
      (SELECT service_orders.service FROM service_orders WHERE lower(service_orders.customer) = lower(users.name)
        ORDER BY service_orders.created_at DESC LIMIT 1) AS last_service,
      (SELECT service_orders.area FROM service_orders WHERE lower(service_orders.customer) = lower(users.name)
        ORDER BY service_orders.created_at DESC LIMIT 1) AS last_area,
      (SELECT service_orders.phone FROM service_orders WHERE lower(service_orders.customer) = lower(users.name)
        AND service_orders.phone IS NOT NULL AND service_orders.phone != ''
        ORDER BY service_orders.created_at DESC LIMIT 1) AS last_phone
    FROM users LEFT JOIN service_orders ON lower(service_orders.customer) = lower(users.name)
    WHERE users.role = 'customer' GROUP BY users.id ORDER BY users.created_at DESC`));
}));
app.get('/api/admin/orders', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all(`SELECT service_orders.*,
      (SELECT email FROM users WHERE lower(name) = lower(service_orders.customer) ORDER BY id DESC LIMIT 1) AS customer_email,
      (SELECT GROUP_CONCAT(product_name || ' × ' || quantity, ', ') FROM order_items WHERE order_items.order_id = service_orders.order_id) AS items
    FROM service_orders ORDER BY created_at DESC`));
}));
app.get('/api/admin/technicians', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all(`SELECT technicians.*, users.id AS user_id, users.email,
      COALESCE(users.suspended, 0) AS suspended
    FROM technicians LEFT JOIN users ON users.id = (
      SELECT id FROM users WHERE role = 'technician' AND lower(name) = lower(technicians.name) ORDER BY id DESC LIMIT 1
    ) ORDER BY technicians.name ASC`));
}));
app.post('/api/admin/technicians', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const skill = String(req.body.skill || '').trim();
  if (name.length < 2 || name.length > 100 || !/^\S+@\S+\.\S+$/.test(email) || skill.length < 2 || skill.length > 200) {
    return res.status(400).json({ error: 'Enter a name, valid email, and skills (2–200 characters).' });
  }
  const temporaryPassword = crypto.randomBytes(32).toString('hex');
  const passwordHash = await hashPassword(temporaryPassword);
  const initials = name.split(/\s+/).map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  await run('BEGIN IMMEDIATE');
  let user;
  try {
    const existing = await get('SELECT id FROM users WHERE email = ?', [email]);
    const duplicateName = await get('SELECT id FROM technicians WHERE lower(name) = lower(?)', [name]);
    const existingTechnicianAccount = await get("SELECT id FROM users WHERE role = 'technician' AND lower(name) = lower(?)", [name]);
    if (existing || existingTechnicianAccount) {
      await run('ROLLBACK');
      return res.status(409).json({ error: 'That email or technician name is already in use.' });
    }
    user = await run(`INSERT INTO users (name, email, password_hash, role, approved, email_verified)
      VALUES (?, ?, ?, 'technician', 1, 1)`, [name, email, passwordHash]);
    if (duplicateName) {
      await run('UPDATE technicians SET skill = ?, initials = ? WHERE id = ?', [skill, initials, duplicateName.id]);
    } else {
      await run('INSERT INTO technicians (name, initials, skill, jobs, capacity) VALUES (?, ?, ?, 0, 0)',
        [name, initials, skill]);
    }
    await run('COMMIT');
  } catch (error) {
    await run('ROLLBACK');
    if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'That email or technician name is already in use.' });
    throw error;
  }
  recordLog('info', `Administrator added technician account ${email}`);
  res.status(201).json({ id: user.lastID, name, email, skill });
}));
app.patch('/api/admin/technicians/:id', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const skill = String(req.body.skill || '').trim();
  if (skill.length < 2 || skill.length > 200) return res.status(400).json({ error: 'Skills must be between 2 and 200 characters.' });
  const result = await run('UPDATE technicians SET skill = ? WHERE id = ?', [skill, req.params.id]);
  if (!result.changes) return res.status(404).json({ error: 'Technician not found.' });
  res.json({ updated: true });
}));
app.post('/api/admin/users/:id/suspend', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const user = await get('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
  if (!user || user.role === 'admin') return res.status(404).json({ error: 'Customer or technician account not found.' });
  const suspended = req.body.suspended === true;
  await run('UPDATE users SET suspended = ? WHERE id = ?', [suspended ? 1 : 0, user.id]);
  if (suspended) await run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
  recordLog('info', `Administrator ${suspended ? 'suspended' : 'reactivated'} user ${user.id}`);
  res.json({ suspended });
}));
app.get('/api/admin/products', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all('SELECT * FROM store_products ORDER BY active DESC, name ASC'));
}));
app.post('/api/admin/products', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const description = String(req.body.description || '').trim();
  const price = Number(req.body.price);
  const imageUrl = String(req.body.image_url || '').trim();
  if (name.length < 2 || name.length > 120 || !category || category.length > 60 || description.length > 500
      || !Number.isSafeInteger(price) || price <= 0 || price > 100000000
      || (imageUrl && !/^https:\/\//i.test(imageUrl))) {
    return res.status(400).json({ error: 'Enter a product name, category, valid KES price, and optional HTTPS image URL.' });
  }
  const id = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'product'}-${crypto.randomBytes(3).toString('hex')}`;
  await run(`INSERT INTO store_products (id, name, category, description, price, image_url)
    VALUES (?, ?, ?, ?, ?, ?)`, [id, name, category, description, price, imageUrl]);
  res.status(201).json({ id, name, category, description, price, image_url: imageUrl, active: 1 });
}));
app.patch('/api/admin/products/:id', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const description = String(req.body.description || '').trim();
  const price = Number(req.body.price);
  const imageUrl = String(req.body.image_url || '').trim();
  if (name.length < 2 || name.length > 120 || !category || category.length > 60 || description.length > 500
      || !Number.isSafeInteger(price) || price <= 0 || price > 100000000
      || (imageUrl && !/^https:\/\//i.test(imageUrl))) {
    return res.status(400).json({ error: 'Enter a product name, category, valid KES price, and optional HTTPS image URL.' });
  }
  const result = await run(`UPDATE store_products SET name = ?, category = ?, description = ?, price = ?, image_url = ?
    WHERE id = ?`, [name, category, description, price, imageUrl, req.params.id]);
  if (!result.changes) return res.status(404).json({ error: 'Product not found.' });
  res.json({ updated: true });
}));
app.post('/api/admin/products/:id/archive', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const active = req.body.active === true ? 1 : 0;
  const result = await run('UPDATE store_products SET active = ? WHERE id = ?', [active, req.params.id]);
  if (!result.changes) return res.status(404).json({ error: 'Product not found.' });
  res.json({ active: Boolean(active) });
}));
app.get('/api/admin/services', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  res.json(await all('SELECT * FROM service_catalog ORDER BY active DESC, name ASC'));
}));
app.post('/api/admin/services', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const description = String(req.body.description || '').trim();
  if (name.length < 2 || name.length > 100 || description.length > 500) {
    return res.status(400).json({ error: 'Enter a service name (2–100 characters) and description (up to 500 characters).' });
  }
  try {
    const result = await run('INSERT INTO service_catalog (name, description) VALUES (?, ?)', [name, description]);
    res.status(201).json({ id: result.lastID, name, description, active: 1 });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'A service with that name already exists.' });
    throw error;
  }
}));
app.patch('/api/admin/services/:id', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const description = String(req.body.description || '').trim();
  if (name.length < 2 || name.length > 100 || description.length > 500) {
    return res.status(400).json({ error: 'Enter a service name (2–100 characters) and description (up to 500 characters).' });
  }
  try {
    const result = await run('UPDATE service_catalog SET name = ?, description = ? WHERE id = ?', [name, description, req.params.id]);
    if (!result.changes) return res.status(404).json({ error: 'Service not found.' });
    res.json({ updated: true });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ error: 'A service with that name already exists.' });
    throw error;
  }
}));
app.post('/api/admin/services/:id/archive', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const active = req.body.active === true ? 1 : 0;
  const result = await run('UPDATE service_catalog SET active = ? WHERE id = ?', [active, req.params.id]);
  if (!result.changes) return res.status(404).json({ error: 'Service not found.' });
  res.json({ active: Boolean(active) });
}));
app.get('/api/admin/logs', authRequired, allowRoles('admin'), (req, res) => {
  res.json(runtimeLogs);
});

app.get('/api/summary', authRequired, allowRoles('admin'), asyncRoute(async (req, res) => {
  const rows = await all(`SELECT COUNT(*) AS total_orders,
    SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending,
    SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completed FROM service_orders`);
  res.json(rows[0]);
}));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'customer.html')));
app.get('/customer', (req, res) => res.sendFile(path.join(__dirname, 'customer.html')));
app.get('/technician', (req, res) => res.sendFile(path.join(__dirname, 'technician.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html')));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.use((error, req, res, next) => {
  recordLog('error', `${req.method} ${req.path}: ${error.message}`);
  console.error(error);
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

initializeDatabase().then(() => {
  app.listen(PORT, HOST, () => {
    recordLog('info', `Robotech app running on http://${HOST}:${PORT}`);
    console.log(`Robotech app running on http://${HOST}:${PORT}`);
  });
}).catch((error) => {
  console.error('Database initialization failed:', error);
  process.exit(1);
});

process.on('SIGINT', () => db.close(() => process.exit(0)));