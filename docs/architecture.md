# Architecture

```
browser ── same origin ─▶ wgh-admin (Node)
                              ├─ /api/* ..... JSON over lab files + lab CLI
                              ├─ /events .... server-sent row-count ticks
                              └─ / ......... the built Svelte app
```

**One process, no framework.** The backend is plain `node:http`
(~450 commented lines in [`server/server.js`](https://github.com/rtfmoz2/wgh-admin/blob/main/server/server.js)): routing is a chain of
`if` statements, one per endpoint. There is deliberately no Express,
no ORM, no build step — the whole server reads top to bottom.

**Data has two lanes:**

- *Read path* (plan, images, bases, templates, clones, results,
  builds, runs): straight from the lab's files. `results.db` opens
  read-only; base info files, `base.qcow2` sizes (or recorded `size
  bytes:` for remote bases) and lock pids give the inventory;
  per-edition connect passes from the DB give the Tested column;
  `plan.yaml` gives lanes and membership, `sources.yaml` the media
  pins (joined against the iso cache), and `bases -dry-run` the
  needs-build flags. Nothing is cached — the database is page-cached
  by the OS and every query is milliseconds.
- *Control path* (preview, start, stop, clean): the `wgh-lab` binary
  as a child process. Every action shows its exact command line
  first (or the dry-run output where the lab has one), and only an
  allowlisted set of commands can ever be started, one at a time.

**Navigation shows the pipeline, not database rows.** Early in the
spikes the tree was built from distinct `host/edition` in the results
table, and the lab's own Go-test rows (empty host/edition) invented a
phantom `(local)` platform. The rebuild (December, stages branches)
replaced the tree with the lab's own pipeline — Plan, Images, Bases,
Templates, Clones — each read from the source that owns it, so two
views of the same artifact (a Mac base and its template row) are one
query underneath and can't disagree.

**Live updates** are a 2-second server-sent tick carrying the row count
(and max id). The page updates its pill from that; tables re-fetch only
when the user acts. No WebSocket, no client state to desync.
