# wgh-admin

Admin web interface for the [wgh-lab](https://github.com/rtfmoz2/wgh-lab)
test lab: pick what to build or test, start it, watch it, and review
results — from a browser instead of the shell.

Stack: **Node 22 + `better-sqlite3`** serves a JSON API and the
**Svelte** single-page app (Vite build, served same-origin). No imports
from wgh-lab — the admin talks to the lab the way the shell does.

## Quick start

```sh
npm install          # better-sqlite3 prebuilt binary, no compiler
npm test             # server suite (offline, seconds)
npm run build-frontend
npm start            # http://127.0.0.1:8470
```

Env overrides: `RESULTS_DB`, `WGH_VMS`, `WGH_LAB_BIN`, `PORT`.

## Docs

`docs/` builds into this site: `sh tools/docs.sh build` (strict) or
`sh tools/docs.sh serve` for live editing. Start at
[Overview](docs/index.md) → [Architecture](docs/architecture.md).

Working rules are in `PROMPT.md` (local-only): one task at a time,
every change on its own branch, merge only when asked.
