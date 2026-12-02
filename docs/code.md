# Code

Read in this order:

1. [`server/server.js`](https://github.com/rtfmoz2/wgh-admin/blob/main/server/server.js) — the backend, written to read top to bottom:
   config, subprocess runner, DB queries, run-form allowlist, info
   files, inventory, nav tree, HTTP API, static frontend, `main`.
   Every function has a comment saying what it answers and why.
2. [`frontend/src/App.svelte`](https://github.com/rtfmoz2/wgh-admin/blob/main/frontend/src/App.svelte) — the whole UI in one component: tabs,
   tree, tables, run form, live pill. Plain Svelte, no store, no
   router; the only contract with the server is this page's API table.
3. [`server/server.test.js`](https://github.com/rtfmoz2/wgh-admin/blob/main/server/server.test.js) — what "correct" means here: fixture DB
   and fixture base folders built from scratch, then the same
   assertions the page depends on (inventory states and sizes, the
   no-phantom-host tree rule, the command allowlist, an HTTP
   round-trip on an ephemeral port).
4. `pw/` — Playwright specs against a stub lab (real browser, real
   server, fake lab): `runner.spec.js` walks the whole command loop
   (preview → start → running pill → second-start refusal → stop),
   `layout.spec.js` walks the app-shell contract (independent scroll
   regions, snap-to-top, tab alignment, no-overflow mobile). Written
   as *user tasks with perceptual invariants* (the scrolled-to content
   is actually in the viewport), not element-exists checks — plus a
   `no page errors` tripwire and a video recording printed at the end
   for the human hallway-test watch.

Conventions:

- JavaScript throughout, CommonJS on the server, no TypeScript, no
  backend build step. Node 22+ required (`node:sqlite` is *not*
  used — the driver is `better-sqlite3`, prebuilt binaries).
- Same-origin everything: the server hosts the bundle next to `/api`,
  so there is no CORS anywhere in this codebase.
- No lab imports, ever. The plan owns the lane map for real; the
  hardcoded `LANES` table is marked as spike-carried and temporary.
- Tests are required with the real build (prototyping is the only
  exemption — see `PROMPT.md`).
