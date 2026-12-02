# API

All endpoints are `GET` and read-only except where noted. Errors are
`{"error": "..."}` with a 4xx/5xx status.

| Endpoint | What it answers |
|---|---|
| `/api/health` | `{"ok": true}` — for smoke checks |
| `/api/tree` | Nav tree: `[{host, edition, n}]` per real base lane |
| `/api/series?kind=&host=&edition=` | Test series table (top 20 by row count) |
| `/api/builds` | Builds table (latest 20) |
| `/api/inventory?only=` | Native `wgh-lab list`: every base the plan names (a plan entry with no folder on disk shows as `missing`, like the lab's own list) plus any orphaned folders, with state/made/tested/install/size/pid, narrowed by comma-separated groups (OR), each group space-separated keywords that must ALL match (`alma server` narrows `alma` to server builds; each keyword is a glob — `debian-13-*`, `hv1/*-cloud`, `?` for one char; a bare word matches anywhere, so `debian` finds every debian base) — the lab's own `list` has no `-only`, so this filter lives here |
| `/api/runs` | Recent runs (latest 10) |
| `/api/lab` | Full `wgh-lab list` output (truncated at 40 lines) |
| `GET /api/token` | Startup CSRF token; the page fetches it once and posts it back with every action |
| `GET /api/state` | The running command, if any: `{display, started}` or `{running: null}` |
| `POST /api/start` | Start a command (token + allowlisted form). 409 names the run already under way |
| `POST /api/stop` | Ask the run to finish; `{"force": true}` interrupts it instead |
| `/api/preview?command=&only=&…` | Allowlisted `-dry-run` preview, or a 400 refusal with why |
| `/events` | Server-sent tick every 2 s: `{"t","c" (rows),"m" (max id)}` |

Everything else serves `frontend/dist` (the built Svelte app); unknown
non-API paths fall back to a build hint when `dist/` is absent.
