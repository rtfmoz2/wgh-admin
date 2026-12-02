# Spec: a lock per host

Status: built, 1 December 2026 (questions decided the same day; see
"Decided"). `tools/lab/hostlock.go`; task 9 in `docs/tasks.md`; tests in
`hostlock_test.go` and `testdata/script/host-lock.txtar`. It refines the
[admin page](admin-web-page.md)'s "one change at a time".

## Why

Work on different hosts can run at once: a build on hv1 and a connect run
on the Mac don't touch each other. Work on the same host can't: two builds
would share its builder (whose `builder: max: 1` holds only within one
wgh-lab process), and a `clean` would destroy another run's machines.
Today nothing stops two commands from a shell, a Claude session and the
admin page meeting on one host, except checks scattered across commands
(`clean`'s and `delete -purge`'s "a run is under way", for every host at
once).

One user runs wgh-lab, on one machine (this Mac, or a Linux equivalent).
Every way they run it (a shell, any Claude session, the admin page) runs
as that user on that machine, so a lock on that machine covers them all.

## The lock

- **One per host in the plan:** `~/.cache/wgh-vms/locks/host-<name>`
  (`host-mac`, `host-hv1`, `host-pc`), beside the editions' build locks.
- **Held with `flock(2)`**, exclusive and non-blocking (`LOCK_EX|LOCK_NB`,
  Go's `syscall.Flock`), on macOS and Linux alike. The kernel releases it
  when the process ends, whether it finishes, fails, is interrupted or is
  killed, so a lock never goes stale and there is no pid to check or take
  over (the build locks' pid check can be fooled by a reused pid).
- **Held by the process that runs the work:** the binary `go run` starts,
  for the whole command. Go opens files close-on-exec, so the scripts and
  QEMUs it starts don't inherit it: a QEMU a killed run left doesn't hold
  the host (that's `clean`'s to remove).
- **It says who holds it:** once locked, the file's contents are replaced
  with the holder:

  ```
  pid 4123
  since 2026-11-28T11:20:04+11:00
  command wgh-lab build -only 'ubuntu-*'
  ```

  The contents are read only when taking the lock fails, so what a
  finished holder left there is never believed.

## Which commands take it

Only a command that changes something on a host takes a lock: one that
only reads never does, and is never refused.

A command that changes a host takes the locks of the hosts it will touch,
all of them before it starts any work, in the plan's host order. If any
one is held, it releases the ones it took and is refused: nothing waits,
so two commands can't deadlock.

| command | hosts it locks |
|---|---|
| `build` | the hosts of its builds, after `-only` (a host with nothing to build isn't locked) |
| `run`, `check`, `smoke`, `connect`, `lifecycle` | the hosts with at least one machine left after `-only` and skip-passed (a host whose machines all skip as passed isn't held) |
| `delete -purge` | its `-host` |
| `media -from H` | `H` (it starts H's builder) |
| `clean` | every host, before it cleans any (below) |

**No lock:** `status`, `list`, `jobs` and every `-dry-run`, `report`,
`devices`, `results`, the real-setup smoke and the admin page's
read-only views (they read only); `packages` and `publish` (they touch
no lab host: wg-https's `dist/`, its publish caches and the Lima build VM
are outside the lock, and one user rarely runs them twice at once); `add`, and `delete` without
`-purge` (they edit only the plan); `stop` (it asks or interrupts the runs
on this machine, and they release their own locks as they end).

**`clean` is refused if any host is held**, cleaning nothing: it takes
every host's lock first, as every command takes all of its locks before
any work, and a held host's kept machines may be a live run's. The
refusal names each held host. Today's refusal while any run is under
way, on any host, becomes this.

**`delete -purge`'s refusal** while any run or build is under way becomes
the lock on its own host.

The editions' build locks stay as they are: `stop` finds bases runs by
them.

## What it logs

A new task, the same number in every command that takes the lock:

### 9 lock the hosts

Its brief, then nothing more when every lock is taken. A refusal is one
FAIL entry per held host, and the command exits non-zero:

```
9          11:22:10 [wgh-lab] lock the hosts
9          11:22:10 [wgh-lab] FAIL hv1 is held by pid 4123, wgh-lab build -only 'ubuntu-*', since 11:20; wgh-lab stop, or wait for it
```

The admin page refuses with the same words, and offers Wait and Stop.

`docs/tasks.md` gets task 9 under each command that takes it.

## Status

`wgh-lab status` adds, per host, who holds it, if anyone:
`hv1 … held by pid 4123, wgh-lab build -only 'ubuntu-*', since 11:20`.

## Tests (offline)

- Two holders: a second process (a test helper re-running the test
  binary) can't take a held host, and the refusal names the first's pid,
  command and start time.
- A holder that's killed (`SIGKILL`) frees the host at once, and the next
  taker doesn't believe the contents it left.
- Disjoint hosts are taken at once; overlapping ones are refused, and the
  refused command keeps none of the locks it took.
- Which hosts each command locks, from fixture plans (`build -only` on one
  host's editions, a plain `run`, `delete -purge`, `media -from`).
- `clean` is refused when any host is held, naming it, and cleans
  nothing.
- A run whose machines on a host all skip as passed doesn't lock that
  host.
- A script (`tools/lab/testdata/script/`, testscript) holds a host's
  lock with a custom script command and shows `wgh-lab clean` and a
  suite command on that host refused with the holder named, while
  `status`, `list` and `jobs` still run.
- Children don't inherit the lock: a process the holder starts doesn't
  keep the host held after the holder exits.

## Decided (1 December)

- A command that needs a held host is refused at once, naming the
  holder; nothing waits. The lock applies only to commands that change
  something on a host.
- A run (and each suite command) locks only the hosts it will test:
  those with a machine left after `-only` and skip-passed.
- `packages` and `publish` take no lock.
- `clean` meeting a held host is refused whole, cleaning nothing (the
  28 November draft had it skip the held host and clean the others).

## Not in this spec

- Locks across machines or users (one user, one machine).
- Waiting or queueing for a held host.
- The gateway: every host's connect tests enrol on it; it isn't locked.
- Two `add`/`delete` edits of the plan at once.
