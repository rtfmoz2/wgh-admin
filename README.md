# wgh-admin

Admin web interface split out from `wgh-lab` 2026-12-02, so `wgh-lab` stays untouched.

## Origin

Copied verbatim from `wgh-lab` uncommitted `serve` work on top of `main`
(`d83e65c`), before `wgh-lab` was reverted to clean `main`:

- `serve.go`, `serveapi.go`, `serveviews.go`, `serve_test.go`
- `testdata/script/serve.txtar`
- `docs/specs/admin-web-page.md` (the spec)
- `ORIGIN-wgh-lab-serve.patch` (the tracked-file diff vs `wgh-lab` main:
  `main.go` serve wiring + `statusTo` refactor, `go.mod`/`go.sum`,
  `help_test.go`, `script_test.go`, `help.txtar`, spec, CHANGELOG)

SHA256 at import (must match `wgh-lab` pre-revert values):

- serve.go `ebe9f246a89d9514e0d3203c6df88ac72bf946344b8dca9651a1143af910888d`
- serveapi.go `182c13386e51d83531529bf424070c1fb7f64daadf6d7fa135009df38f2c73c9`
- serveviews.go `7e71b24a8788552c9e23745ceef3b5c28bb5e5a43e8e2c9d91ea8a78f785602f`
- serve_test.go `fe6b1bdb39f393195993b15441eafd71d243bce525f6d2dd1ea35e67df0dcde1`
- serve.txtar `e311aaf7bcb29eefbe12352b648aff31452de32fa723a727e200bede3cdf6ab9`

## Status

Starting point only: the files are `package main` against `wgh-lab`
internals (`Plan`, `baseJob`, results DB) and do not build standalone
yet. Next work is decoupling (talk to `wgh-lab` via CLI/files, no
imports).
