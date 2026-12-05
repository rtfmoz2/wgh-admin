# API

All endpoints are `GET` and read-only except where noted. Errors are
`{"error": "..."}` with a 4xx/5xx status. Every `POST` carries the
startup token (`{"token": ...}`); a wrong or missing token is a 403.
Starts are single-writer: a second start while one runs is a 409
naming what's under way. A refused start launches nothing.

`{"started": ...}` means the command was launched, not that it worked.
How it ended is reported as `last` by `/api/state` and `/events`: `null`
before the first run and while one is going, otherwise `{display,
started, ended, ok, code, signal, stopped, error}`. `error` is empty on
success, else the output lines marked as errors (`FAIL`, `wgh-lab:`,
`curl:`), or the last lines, at most five. `stopped` marks a run stopped
from the page. Each run's output is in `logs/admin-run.log` under the
lab's state folder, overwritten at each start.

| Endpoint | What it answers |
|---|---|
| `/api/health` | `{"ok": true}` — for smoke checks |
| `/api/series?kind=&host=&edition=` | Test series table (top 20 by row count) |
| `/api/builds` | Builds table (latest 20) |
| `/api/inventory?only=` | Every base the plan names (a plan entry with no folder on disk shows as `missing`, like the lab's own list) plus any orphaned folders, with state/made/tested/install/size/pid, narrowed by comma-separated groups (OR), each group space-separated keywords that must ALL match (`alma server` narrows `alma` to server builds; each keyword is a glob — `debian-13-*`, `hv1/*-cloud`, `?` for one char; a bare word matches anywhere, so `debian` finds every debian base) — the lab's own `list` has no `-only`, so this filter lives here |
| `/api/runs` | Recent runs (latest 10) |
| `/api/plan` | Lanes with their editions (each flagged built/missing from the inventory, orphans listed separately) plus the background settings (gateway, packages, upgrade_from, per-lane settings) |
| `/api/images` | Every `sources.yaml` pin joined against the disk: edition/arch/image/sums plus cache path, cached yes/no, size, and which plan lanes use it |
| `/api/templates` | What each lane clones from, per plan member: the base itself on `mac`, the platform template on `hv1`/`pc`, each with state and a needs-build flag from `bases -dry-run` |
| `/api/clones` | What's alive: the running lab command, if any, plus bases a live lock pid holds |
| `GET /api/token` | Startup CSRF token; the page fetches it once and posts it back with every action |
| `GET /api/state` | `{running, last}`: the running command (`{display, started}` or `null`) and how the last one ended (above) |
| `POST /api/start` | Start a test/build command (token + allowlisted form: command, only, keep, reboot, force, debug) |
| `POST /api/stop` | Ask the run to finish; `{"force": true}` interrupts it instead |
| `/api/preview?command=&only=&…` | Allowlisted `-dry-run` preview of a test/build command, or a 400 refusal with why |
| `POST /api/plan-preview` | Show the exact `wgh-lab add`/`delete` command for a plan form, or a 400 refusal |
| `POST /api/plan-start` | Run that plan change as the single writer |
| `POST /api/images/verify` | Hash a cached image and compare: `sha256:` pins decide directly; URL pins are checked against the downloaded CHECKSUM file (Fedora's signature is not re-checked — the build does that); `none` pins are reported, not decided |
| `POST /api/images/purge` | Delete a cached image (iso cache only — hand-fetched files are refused) |
| `POST /api/images/fetch-preview` | Show the exact `wgh-lab media -from HOST` command |
| `POST /api/images/fetch-start` | Copy a builder host's media cache here as the single writer |
| `POST /api/images/fetch-file-preview` | Show the exact `curl` download for one uncached pin |
| `POST /api/images/fetch-file-start` | Download just that pin into the cache as the single writer (resumes partials; renames into place on success) |
| `POST /api/clean-preview` | Show the exact `wgh-lab clean` command (clean has no dry run) |
| `POST /api/clean-start` | Destroy kept/killed-run machines as the single writer |
| `/events` | Server-sent tick every 2 s: `{"t","c" (rows),"m" (max id)}` plus `run` (the running command) and `last` (how the last one ended) |

Everything else serves `frontend/dist` (the built Svelte app); unknown
non-API paths fall back to a build hint when `dist/` is absent.
