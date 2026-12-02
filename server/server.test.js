// wgh-admin server tests: node:test, no dependencies. Offline, seconds.
// Fixtures are built from scratch in a temp dir (never the real lab).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Database = require("better-sqlite3");

const S = require("./server.js");

function fixtureLab() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-test-"));
  const vms = path.join(root, "vms");
  fs.mkdirSync(path.join(vms, "ed-a"), { recursive: true });
  fs.mkdirSync(path.join(vms, "hv1", "ed-b"), { recursive: true });
  fs.writeFileSync(path.join(vms, "ed-a", "info"), "edition: ed-a\narch: arm64\nmade: 2026-11-25T00:51Z\nchecked: PASS ed-a on a clone\ninstall minutes: 6\n");
  fs.writeFileSync(path.join(vms, "ed-a", "base.qcow2"), Buffer.alloc(3 * 1024 * 1024));
  fs.writeFileSync(path.join(vms, "hv1", "ed-b", "info"), "edition: ed-b\narch: x86_64\nmade: 2026-11-27T11:31Z\nchecked: FAIL ed-b (oops)\nsize bytes: 1073741824\n");
  const dbFile = path.join(root, "results.db");
  const db = new Database(dbFile);
  db.exec("CREATE TABLE runs(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, started TEXT NOT NULL, ended TEXT, command TEXT, dir TEXT, \"commit\" TEXT)");
  db.exec("CREATE TABLE results(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, kind TEXT NOT NULL, test TEXT NOT NULL, name TEXT, suite TEXT, host TEXT, edition TEXT, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, base_made TEXT, package TEXT, package_sha256 TEXT, older TEXT, older_sha256 TEXT, log TEXT)");
  db.exec("CREATE TABLE builds(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, host TEXT NOT NULL, edition TEXT NOT NULL, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, made TEXT, log TEXT)");
  const run = db.prepare("INSERT INTO runs(kind, started, command, dir) VALUES (?,?,?,?)");
  const r1 = run.run("lab", "2026-12-01 09:00", "wgh-lab connect", "2026-12-01T090000").lastInsertRowid;
  const res = db.prepare("INSERT INTO results(run, time, kind, test, suite, host, edition, result) VALUES (?,?,?,?,?,?,?,?)");
  res.run(r1, "2026-12-01T09:00:00+11:00", "lab", "3.2.1", "connect", "mac", "ed-a", "pass");
  res.run(r1, "2026-12-01T09:00:00+11:00", "lab", "3.2.2", "connect", "hv1", "ed-b", "fail");
  const bld = db.prepare("INSERT INTO builds(run, time, host, edition, result, made, seconds) VALUES (?,?,?,?,?,?,?)");
  bld.run(r1, "2026-11-25T00:51:00+11:00", "mac", "ed-a", "ok", "2026-11-25T00:51Z", 360);
  db.close();
  return { root, vms, dbFile };
}

test("humanSize formats like wgh-lab list", () => {
  assert.equal(S.humanSize(3 * 1024 * 1024 * 1024), "3.0 GiB");
  assert.equal(S.humanSize(972 * 1024 * 1024), "972 MiB");
  assert.equal(S.humanSize(5 * 1024), "5 KiB");
});

test("previewArgs builds the allowlisted command and refuses the rest", () => {
  assert.deepEqual(S.previewArgs({ command: "run", only: "ed-a", keep: true }), ["run", "-only", "ed-a", "-keep", "-dry-run"]);
  assert.deepEqual(S.previewArgs({ command: "build", debug: true, max: "2", timeout: "3h" }), ["bases", "-debug", "-max", "2", "-timeout", "3h", "-dry-run"]);
  assert.throws(() => S.previewArgs({ command: "rm -rf" }), /unknown command/);
  assert.throws(() => S.previewArgs({ command: "run", debug: true }), /takes -keep/);
  assert.throws(() => S.previewArgs({ command: "build", keep: true }), /takes -force/);
});

test("series/builds/runs read the fixture DB", { skip: false }, () => {
  const fx = fixtureLab();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const rows = S.series({});
  assert.equal(rows.length, 2);
  assert.equal(rows[0].passes + rows[0].fails, rows[0].n);
  assert.equal(S.builds().length, 1);
  assert.equal(S.runs().length, 1);
  S.closeDbs();
});

test("inventory reads info files, sizes, states — and the tree has no phantom host", () => {
  const fx = fixtureLab();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const inv = S.inventory();
  assert.equal(inv.length, 2);
  const byEd = Object.fromEntries(inv.map((r) => [r.edition, r]));
  assert.equal(byEd["ed-a"].state, "ready");
  assert.equal(byEd["ed-a"].size, "3 MiB");
  assert.equal(byEd["ed-a"].lane, "mac");
  assert.equal(byEd["ed-b"].state, "failed");
  assert.equal(byEd["ed-b"].size, "1.0 GiB");
  assert.equal(byEd["ed-b"].lane, "hv1");
  const tree = S.treeLanes();
  assert.deepEqual(tree.map((t) => t.host).sort(), ["hv1", "mac"]);
  assert.ok(!tree.some((t) => !t.host || !t.edition), "no empty host/edition in tree");
  S.closeDbs();
});

test("inventory marks a live-locked base as building", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.vms, "locks"), { recursive: true });
  fs.writeFileSync(path.join(fx.vms, "locks", "ed-a"), String(process.pid) + "\n");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const inv = S.inventory();
  assert.equal(inv.find((r) => r.edition === "ed-a").state, "building");
  S.closeDbs();
});

test("HTTP: health + series + inventory round-trip on an ephemeral port", async () => {
  const fx = fixtureLab();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const srv = S.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    let r = await fetch(base + "/api/health");
    assert.equal(r.status, 200);
    r = await fetch(base + "/api/tree");
    assert.equal(r.status, 200);
    const tree = (await r.json()).tree;
    assert.ok(tree.length >= 2 && tree.every((t) => t.host && t.edition));
    r = await fetch(base + "/api/series?kind=lab");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).series.length, 2);
  } finally {
    S.closeDbs();
    await new Promise((resolve) => srv.close(resolve));
  }
});
