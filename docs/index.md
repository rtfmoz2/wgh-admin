# wgh-admin

Admin web interface for the wgh-lab test lab: pick what to
build or test, start it, watch it, and review results — from a browser
instead of the shell.

Stack: **Node 22 + `better-sqlite3`** serves a JSON API and the
**Svelte** single-page app (Vite build, served same-origin). No
TypeScript, no UI framework beyond Svelte, no imports from wgh-lab —
the admin talks to the lab the way the shell does: its CLI and the
files it writes.

## Layout

- [`server/server.js`](https://github.com/rtfmoz2/wgh-admin/blob/main/server/server.js) — the whole backend: JSON API, static frontend,
  live tail. Commented section by section; start there.
- [`server/server.test.js`](https://github.com/rtfmoz2/wgh-admin/blob/main/server/server.test.js) — `node:test` suite, offline fixtures built
  from scratch (never the real lab). Green is required.
- `frontend/` — Svelte + Vite app. Talks only to same-origin `/api/*`.
- `docs/` — this site ([`tools/docs.sh`](https://github.com/rtfmoz2/wgh-admin/blob/main/tools/docs.sh) `build|serve`).
- [docs/specs/admin-web-page.md](specs/admin-web-page.md) — the product spec (inherited).

## Commands

- `npm test` — server suite (offline, seconds).
- `npm start` — serve on 8470 (`PORT` overrides).
- `npm run build-frontend` — build the Svelte app into `frontend/dist`.
- `npm run clean` — remove test fixtures and screenshots from the temp dir.
- `sh tools/docs.sh build` — build this site into `site/`.

Environment (all optional, with this-Mac defaults):

- `RESULTS_DB` — results database (read-only open).
- `WGH_VMS` — lab state root (base folders, locks).
- `WGH_LAB_BIN` — the `wgh-lab` binary for command and control
  (looked up on `PATH` by default; must resolve or starts will fail
  with a clear error).
- `PORT` — listen port.

Working rules live in `PROMPT.md` (local-only file): one task at a
time, every change on its own branch, merge only when asked.
