// Asili care desk — small server: logins, entries, lists, dashboard.
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const bcrypt = require('bcryptjs');
const { Pool } = require('pg');

const CATS = ['exchanges','refunds','transfers','delayed','incorrect','defects','sabaho-defects','habaytak-defects','mega-defects','calls','contacts'];
// Status / fulfilment fields only brand managers may change.
const OPS = new Set(['packed','ful','sful','pdate','refunded','proc','sent','tdate']);
const DEFAULT_LISTS = {
  team: ['Mariam','Malak H','Shahd','Rawan','Noor','Malak T'],
  sizes: ['X-Small','Small','Medium','Large','X-Large','32','34','36','38','40','42','44','46'],
  products: ["HABAYTAK BL SHETA","SET EL-KOL","SABAHO","LASTA WAHDAK","NEFERTITI","NEFERTITI BEYONCE DROP","MAMA THINKS YOU'RE BORING","BENJAMIN FRANKLIN","GHANDI POLO SHIRT","QUESTIONING T-SHIRT","ATTENTION SEEKER T-SHIRT","AL SAYFEYA LONG SLEEVE","AL SAYFEYA HALF SLEEVE","THE ASILI SELF TEE","THE ASILI SELF TEE LONG","PATCH T-SHIRT IN BUBBLEGUM","PATCH T-SHIRT IN COFFEE","PATCH T-SHIRT IN WASHED GREY","BUBBLY DENIM T-SHIRT","BLING HOODIE","BLING BLING SET","PUFFED GREEN SET","PUFFED PURPLE SET","PUFFED BLUE SET","PARISIAN COCONUT SET","THE ASILI PARISIAN COCONUT JACKET","THE ASILI MULTI-POCKET COCONUT PANTS","FUR SWEATER IN SNOW","FUR SWEATER IN FOGGY GREY","MADNESS KNIT ROYAL BLUE","MADNESS KNIT BLACK","KNIT PYRAMIDS IN BEIGE","MONOGRAM SCARF IN LIGHT GREY","DENIM JACKET","SERIOUS JACKET BROWN","SERIOUS JACKET NAVY","SERIOUS JACKET RAW BLACK","SERIOUS JEANS CHOCOLATE BROWN","SERIOUS JEANS NAVY","SERIOUS JEANS RAW BLACK","MEGA BAGGY JEANS IN NAVY BLUE","MEGA BAGGY JEANS IN CLOUD GREY","MIGHTY BAGGY BLUE JEANS","MIGHTY BAGGY BLACK JEANS","BAGGY JEANS IN CLOUD GREY WITH BLACK","BAGGY JEANS IN CLOUD GREY WITH PINK BUBBLEGUM","BUTTONED JEANS ICE BLUE","BUTTONED JEANS GREY","ASILI DOUM ZIPPER JEANS","THE ست الكل MOTHER'S DAY BOX","CHILD TEE"]
};

let cs = process.env.DATABASE_URL || '';
let ssl = false;
if (/sslmode=(require|prefer|verify-ca|verify-full|no-verify)/.test(cs)) { ssl = { rejectUnauthorized: false }; cs = cs.replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, '$1').replace(/([?&])(sslmode|channel_binding)=[^&]*&?/g, '$1').replace(/[?&]$/, ''); }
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
    pass_hash text not null, created_at timestamptz not null default now())`);
  await q(`create table if not exists sessions (
    token text primary key, email text not null references users(email) on delete cascade,
    expires_at timestamptz not null)`);
  await q(`create table if not exists entries (
    id uuid primary key default gen_random_uuid(), cat text not null, data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(), created_by text, updated_at timestamptz, updated_by text)`);
  await q(`create index if not exists entries_cat_created on entries (cat, created_at desc)`);
  await q(`create table if not exists lists (key text primary key, items jsonb not null)`);
  await q(`create table if not exists audit (
    id bigserial primary key, at timestamptz not null default now(), who text, action text not null,
    cat text, entry_id uuid, ref text, changes jsonb not null default '{}'::jsonb)`);
  await q(`create index if not exists audit_at on audit (at desc)`);
  await q(`create index if not exists audit_entry on audit (entry_id, at desc)`);
  for (const [k, v] of Object.entries(DEFAULT_LISTS)) await q(`insert into lists(key, items) values ($1, $2) on conflict (key) do nothing`, [k, JSON.stringify(v)]);
  // First-run accounts: SEED_USERS is JSON [{email,name,role,hash}] (bcrypt hashes, never plain passwords).
  let seed = [];
  try { seed = JSON.parse(process.env.SEED_USERS || '[]'); } catch (e) { console.error('SEED_USERS is not valid JSON'); }
  for (const u of seed) {
    if (!u.email || !u.hash) continue;
    await q(`insert into users(email, name, role, pass_hash) values (lower($1), $2, $3, $4) on conflict (email) do nothing`,
      [u.email, u.name || u.email, ['manager', 'owner'].includes(u.role) ? u.role : 'team', u.hash]);
  }
  await q(`delete from sessions where expires_at < now()`);
  await q(`create table if not exists settings (key text primary key, value jsonb not null)`);
  await q(`create table if not exists backup_out (id bigserial primary key, item jsonb not null)`);
  if (!(await getSet('backup_key'))) await putSet('backup_key', crypto.randomBytes(18).toString('hex'));
  bk.url = await getSet('backup_url');
  bk.key = await getSet('backup_key');
  // Close these tables to any public database API (e.g. Supabase's). The site itself connects as the owner and is not affected.
  for (const t of ["users", "sessions", "entries", "lists", "audit", "settings", "backup_out"]) { try { await q(`alter table ${t} enable row level security`); } catch (e) { console.error('Could not lock table', t, e.message); } }
}

// ---- Google Drive backup ----------------------------------------------------
// Every add, change and delete is queued here and sent to a Google Sheet (through a small
// Apps Script the owner adds to the sheet). If Google can't be reached, the queue waits and retries.
const SCHEMA = require('./backup-schema.json');
const SCRIPT = require('fs').readFileSync(path.join(__dirname, 'backup-script.gs'), 'utf8');
const bk = { url: null, key: null, busy: false, timer: null };
async function getSet(k) { const r = await q(`select value from settings where key = $1`, [k]); return r.rows[0] ? r.rows[0].value : null; }
async function putSet(k, v) { await q(`insert into settings(key, value) values ($1, $2) on conflict (key) do update set value = excluded.value`, [k, JSON.stringify(v)]); }
const entryItem = (r, deleted) => ({ t: 'entry', cat: r.cat, id: r.id, deleted: !!deleted, data: r.data || {}, at: r.created_at, by: r.created_by, eat: r.updated_at, eby: r.updated_by });
const histItem = a => ({ t: 'hist', at: a.at, who: a.who, action: a.action, cat: a.cat, ref: a.ref, changes: a.changes });
async function enqueue(items) {
  if (!bk.url || !items.length) return;
  await q(`insert into backup_out(item) select value from jsonb_array_elements($1::jsonb)`, [JSON.stringify(items)]);
  soon();
}
function soon() { clearTimeout(bk.timer); bk.timer = setTimeout(() => pump().catch(e => console.error('backup', e.message)), 3000); }
async function send(url, items) {
  const ctrl = new AbortController(), t = setTimeout(() => ctrl.abort(), 90000);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: bk.key, schema: SCHEMA, items }), redirect: 'follow', signal: ctrl.signal });
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) {}
    if (j && j.ok) return null;
    if (j && j.error) return j.error;
    return /<html/i.test(txt) ? 'Google asked for a sign-in: check the deployment is set to “Anyone”' : 'Google answered ' + r.status;
  } catch (e) { return e.name === 'AbortError' ? 'Google did not answer in time' : 'Could not reach Google'; }
  finally { clearTimeout(t); }
}
async function pump() {
  if (bk.busy || !bk.url) return;
  bk.busy = true;
  try {
    for (let round = 0; round < 100; round++) {
      const { rows } = await q(`select id, item from backup_out order by id limit 150`);
      if (!rows.length) break;
      const err = await send(bk.url, rows.map(x => x.item));
      if (err) { await putSet('backup_status', { ...((await getSet('backup_status')) || {}), err, err_at: new Date() }); break; }
      await q(`delete from backup_out where id = any($1::bigint[])`, [rows.map(x => x.id)]);
      await putSet('backup_status', { ok_at: new Date(), err: null });
    }
  } finally { bk.busy = false; }
}
setInterval(() => pump().catch(e => console.error('backup', e.message)), 60000);
async function fullSync(withHistory) {
  if (withHistory) {
    await q(`delete from backup_out`);
    await q(`insert into backup_out(item) select jsonb_build_object('t','hist','at',at,'who',who,'action',action,'cat',cat,'ref',ref,'changes',changes) from audit order by at`);
  }
  await q(`insert into backup_out(item) select jsonb_build_object('t','entry','cat',cat,'id',id,'deleted',false,'data',data,'at',created_at,'by',created_by,'eat',updated_at,'eby',updated_by) from entries order by created_at`);
  soon();
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '200kb' }));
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
  const { rows } = await q(`select u.email, u.name, u.role from sessions s join users u on u.email = s.email where s.token = $1 and s.expires_at > now()`, [t]);
  if (!rows[0]) return res.status(401).json({ error: 'signin' });
  req.user = rows[0];
  next();
}
const manager = (req, res, next) => ['manager', 'owner'].includes(req.user.role) ? next() : res.status(403).json({ error: 'Only brand managers can do this.' });
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Simple sign-in throttling: 10 tries per 15 minutes per email and per address.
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

app.get('/api/lists', wrap(auth), wrap(async (req, res) => {
  const { rows } = await q(`select key, items from lists`);
  res.json(Object.fromEntries(rows.map(r => [r.key, r.items])));
}));
app.put('/api/lists', wrap(auth), manager, wrap(async (req, res) => {
  for (const k of ['team', 'products', 'sizes']) {
    const v = req.body[k];
    if (!Array.isArray(v)) continue;
    const clean = v.map(x => String(x).trim().slice(0, 120)).filter(Boolean).slice(0, 500);
    await q(`insert into lists(key, items) values ($1, $2) on conflict (key) do update set items = excluded.items`, [k, JSON.stringify(clean)]);
  }
  res.json({ ok: true });
}));

// History of every add, change and delete.
const norm = v => (v === false || v == null || v === '') ? '' : String(v);
async function audit(who, action, row, changes) {
  const d = row.data || {};
  const { rows } = await q(`insert into audit(who, action, cat, entry_id, ref, changes) values ($1, $2, $3, $4, $5, $6) returning *`,
    [who, action, row.cat, row.id, String(d.order || d.name || d.ig || ''), JSON.stringify(changes)]);
  try { await enqueue([histItem(rows[0]), entryItem(row, action === 'deleted')]); } catch (e) { console.error('backup queue', e.message); }
}
const snap = (d, added) => Object.fromEntries(Object.entries(d || {}).filter(([k, v]) => norm(v) !== '').map(([k, v]) => [k, added ? ['', v] : [v, '']]));
const out = r => ({ ...(r.data || {}), _id: r.id, ts: new Date(r.created_at).getTime(), by: r.created_by, eby: r.updated_by, ets: r.updated_at ? new Date(r.updated_at).getTime() : null });
function cleanData(body, role) {
  const d = {};
  if (!body || typeof body !== 'object') return d;
  for (const [k, v] of Object.entries(body)) {
    if (!/^[a-z]{1,20}$/.test(k)) continue;
    if (OPS.has(k) && !['manager', 'owner'].includes(role)) continue;
    d[k] = typeof v === 'boolean' ? v : typeof v === 'number' ? v : String(v ?? '').slice(0, 2000);
  }
  return d;
}
app.get('/api/entries', wrap(auth), wrap(async (req, res) => {
  const cat = String(req.query.cat || '');
  if (!CATS.includes(cat)) return res.status(400).json({ error: 'Unknown list.' });
  const limit = Math.min(2000, Math.max(1, +req.query.limit || 1000));
  const { rows } = await q(`select * from entries where cat = $1 order by created_at desc limit $2`, [cat, limit]);
  res.json(rows.map(out));
}));
app.post('/api/entries', wrap(auth), wrap(async (req, res) => {
  const cat = String(req.body.cat || '');
  if (!CATS.includes(cat)) return res.status(400).json({ error: 'Unknown list.' });
  const { rows } = await q(`insert into entries(cat, data, created_by) values ($1, $2, $3) returning *`, [cat, JSON.stringify(cleanData(req.body.data, req.user.role)), req.user.name]);
  await audit(req.user.name, 'added', rows[0], snap(rows[0].data, true));
  res.json(out(rows[0]));
}));
app.patch('/api/entries/:id', wrap(auth), wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(400).json({ error: 'Bad id.' });
  const d = cleanData(req.body.data, req.user.role);
  const old = await q(`select * from entries where id = $1`, [id]);
  if (!old.rows[0]) return res.status(404).json({ error: 'Not found.' });
  const before = old.rows[0].data || {}, ch = {};
  for (const [k, v] of Object.entries(d)) if (norm(before[k]) !== norm(v)) ch[k] = [before[k] ?? '', v];
  const { rows } = await q(`update entries set data = data || $2::jsonb, updated_at = now(), updated_by = $3 where id = $1 returning *`, [id, JSON.stringify(d), req.user.name]);
  if (!rows[0]) return res.status(404).json({ error: 'Not found.' });
  if (Object.keys(ch).length) await audit(req.user.name, 'edited', rows[0], ch);
  res.json(out(rows[0]));
}));
app.delete('/api/entries/:id', wrap(auth), manager, wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/.test(id)) return res.status(400).json({ error: 'Bad id.' });
  const { rows } = await q(`delete from entries where id = $1 returning *`, [id]);
  if (rows[0]) await audit(req.user.name, 'deleted', rows[0], snap(rows[0].data, false));
  res.json({ ok: true });
}));
app.get('/api/history', wrap(auth), manager, wrap(async (req, res) => {
  const entry = String(req.query.entry || '');
  const r = /^[0-9a-f-]{36}$/.test(entry)
    ? await q(`select * from audit where entry_id = $1 order by at desc limit 200`, [entry])
    : await q(`select * from audit order by at desc limit $1`, [Math.min(2000, Math.max(1, +req.query.limit || 500))]);
  res.json(r.rows);
}));
app.get('/api/dashboard', wrap(auth), manager, wrap(async (req, res) => {
  const { rows } = await q(`select * from (select *, row_number() over (partition by cat order by created_at desc) n from entries) x where n <= 3000`);
  res.json(rows.map(r => ({ ...out(r), cat: r.cat })));
}));

// Brand managers: see the team and reset a password.
app.get('/api/users', wrap(auth), manager, wrap(async (req, res) => {
  const { rows } = await q(`select email, name, role from users order by role desc, name`);
  res.json(rows);
}));
app.post('/api/users/reset', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.body.email || '').toLowerCase();
  const pw = crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 10);
  const r = await q(`update users set pass_hash = $2 where email = $1`, [email, await bcrypt.hash(pw, 10)]);
  if (!r.rowCount) return res.status(404).json({ error: 'No such person.' });
  await q(`delete from sessions where email = $1`, [email]);
  res.json({ password: pw });
}));
app.post('/api/users', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(), name = String(req.body.name || '').trim().slice(0, 60);
  const role = req.body.role === 'manager' ? 'manager' : 'team';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return res.status(400).json({ error: 'Give a name and a valid email.' });
  const pw = crypto.randomBytes(9).toString('base64').replace(/[+/=]/g, '').slice(0, 10);
  const r = await q(`insert into users(email, name, role, pass_hash) values ($1, $2, $3, $4) on conflict (email) do nothing`, [email, name, role, await bcrypt.hash(pw, 10)]);
  if (!r.rowCount) return res.status(409).json({ error: 'That email already has an account.' });
  res.json({ password: pw });
}));
app.delete('/api/users/:email', wrap(auth), manager, wrap(async (req, res) => {
  const email = String(req.params.email).toLowerCase();
  if (email === req.user.email) return res.status(400).json({ error: 'You cannot remove yourself.' });
  await q(`delete from users where email = $1`, [email]);
  res.json({ ok: true });
}));

// Owner and brand managers: the Google Drive backup card on the Dashboard.
app.get('/api/backup', wrap(auth), manager, wrap(async (req, res) => {
  const p = await q(`select count(*)::int n from backup_out`);
  res.json({ connected: !!bk.url, pending: bk.url ? p.rows[0].n : 0, status: (await getSet('backup_status')) || {}, script: SCRIPT.replace('__KEY__', bk.key) });
}));
app.post('/api/backup', wrap(auth), manager, wrap(async (req, res) => {
  const url = String(req.body.url || '').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{20,}\/exec$/.test(url)) return res.status(400).json({ error: 'That doesn’t look like the Web app link. It starts with https://script.google.com/macros/s/ and ends with /exec' });
  const err = await send(url, []);
  if (err) return res.status(400).json({ error: 'The sheet didn’t answer: ' + err });
  const changed = url !== bk.url;
  await putSet('backup_url', url); bk.url = url;
  await putSet('backup_status', { ok_at: new Date(), err: null });
  if (changed) await fullSync(true);
  res.json({ ok: true });
}));
app.post('/api/backup/resync', wrap(auth), manager, wrap(async (req, res) => {
  if (!bk.url) return res.status(400).json({ error: 'Connect the Google Sheet first.' });
  await fullSync(false);
  res.json({ ok: true });
}));

app.get('/healthz', (req, res) => res.send('ok'));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '5m' }));
app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Something went wrong. Try again.' }); });

const port = process.env.PORT || 3000;
setup().then(() => app.listen(port, '0.0.0.0', () => console.log('Asili care desk on ' + port)))
  .catch(e => { console.error('Setup failed', e); process.exit(1); });
