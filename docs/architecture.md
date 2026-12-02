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

- *Read path* (results, builds, inventory, tree, runs): straight from
  the lab's files. `results.db` opens read-only; base info files,
  `base.qcow2` sizes (or recorded `size bytes:` for remote bases) and
  lock pids give the inventory; per-edition connect passes from the DB
  give the Tested column. Nothing is cached — the database is
  page-cached by the OS and every query is milliseconds.
- *Control path* (preview, list): the `wgh-lab` binary as a child
  process. The Run tab builds the exact command line the shell would
  take, shows the `-dry-run` preview first, and only an allowlisted
  set of commands can ever be started.

**The tree shows lanes, not database rows.** Early in the spikes the
tree was built from distinct `host/edition` in the results table, and
the lab's own Go-test rows (empty host/edition) invented a phantom
`(local)` platform. The tree now comes from the native inventory scan
(`treeLanes`), so navigation can only show bases that exist.

**Live updates** are a 2-second server-sent tick carrying the row count
(and max id). The page updates its pill from that; tables re-fetch only
when the user acts. No WebSocket, no client state to desync.
