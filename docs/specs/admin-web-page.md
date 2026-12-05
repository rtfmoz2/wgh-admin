# Spec: the wgh-lab admin page

Status: built 1 December 2026 on branch `serve` (awaiting merge). Its
Results tab depends on the [results database](results-database.md)
(done).

## Why

Run the lab from a browser: pick what to build or test, tick the flags,
start it, watch it, stop it; and review test results, including which
tests have passed 100 times with no failure.

## What it is

A new command, `wgh-lab serve`, on this Mac: a small web server in wgh-lab
itself (Go's `net/http`), so there's nothing separate to install or
maintain. It listens on `127.0.0.1:8470` by default (`-listen ADDR` to
change it). Everything it shows comes from what the lab already writes:
the plan, `the config's sources.yaml`, `logs/lab.log`, the runs' reports
and the [results database](results-database.md).

**The backend is wgh-lab's own Go, not a separate service** (28 November;
Node was considered). The page needs what wgh-lab already knows: the plan
and its checks, what a run would test (`jobs`, the default skip), each
command's flags, who holds a host. A separate backend would copy that, or
run `wgh-lab` for every answer and parse its output. Keeping it in wgh-lab
also keeps one toolchain, and the commands the page can start defined in
the same code that defines the commands.

**Live updates over a WebSocket** (`/live`, `github.com/coder/websocket`):
the server pushes new `lab.log` lines and new results as they're written;
the browser's actions (start, stop) stay ordinary POSTs. New results are
seen by checking the database's `max(id)` every few seconds; new log
lines by following the file, as `tail -F` does.

**The results database is opened read-only** (`mode=ro`): nothing on the
page, and no request to it, can change a recorded result. Only the
commands that test write results.

**The front end** is the page's own choice: plain JavaScript to start, with
no build step; a framework later if the page outgrows that, served by
`wgh-lab serve` the same way.

## The Run tab

- **Command:** one of build, run, check, connect, smoke, lifecycle (the
  same commands as the shell).
- **What to run on:** a tree of hosts and their editions from the plan,
  each with a tick box, plus "all" per host and per kind (server, desktop,
  cloud). The ticks become `-only`.
- **Flags, as tick boxes and fields, only those the chosen command takes:**
  - build: `-force`, `-debug`, `-max N`, `-timeout D`;
  - run and the suites: `-keep`, `-reboot` (lifecycle);
- **Before starting:** the page shows the exact command it will run
  (`wgh-lab connect -only 'debian-13-*'`) and what it would do (the
  `jobs` dry run: machines per host).
- **Start:** runs that command as a child process of `wgh-lab serve`, its
  step entries going to the lab log as any run's do and its console output
  to `logs/admin-run.log`, from which the page says why a run failed.
- **Stop** and **Stop now:** `wgh-lab stop` and `wgh-lab stop -force`.
- **One change at a time** (the user, 28 November; per host since the
  [host lock](host-lock.md)): at most one command
  that changes the lab runs at once (`build`, `run` and the suite commands,
  `add`, `delete`, `clean`). Starting another while one is going is
  refused, saying what's running, with Wait and Stop. Read-only commands
  (`status`, `list`, `jobs`, `results`, `report`, `devices`, the live log)
  always run, alongside it.
- **Live log:** `lab.log` as it grows (over the WebSocket), with a filter
  by host or edition, so one machine's sequence can be followed.

Only these commands and flags can be started: the server builds the
command line itself from the form. There is no field for an arbitrary
command, so the page can't be used to run anything else on the Mac (the
research on remote-management incidents: a console's "run anything" power
is what attackers use).

## The Status tab

- Platforms: each build platform and what it is building now (idle
  when nothing holds a live build lock) — no liveness checks, so the
  page renders at once.
- What's running now: a build or a run, its pid, when it started.

## The Builds tab

Every base image — ready, missing or failed, when made, its size
(`list`, the same code as the shell) — the inventory Status leaves
out.

## The Selection tab

A separated tab at the far left: what the tree has selected. A host
shows its editions with their states; an edition shows its own detail
with a link to its results; with nothing selected it says to pick from
the tree.

## The Results tab

From the results database, with the same queries as `wgh-lab results`
(one package in wgh-lab serves both), and new results added as they
arrive:

- A table of test series: id, what it tests, host, edition, passes, fails,
  streak, last failure; sortable and filterable by host, edition, kind and
  id.
- **"100 passes, no failure":** a view of exactly the series with at least
  100 passes and no failure ever, the candidates for making inactive. It
  only lists them; making a test inactive is out of scope.
- A test series' history: its results over time, newest first, each
  linking to that run's report and the machine's log.
- The recent runs, each with its report (`report.md`).

## Security

- **Local only by default:** it listens on `127.0.0.1`, so only this Mac
  reaches it.
- **Every action is a POST with a token** generated when `serve` starts, so
  another web page open in the browser can't start or stop runs
  (cross-site request forgery).
- **If it's ever opened beyond the Mac** (`-listen` on the LAN, or through
  the wg-https tunnel), it requires a password or the tunnel's own access
  control first: out of scope until then, and refused without it.

## Tests (offline, in `go test ./tools/lab`)

- The form builds exactly the expected command lines for each command and
  combination of ticks, and refuses anything else (an unknown flag, an
  edition not in the plan).
- Start runs the command through a fake runner; Stop calls stop.
- A POST without the token is refused.
- Starting a command that changes the lab while another is running is
  refused; a read-only one runs alongside it.
- The Results tab's data matches `wgh-lab results` on a fixture database,
  and the "100 passes" view lists exactly the candidates.
- The WebSocket sends new log lines as they're appended, and new results
  as they're written by another process.
- The server can't write the results database (it's opened read-only).

## Not in this spec

- Editing the plan (add and delete editions) from the page: a later tab.
- Several users, accounts, or remote access.
- Making tests inactive.

## Open questions

- The port (8470 proposed).
- Should the page also offer `add` and `delete`, or stay read-and-run only
  at first? (Proposed: later.)
