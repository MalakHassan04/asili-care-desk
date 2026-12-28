# Asili care desk

The customer care desk for Asili: sign-in accounts, 11 lists (exchanges, refunds, transfers, delayed orders, incorrects, defects, Sabaho / Habaytak / Mega defects, call requests, contacts), flags, copying, edit history, a Dashboard for brand managers and the owner, and an optional copy of everything into a Google Sheet.

## What it needs

- **Node.js 20 or newer** (22 recommended)
- **A PostgreSQL database** (version 13 or newer). The desk creates its own tables on first start.

Any host that runs a Node app with a Postgres database works, for example Render, Railway, Fly.io, DigitalOcean App Platform or your own server.

## Files

| File | What it is |
|---|---|
| `server.js` | The server: sign-in, entries, lists, history, Dashboard, Google Sheet backup |
| `public/index.html` | The whole website the team sees |
| `public/logo-en.png`, `public/logo-ar.png` | Asili logos |
| `backup-script.gs` | The Google Apps Script for the Google Sheet backup (the desk fills in its key) |
| `backup-schema.json` | List and column names used in the backup sheet |
| `scripts/make-user-hash.js` | Makes a password and its hash for a new account |

## Settings (environment variables)

| Name | Needed | What to put |
|---|---|---|
| `DATABASE_URL` | Yes | The Postgres connection link your host gives you, e.g. `postgres://user:pass@host:5432/dbname` (add `?sslmode=require` if the host needs SSL) |
| `DB_SCHEMA` | When sharing one database | The section of the database this site uses. Use `asili` so the three sites can share one Supabase project without mixing data. |
| `PORT` | Usually set by the host | The port to listen on (default 3000) |
| `SEED_USERS` | First start only | The first accounts, as JSON: `[{"email":"manager@example.com","name":"Mariam","role":"manager","hash":"<bcrypt hash>"}]`. Roles: `team`, `manager`, `owner`. Only hashes go here, never plain passwords. |

Make a password and hash for each person:

```
npm install
node scripts/make-user-hash.js
```

It prints a password (give it to the person) and a hash (put it in `SEED_USERS`). After the first start you can add people, reset passwords and remove people from the Dashboard → Team accounts.

Roles: `team`, `manager` or `owner`.

## Run it

```
npm install
npm start
```

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/healthz`

The site must be served over **https**: the sign-in cookie is marked Secure and won't work on plain http (except some browsers on localhost).

## Moving the data from the current desk

A new website starts with an empty database. To keep the entries, history and accounts from the current desk, copy the database across with `pg_dump` from the old database and `psql` into the new one, before anyone starts using the new site:

```
pg_dump --no-owner --no-acl "<old DATABASE_URL>" > asili.sql
psql "<new DATABASE_URL>" < asili.sql
```

## Google Sheet backup

Dashboard → **Google Drive backup** shows the steps. Briefly: make a Google Sheet, Extensions → Apps Script, paste the script from **Copy setup script**, Deploy → New deployment → Web app (Execute as Me, access Anyone), then paste the Web app link into the card and tap Connect. Each new website has its own key, so copy the script again from the new site.

## Publishing on GoDaddy Node.js Hosting with Supabase

1. **Supabase:** create a project (region close to you, e.g. Frankfurt) with a strong database password. Click **Connect → Session pooler**, copy the link, put your password in place of `[YOUR-PASSWORD]`, and add `?sslmode=require` at the end.
2. **GoDaddy:** open **Node.js Hosting → Upload ZIP**, choose this zip (without `node_modules`), and deploy.
3. In the app's **Settings**, add the environment variables: `DATABASE_URL` (the Supabase link), `DB_SCHEMA` = `asili`, and `SEED_USERS` (first start).
4. Open the preview link and sign in. On first start the site creates its tables in Supabase and locks them against Supabase's public API (row level security on).
5. **Publish**, then connect your subdomain (e.g. `asili.yourdomain.com`) from the app's **Settings** and follow GoDaddy's DNS prompt. HTTPS is included.
6. Change the first password after signing in, then add the team from the site.

