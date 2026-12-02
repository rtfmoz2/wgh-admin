# Spec: the results database

Status: built, 30 November 2026; amended same day: no `labtest`
command — the offline tests record themselves from `TestMain`
whenever `go test ./tools/lab` runs (per commit, GitHub included).
Amended 1 December 2026: wgh-lab's own tests (everything
`go test ./tools/lab` runs) are no longer recorded. They validate the
lab itself and are never retired, so their history earns nothing; the
database holds the lab's suites and builds. `go` rows written before
then stay as history (`results -kind go`) and are never `-candidates`.
Amended again 1 December 2026 (schema 2): base builds have their own
table, `builds`, not rows of `results`: a build isn't a test. A
schema-1 database is copied to `backups/results-schema1-TIME.db` and its
builds moved, in one transaction, the first time wgh-lab opens it for
writing; `results` shows builds from either.
(greenfield: no `-import`; older
runs' `results.json` files are never read into it, so their passes
count for nothing, as §"Who writes it" says of imported rows). It replaces the test
results log (`logs/tests.jsonl`) proposed earlier the same day: the
admin page, `wgh-lab results`, `list` and runs that
[skip what has passed](skip-passed.md) all ask questions of the same
results, so they're kept in one database rather than a file each reader
scans its own way.

## Why

Every test, in the lab and in `go test`, records whether it passed, and
what it tested, in one place, every time it runs. That one record
answers:

- which tests still fail, and which have stopped failing (a person decides
  which to make inactive; that decision is out of scope here);
- whether a machine's suites still have a pass that counts, so a run can
  skip it ([skip what has passed](skip-passed.md));
- everything the admin page's Results tab shows.

## Where and what

**SQLite**, one file: `~/.cache/wgh-vms/results.db`, beside everything else
the lab writes.

- **The driver:** `modernc.org/sqlite`, SQLite in pure Go, so wgh-lab still
  builds with nothing but Go (no C compiler).
- **Why SQLite:** the readers' questions are queries (the last pass of a
  test since a time with a given package; series with 100 passes and no
  fail; fails per test this week), and several processes use it at once:
  runs and builds started from a shell, a Claude session or the admin
  page write, while `wgh-lab serve` reads. SQLite is a full SQL database in
  one file, with no server, and allows that. Your own tools already use it
  (`spool/queue.db`). A JSON Lines file would need each reader to scan and
  index it in its own code; DuckDB allows only one process to open its file
  for writing; a server database (as openQA and LAVA use) is for many users.
- **Set up as SQLite's own guidance says, for one writer at a time across
  processes and readers alongside:**
  - WAL mode (`journal_mode=WAL`), so readers never wait for a writer and
    a writer never waits for readers;
  - a busy timeout (`busy_timeout=10000`), so a writer waits for another's
    transaction rather than failing;
  - every write in a transaction that takes the write lock at its start
    (`BEGIN IMMEDIATE`), so it can't fail with SQLITE_BUSY halfway, which
    is what gw-1's database did in rollback-journal mode with nine machines
    enrolling (a read, then a write, in one transaction);
  - one short transaction per result, written when the result is known.
- **The schema's version** is SQLite's `user_version`. wgh-lab migrates an
  older file forward when it opens it, and refuses a newer one, saying to
  update wgh-lab.
- **It's never removed or rewritten by wgh-lab.** At roughly 65 machines ×
  6 steps per run plus about 130 Go tests, it grows by well under 1 MB a
  day of steady use.

You can read it by hand with the `sqlite3` command, which macOS includes,
or with `wgh-lab results`.

## The tables

### runs

One row per run of anything that records results.

| column | example | meaning |
|---|---|---|
| `id` | `412` | its number |
| `kind` | `lab`, `build`, `go` | a lab run (`run` and the suite commands), a `build`, or `wgh-lab labtest` |
| `started` | `2026-11-28T12:05:19+11:00` | when it started |
| `ended` | `…` | when it ended; none while it runs, or if it was killed |
| `command` | `wgh-lab connect -only 'debian-*'` | its command line |
| `dir` | `runs/2026-11-28T120519` | a lab run's folder (its report and machines' logs) |
| `commit` | `4bb2ea6` | wgh-lab's commit, and `-dirty` if the checkout had changes |

### results

One row per test result, written when it's known.

| column | example | meaning |
|---|---|---|
| `id`, `run` | `90211`, `412` | its number, and its run's |
| `time` | `2026-11-28T12:07:44+11:00` | when the result was known |
| `kind` | `lab`, `go` | as the run's (`go`: history from before 1 December; schema 1 also had `build`) |
| `test` | `3.2.3`, `3.2.3.12`, `TestSSHKeepalive` | the test's fixed id: a suite's or a suite step's task number, a Go test's name |
| `name` | `verify the tunnel` | what it tests, as the log says it |
| `suite` | `connect` | a lab result's suite |
| `host`, `edition`, `arch` | `hv1`, `debian-12-server`, `x86_64` | where it ran (lab) |
| `result` | `pass`, `fail`, `error`, `skip`, `stopped` | its outcome: `error` it couldn't run (the machine didn't start), `skip` a step not run (lifecycle's reboot without `-reboot`), `stopped` the run was interrupted |
| `seconds` | `1.4` | how long it took |
| `detail` | `the gateway answers ping … - Fail (…)` | a failure's first FAIL line, at most 300 characters |
| `base_made` | `2026-11-28T00:06Z` | the base's `made:` when the machine was cloned from it (lab), or none |
| `package`, `package_sha256` | `wg-https_0.22.11-1_amd64.deb`, `…` | the client package installed, for a suite that needs one |
| `older`, `older_sha256` | `wg-https_0.22.10-1_amd64.deb`, `…` | `upgrade_from`'s, for a suite that needs it |
| `log` | `runs/2026-11-28T120519/hv1-debian-12-server.log` | the machine's log |

A test **series** is `kind` + `test`, plus `host` and `edition` for lab
results: `3.2.3.12` on `rhel-9-cloud` on `hv1` is one series.

### builds (schema 2)

One row per base built, written when its build ends, under its `bases`
run (`runs.kind` `build`).

| column | example | meaning |
|---|---|---|
| `id`, `run` | `73`, `19` | its number, and its run's |
| `time` | `2026-11-28T12:18:02+11:00` | when the build ended |
| `host` | `mac`, `hv1`, `pc` | the host it's built for |
| `edition`, `arch` | `debian-13-server`, `x86_64` | what was built |
| `result` | `pass`, `fail`, `stopped` | its outcome |
| `seconds` | `312` | how long it took |
| `detail` | `install timed out` | why it failed, at most 300 characters |
| `made` | `2026-11-28T01:10Z` | the base's `made:` when it passed |
| `log` | `logs/hv1-debian-13-server.log` | the build's log |

`results` shows each base's builds as a series too (kind `build`, by
edition and host).

Indexes cover what's asked often: a series' results by time, and a
host's edition's results by suite and time.

## Who writes it

1. **Lab runs** (`run` and the suite commands): each suite step (`3.2.S.N`)
   writes a row when it ends, and each suite as a whole (`3.2.S`), with
   `base_made` and the packages. A suite's individual checks inside a step
   print only their failures today; recording each check is a second
   phase, which needs the scripts to print passes too.
2. **Builds:** each base writes one `builds` row with its outcome
   (schema 1 wrote a `results` row of kind `build`).
3. **Offline tests:** a new command, `wgh-lab labtest`, runs
   `go test -json ./tools/lab`, prints the usual readable output, writes one
   `go` row per test, and exits with `go test`'s status. It replaces plain
   `go test ./tools/lab` in `PROMPT.md` and the docs, so every run of the
   tests is recorded. (Superseded: first by recording from `TestMain`,
   then, 1 December, by not recording them at all; see Status.)

Each run also keeps its `results.json` and `report.md` as now, for reading
one run; the database is what everything else reads.

**What happened before the database:** `wgh-lab results -import` reads the
older runs' `results.json` once, into rows with no `base_made` or
packages, so the history and counts start from the lab's first runs. Their
passes don't count for skipping (they don't say what they tested).

## Who reads it

- **`wgh-lab results`**: the summaries below, in a shell.
- **[Skip what has passed](skip-passed.md):** a run's choice of machines.
- **`list`'s TESTED column.**
- **The [admin page](admin-web-page.md)**, through `wgh-lab serve`, which
  opens it **read-only** (`mode=ro`): nothing on the page can change a
  result. It sees new rows as they're written by checking `max(id)` every
  few seconds, and pushes them to the browser.

All of them use one package in wgh-lab for their queries, so they ask the
same questions the same way.

## `wgh-lab results`

```
ID         TEST                  HOST  EDITION        PASSES  FAILS  STREAK  LAST FAIL
3.2.3.12   verify the tunnel     hv1   rhel-9-cloud      112      1     104  2026-11-27
TestSSHKeepalive                 -     -                  41      0      41  -
```

- `PASSES` and `FAILS` are totals; `STREAK` is passes since the last fail
  or error (or since the first result).
- Options: `-since DATE`, `-id GLOB`, `-host`, `-edition`, `-kind`,
  `-candidates` (only series with at least 100 passes and no failure
  ever), `-json` (the same rows, for scripts).
- `-import`: the older runs' results, once (above).

## Tests (offline, in `go test ./tools/lab`)

- A lab run with a fake driver writes one row per step and per suite, with
  the right ids, hosts, results, `base_made` and packages, including a
  skipped reboot step.
- Two processes writing at once both succeed, with no busy error, while a
  third reads (WAL, `BEGIN IMMEDIATE`, the busy timeout).
- A read-only connection can't write.
- An older schema is migrated forward; a newer one is refused.
- `wgh-lab labtest` turns recorded `go test -json` output (a fixture) into
  the right rows and keeps `go test`'s exit status.
- `-import` reads fixture `results.json` files once (a second import adds
  nothing).
- `wgh-lab results` counts passes, fails and streaks from a fixture
  database, and `-candidates` lists exactly the series with 100+ passes and
  no failure.

## Not in this spec

- Making a test inactive, and the weekly review of what's inactive (the
  tabled "retirement" work).
- Check-level results inside a suite step (phase 2, above).
- Sending results anywhere but this file.

## Decisions

1. Both `fail` and `error` end a streak.
2. Keep `skip` rows.
3. Create a backup in a subdirectory called `backups` under
   `~/.cache/wgh-vms`.
