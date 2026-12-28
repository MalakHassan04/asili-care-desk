// Asili & Ruhdies tasks — small server: logins, team accounts, and a document store for tasks, comments and history.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const TEAMS = ['pr', 'graphic', 'fashion', 'content', 'creative'];
const ROLES = ['team', 'manager', 'owner'];
// Collections the page may use. config: settings only brand managers change.
const COLS = new Set(['tasks', 'comments', 'activity', 'config']);

let cs = process.env.DATABASE_URL || '';
let ssl = false;
if (/sslmode=(require|prefer|verify-ca|verify-full|no-verify)/.test(cs)) {
  ssl = { rejectUnauthorized: false };
  cs = cs.replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, '$1').replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, '$1').replace(/[?&]$/, '');
}
const pool = new Pool({ connectionString: cs, ssl, max: 5 });
// DB_SCHEMA keeps this site's tables in their own section of the database, so several sites can share one database
// (e.g. one Supabase project). Leave it empty to use the default section.
const DB_SCHEMA = String(process.env.DB_SCHEMA || '').toLowerCase().replace(/[^a-z0-9_]/g, '');
pool.on('connect', c => { if (DB_SCHEMA) c.query(`set search_path to "${DB_SCHEMA}", public`).catch(() => {}); });
pool.on('error', e => console.error('Database connection error', e.message));
const q = (text, params) => pool.query(text, params);

async function setup() {
  if (DB_SCHEMA) {
    // Create the section only if it is missing: the site's database account may not be allowed to create sections.
    const { rows } = await q(`select 1 from pg_namespace where nspname = $1`, [DB_SCHEMA]);
    if (!rows[0]) await q(`create schema "${DB_SCHEMA}"`);
  }
  await q(`create table if not exists users (
    email text primary key, name text not null, role text not null default 'team',
    team text not null default '', title text not null default '',
    pass_hash text not null, created_at timestamptz not null default now())`);
  await q(`create table if not exists sessions (
    token text primary key, email text not null references users(email) on delete cascade,
    expires_at timestamptz not null)`);
  await q(`create table if not exists docs (
    col text not null, id text not null, data jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now(), primary key (col, id))`);
  await q(`create index if not exists docs_col_updated on docs (col, updated_at desc)`);
  // First-run accounts: SEED_USERS is JSON [{email,name,role,team,title,hash}] (bcrypt hashes, never plain passwords).
  let seed = [];
  try { seed = JSON.parse(process.env.SEED_USERS || '[]'); } catch (e) { console.error('SEED_USERS is not valid JSON'); }
  for (const u of seed) {
    if (!u.email || !u.hash) continue;
    await q(`insert into users(email, name, role, team, title, pass_hash) values (lower($1), $2, $3, $4, $5, $6) on conflict (email) do nothing`,
      [u.email, u.name || u.email, ROLES.includes(u.role) ? u.role : 'team', TEAMS.includes(u.team) ? u.team : '', String(u.title || '').slice(0, 40), u.hash]);
  }
  await q(`delete from sessions where expires_at < now()`);
  // Close these tables to any public database API (e.g. Supabase's). The site itself connects as the owner and is not affected.
  for (const t of ["users", "sessions", "docs"]) { try { await q(`alter table ${t} enable row level security`); } catch (e) { console.error('Could not lock table', t, e.message); } }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '300kb' }));
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY' });
  next();
});

function cookie(req, name) {
  const m = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(name + '='));
  return m ? decodeURIComponent(m.slice(name.length + 1)) : null;
}
function setSession(res, token, maxAgeSec) {
  res.set('Set-Cookie', `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`);
}
async function auth(req, res, next) {
  const t = cookie(req, 'sid');
  if (!t) return res.status(401).json({ error: 'signin' });
  const { rows } = await q(`select u.email, u.name, u.role, u.team, u.title from sessions s join users u on u.email = s.email where s.token = $1 and s.expires_at > now()`, [t]);
  if (!rows[0]) return res.status(401).json({ error: 'signin' });
  req.user = rows[0];
  next();
}
const isManager = u => ['manager', 'owner'].includes(u.role);
const manager = (req, res, next) => isManager(req.user) ? next() : res.status(403).json({ error: 'Only managers can do this.' });
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Sign-in throttling: 10 tries per 15 minutes per email and per address.
const tries = new Map();
function tooMany(key) {
  const now = Date.now(), t = (tries.get(key) || []).filter(x => now - x < 15 * 60e3);
  tries.set(key, t);
  return t.length >= 10;
}
function note(key) { (tries.get(key) || tries.set(key, []).get(key)).push(Date.now()); }

app.post('/api/login', wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), pw = String(req.body.password || '');
  const keys = ['e:' + email, 'ip:' + req.ip];
  if (keys.some(tooMany)) return res.status(429).json({ error: 'Too many tries. Wait 15 minutes and try again.' });
  const { rows } = await q(`select email, pass_hash from users where email = $1`, [email]);
  const ok = rows[0] && await bcrypt.compare(pw, rows[0].pass_hash);
  if (!ok) { keys.forEach(note); return res.status(401).json({ error: 'Wrong email or password.' }); }
  const token = crypto.randomBytes(32).toString('hex');
  await q(`insert into sessions(token, email, expires_at) values ($1, $2, now() + interval '30 days')`, [token, email]);
  setSession(res, token, 30 * 86400);
  res.json({ ok: true });
}));
app.post('/api/logout', wrap(async (req, res) => {
  const t = cookie(req, 'sid');
  if (t) await q(`delete from sessions where token = $1`, [t]);
  setSession(res, '', 0);
  res.json({ ok: true });
}));
app.get('/api/me', wrap(auth), (req, res) => res.json(req.user));
app.post('/api/password', wrap(auth), wrap(async (req, res) => {
  const cur = String(req.body.current || ''), nw = String(req.body.next || '');
  if (nw.length < 8) return res.status(400).json({ error: 'Use at least 8 characters.' });
  const { rows } = await q(`select pass_hash from users where email = $1`, [req.user.email]);
  if (!rows[0] || !await bcrypt.compare(cur, rows[0].pass_hash)) return res.status(400).json({ error: 'Your current password is not right.' });
  await q(`update users set pass_hash = $2 where email = $1`, [req.user.email, await bcrypt.hash(nw, 10)]);
  await q(`delete from sessions where email = $1 and token <> $2`, [req.user.email, cookie(req, 'sid')]);
  res.json({ ok: true });
}));

// Everyone signed in: the list of people to assign tasks to.
app.get('/api/people', wrap(auth), wrap(async (req, res) => {
  const { rows } = await q(`select name, role, team, title from users order by case role when 'owner' then 0 when 'manager' then 1 else 2 end, name`);
  res.json(rows);
}));

// ---- Document store used by the page (tasks, comments, activity, config) ----
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
const ID = /^[A-Za-z0-9_-]{1,80}$/;
function colOk(req, res) {
  const col = req.params.col;
  if (!COLS.has(col)) { res.status(404).json({ error: 'Unknown list.' }); return null; }
  return col;
}
// The server, not the page, says who wrote a comment or a history line.
function stamp(col, data, user) {
  if (col === 'comments' || col === 'activity') return { ...data, who: user.name, uid: user.email };
  return data;
}
function canWrite(col, method, user) {
  if (col === 'config') return isManager(user);
  if (col === 'tasks' && method === 'DELETE') return isManager(user);
  if ((col === 'comments' || col === 'activity') && method !== 'PUT') return isManager(user);
  return true;
}

app.get('/api/docs/:col', wrap(auth), wrap(async (req, res) => {
  const col = colOk(req, res); if (!col) return;
  const params = [col], where = ['col = $1'];
  if (req.query.f) {
    if (!FIELD.test(req.query.f)) return res.status(400).json({ error: 'Bad filter.' });
    params.push(String(req.query.v ?? '')); where.push(`data->>'${req.query.f}' = $${params.length}`);
  }
  let order = 'updated_at desc';
  if (req.query.order) {
    if (!FIELD.test(req.query.order)) return res.status(400).json({ error: 'Bad order.' });
    order = `data->'${req.query.order}' ${req.query.dir === 'desc' ? 'desc' : 'asc'} nulls last`;
  }
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 2000);
  const { rows } = await q(`select id, data from docs where ${where.join(' and ')} order by ${order} limit ${limit}`, params);
  res.json(rows);
}));
app.get('/api/doc/:col/:id', wrap(auth), wrap(async (req, res) => {
  const col = colOk(req, res); if (!col) return;
  const { rows } = await q(`select data from docs where col = $1 and id = $2`, [col, req.params.id]);
  res.json({ data: rows[0] ? rows[0].data : null });
}));
app.put('/api/doc/:col/:id', wrap(auth), wrap(async (req, res) => {
  const col = colOk(req, res); if (!col) return;
  if (!ID.test(req.params.id)) return res.status(400).json({ error: 'Bad id.' });
  if (!canWrite(col, 'PUT', req.user)) return res.status(403).json({ error: 'Only managers can change this.' });
  if (col === 'comments' || col === 'activity') {
    const { rows } = await q(`select 1 from docs where col = $1 and id = $2`, [col, req.params.id]);
    if (rows[0]) return res.status(409).json({ error: 'Already saved.' });
  }
  const data = stamp(col, req.body && typeof req.body === 'object' ? req.body : {}, req.user);
  await q(`insert into docs(col, id, data) values ($1, $2, $3) on conflict (col, id) do update set data = excluded.data, updated_at = now()`, [col, req.params.id, JSON.stringify(data)]);
  res.json({ ok: true });
}));
app.patch('/api/doc/:col/:id', wrap(auth), wrap(async (req, res) => {
  const col = colOk(req, res); if (!col) return;
  if (!canWrite(col, 'PATCH', req.user)) return res.status(403).json({ error: 'Only managers can change this.' });
  const r = await q(`update docs set data = data || $3::jsonb, updated_at = now() where col = $1 and id = $2`, [col, req.params.id, JSON.stringify(req.body || {})]);
  if (!r.rowCount) return res.status(404).json({ error: 'That task no longer exists.' });
  res.json({ ok: true });
}));
app.delete('/api/doc/:col/:id', wrap(auth), wrap(async (req, res) => {
  const col = colOk(req, res); if (!col) return;
  if (!canWrite(col, 'DELETE', req.user)) return res.status(403).json({ error: 'Only managers can delete tasks.' });
  await q(`delete from docs where col = $1 and id = $2`, [col, req.params.id]);
  res.json({ ok: true });
}));

// ---- Team accounts (managers and the owner) ----
const newPw = () => crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 10);
const cleanUser = b => ({
  name: String(b.name || '').trim().slice(0, 60),
  role: ROLES.includes(b.role) ? b.role : 'team',
  team: TEAMS.includes(b.team) ? b.team : '',
  title: String(b.title || '').trim().slice(0, 40)
});
app.get('/api/users', wrap(auth), manager, wrap(async (req, res) => {
  const { rows } = await q(`select email, name, role, team, title from users order by case role when 'owner' then 0 when 'manager' then 1 else 2 end, name`);
  res.json(rows);
}));
app.post('/api/users', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), u = cleanUser(req.body);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !u.name) return res.status(400).json({ error: 'Give a name and a valid email.' });
  if (u.role === 'owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only the owner can add another owner.' });
  const pw = newPw();
  const r = await q(`insert into users(email, name, role, team, title, pass_hash) values ($1, $2, $3, $4, $5, $6) on conflict (email) do nothing`,
    [email, u.name, u.role, u.team, u.title, await bcrypt.hash(pw, 10)]);
  if (!r.rowCount) return res.status(409).json({ error: 'That email already has an account.' });
  res.json({ password: pw });
}));
app.patch('/api/users/:email', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.params.email).toLowerCase(), u = cleanUser(req.body);
  const { rows } = await q(`select role from users where email = $1`, [email]);
  if (!rows[0]) return res.status(404).json({ error: 'No such person.' });
  if ((rows[0].role === 'owner' || u.role === 'owner') && req.user.role !== 'owner') return res.status(403).json({ error: 'Only the owner can change an owner.' });
  if (!u.name) return res.status(400).json({ error: 'Give a name.' });
  await q(`update users set name = $2, role = $3, team = $4, title = $5 where email = $1`, [email, u.name, u.role, u.team, u.title]);
  res.json({ ok: true });
}));
app.post('/api/users/reset', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase(), pw = newPw();
  const r = await q(`update users set pass_hash = $2 where email = $1`, [email, await bcrypt.hash(pw, 10)]);
  if (!r.rowCount) return res.status(404).json({ error: 'No such person.' });
  await q(`delete from sessions where email = $1`, [email]);
  res.json({ password: pw });
}));
app.delete('/api/users/:email', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  if (email === req.user.email) return res.status(400).json({ error: 'You cannot remove yourself.' });
  const { rows } = await q(`select role from users where email = $1`, [email]);
  if (rows[0] && rows[0].role === 'owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only the owner can remove an owner.' });
  await q(`delete from users where email = $1`, [email]);
  res.json({ ok: true });
}));

app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '5m' }));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Something went wrong. Try again.' }); });

const port = process.env.PORT || 3000;
setup().then(() => app.listen(port, '0.0.0.0', () => console.log('Asili & Ruhdies tasks on ' + port)))
  .catch(e => { console.error('Setup failed', e); process.exit(1); });
