# Asili & Ruhdies portals

Three separate websites, one folder each:

| Folder | What it is | Database section (`DB_SCHEMA`) |
|---|---|---|
| `asili-care-desk/` | Asili customer care desk: 11 lists, flags, copying, edit history, Dashboard, team accounts, Google Drive backup | `asili` |
| `ruhdies-care-desk/` | Ruhdies customer care desk: 12 lists, flags, copying, edit history, Dashboard, team accounts | `ruhdies` |
| `tasks-board/` | Asili & Ruhdies team task board: brand lanes, assigned from / to, checklists, comments, history, team accounts | `tasks` |

Each folder is its own Node.js app (`npm install`, `npm start`, health check `/healthz`) and has a README with full setup steps.

## Hosting

- **App:** GoDaddy Node.js Hosting (or any Node.js host). Upload one folder per app, zipped, without `node_modules`.
- **Database:** one Supabase project shared by all three. Each app keeps its tables in its own section, set by `DB_SCHEMA`, and the sections are closed to Supabase's public API.
- **Settings per app:** `DATABASE_URL` (Supabase → Connect → Session pooler, with `?sslmode=require`) and `DB_SCHEMA`.

## Security

No passwords, database links, keys or customer data belong in this repository. They go in the host's environment settings only.
