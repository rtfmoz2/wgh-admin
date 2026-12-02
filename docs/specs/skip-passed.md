# Spec: runs skip what has passed

Status: built, 30 November 2026, on the [results
database](results-database.md). Decisions: the gateway is left out
(after a gateway upgrade, `-force`); a pass counts while nothing it
tested changed, with no expiry; `-notpassed` is refused with "it's
the default now" for a week, then removed.

## Why

`wgh-lab build` skips a base that's ready, unless `-force`. A run tests
every machine every time, so after a partial failure, a rebuilt base or
a new edition, you either rerun everything or pick machines by hand with
`-only`. `-notpassed` (28 November) picks the machines that haven't passed
since their base was made, but only when asked.

Runs should work the way builds do: by default, skip what has already
passed, and `-force` runs everything.

That's only safe if a pass is tied to **what it tested**. Today a run's
results don't record the client version. If skipping were the default,
moving `packages:` to a new client would skip every machine that passed
with the old one: the new client would go untested and the run would
still report success. So this spec records what each pass depended on,
and counts a pass only while that still holds.

## What a pass depends on

Each suite already declares what it needs, in `tools/lab/suites/parts.yaml`
(`needs:`). A pass depends on the base and on each of those:

| suite | needs | a pass still counts while |
|---|---|---|
| `check` | nothing | the base is the same (not made again since) |
| `smoke` | `package` | the base is the same, and so is the client package |
| `connect` | `package`, `gateway` | the base and the client package are the same |
| `lifecycle` | `package`, `older package`, `gateway` | the base, the client package and the older client are the same |

A suite added later gets the same rule from its own `needs:`, with no code
of its own.

- **The base is the same** when the pass's run started after the base's
  `made:` time (as `-notpassed` decides now). A base with no `made:` time
  (hv1's cloud templates made before 28 November) is never the same: its
  passes don't count, so it's tested once and then has one.
- **The client package is the same** when the package the machine
  installed has the SHA-256 of the one the plan gives for its format and
  architecture now. That's the exact file, not only the version, so a
  rebuilt `dist/` with the same version number is tested again.
- **The older client is the same** likewise, for `upgrade_from`'s package.
- **The gateway is left out** (see the open questions): a gateway upgrade
  doesn't make passes stale on its own. After upgrading a gateway, run with
  `-force`.

## Where the passes come from

From the [results database](results-database.md), which records with
each result what it depended on: `base_made`, the base's `made:` when the
machine was cloned from it; `package` and `package_sha256`, the client
package installed; `older` and `older_sha256`, `upgrade_from`'s. A pass
counts when its row's values match the machine's now:

```sql
SELECT max(time) FROM results
 WHERE kind = 'lab' AND test = '3.2.3' AND host = 'hv1'
   AND edition = 'debian-12-server' AND result = 'pass'
   AND base_made = '2026-11-28T00:06Z'
   AND package_sha256 = '…';
```

Results from before the database, and those imported from older runs
(`wgh-lab results -import`), have none of these, so their passes don't
count: the first run after this is built tests everything once.

The database must be built first.

## How runs choose

- **The default, for `run` and every suite command:** a machine runs if any
  of its suites has no pass that still counts. A machine runs all its
  suites once booted, as now, so one that still has a good `check` pass
  runs `check` again with `connect`.
- **`-force`:** every machine, as today's default.
- **`-only`** narrows first, as now; `-force` and `-only` together run every
  matching machine.
- **`-dry-run` and `jobs`** list what would run, and say how many were
  skipped as passed: `8 machines (64 skipped: passed)`.
- **`-notpassed` goes:** it's the new default. A command that
  still passed it was refused with a message saying it's the default now,
  for a week, then the flag was removed 1 Dec 2026 (wgh-lab has no
  releases).

Working out whether a package is the same needs the plan's packages'
sums, which a run fetches anyway (task 2, cached). `jobs` and `-dry-run`
fetch them too, so they say what a run would do; they still start no
machine.

## What it logs

Task 1, reading the test plan, says how many machines were skipped, in
its one entry: `reading the test plan, 8 machines with 64 passed`
(the count is computed, as the build plan's brief is, so the brief
rules hold). With `-force`, it says nothing about skipping.

## `list`

TESTED stays connect's column, but follows the same rule: it shows the
last connect pass that still counts, and `-` when none does. So the
column and the default run agree: a base showing `-` is one a plain
`wgh-lab connect` would test.

## Tests (offline)

- A pass counts while the base, the package and (lifecycle) the older
  package are the same; each one changing makes it stale. `check`'s pass
  doesn't depend on the package.
- A result with no `base_made` or `package` (from before this, or
  imported) doesn't count.
- A rebuilt `dist/` with the same version but a new file is tested again.
- `-force` runs every machine; `-only` narrows before the skip.
- `jobs` and `-dry-run` give the same machines as the run would, and the
  skipped count.
- A suite with a `needs:` it has no rule for is refused when the plan is
  read, rather than its passes counting without a check.

## Open questions

1. **The gateway version:** should a connect or lifecycle pass also depend
   on the gateway's version (asked over ssh, as `wgh-lab devices` reaches
   the gateway)? It would retest every connect after a gateway upgrade by
   itself, at the cost of a call to the gateway when deciding.
2. **How long a pass counts:** forever while nothing changes, or also
   expire after a time (a week), so every machine is still exercised
   regularly even when nothing changed?
3. **`-notpassed`:** refuse it with a message for a while, as above, or
   remove it at once?
