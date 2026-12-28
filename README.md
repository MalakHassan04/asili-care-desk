# Asili & Ruhdies tasks (website version)

The team task board for both brands, as its own website with sign-in accounts. Asili and Ruhdies each have their own lane with To do, In progress, In review and Done columns. Each task has a brand, team, assigned from and assigned to, type, campaign, start and due dates, priority, details, a checklist, links, comments and a history of every change. There's a board view and a list view, quick-add in each column, and a one-tap button to move a task to its next step.

Teams: PR, Graphic team, Fashion designer, Content & marketing, Creative director.

## Who can do what

- **Everyone signed in:** add tasks, assign them to anyone, move them, tick checklists, comment.
- **Managers and the owner:** also delete tasks and manage **Team accounts** (add people, set their team, reset passwords, remove people).
- **Only the owner** can add, change or remove another owner.

Comments and history lines always show the name of the account that wrote them: the server sets it, so nobody can post as someone else.

## What it needs

- **Node.js 20 or newer** (22 recommended)
- **A PostgreSQL database** (version 13 or newer). The site creates its own tables on first start.

Any host that runs a Node app with a Postgres database works (Render, Railway, Fly.io, DigitalOcean, your own server).

## Settings (environment variables)

| Name | Needed | What to put |
|---|---|---|
| `DATABASE_URL` | Yes | The Postgres connection link from your host (it can include `?sslmode=require`) |
| `DB_SCHEMA` | When sharing one database | The section of the database this site uses. Use `tasks` so the three sites can share one Supabase project without mixing data. |
| `PORT` | Usually set by the host | The port to listen on (default 3000) |
| `SEED_USERS` | First start only | The first account(s), as JSON: `[{"email":"manager@example.com","name":"Mariam","role":"manager","hash":"<bcrypt hash>"}]`. Roles: `team`, `manager`, `owner`. Optional `team` (`pr`, `graphic`, `fashion`, `content`, `creative`) and `title` (e.g. `Brand owner`). Only hashes go here, never plain passwords. |

Make a password and its hash:

```
npm install
node scripts/make-user-hash.js
```

It prints a password (give it to the person) and a hash (put it in `SEED_USERS`). You only need one manager account to start: everyone else can be added from **Team accounts** in the side menu, which shows each new person's password once.

## Run it

```
npm install
npm start
```

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/healthz`

Serve it over **https**: the sign-in cookie is marked Secure.

## Files

| File | What it is |
|---|---|
| `server.js` | Sign-in, team accounts, and the store for tasks, comments, history and settings |
| `public/index.html` | The whole board the team sees |
| `public/logo-en.png`, `public/logo-ar.png`, `public/logo-ruhdies.png` | Asili and Ruhdies logos |
| `scripts/make-user-hash.js` | Makes a password and its hash for an account |

## Tables

- `users`: email, name, role, team, title, password hash
- `sessions`: sign-in sessions (30 days)
- `docs`: tasks, comments, activity (history) and settings, one row each, as JSON

The tasks in the Claude version of the board don't move over automatically: this site starts empty.

## Publishing on GoDaddy Node.js Hosting with Supabase

1. **Supabase:** create a project (region close to you, e.g. Frankfurt) with a strong database password. Click **Connect → Session pooler**, copy the link, put your password in place of `[YOUR-PASSWORD]`, and add `?sslmode=require` at the end.
2. **GoDaddy:** open **Node.js Hosting → Upload ZIP**, choose this zip (without `node_modules`), and deploy.
3. In the app's **Settings**, add the environment variables: `DATABASE_URL` (the Supabase link), `DB_SCHEMA` = `tasks`, and `SEED_USERS` (first start).
4. Open the preview link and sign in. On first start the site creates its tables in Supabase and locks them against Supabase's public API (row level security on).
5. **Publish**, then connect your subdomain (e.g. `tasks.yourdomain.com`) from the app's **Settings** and follow GoDaddy's DNS prompt. HTTPS is included.
6. Change the first password after signing in, then add the team from the site.

