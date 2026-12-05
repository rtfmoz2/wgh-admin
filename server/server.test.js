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
  // Point the plan lookup at a scratch dir (no plan.yaml unless a test
  // writes one): the real ~/.wgh-lab/config must never leak into tests.
  process.env.WGH_LAB_CONFIG = path.join(root, "config");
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

test("inventory is the only base list the page needs", () => {
  const fx = fixtureLab();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const inv = S.inventory();
  assert.ok(inv.length >= 2 && inv.every((r) => r.lane && r.edition && r.state));
  S.closeDbs();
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

test("matchOnly follows shell glob rules, bare words match inside", () => {
  assert.ok(S.matchOnly("ed-a", "ed-a", ""));
  assert.ok(S.matchOnly("ed-a", "ed-a", "ed-*"));
  assert.ok(S.matchOnly("ed-a", "hv1/ed-a", "hv1/*"));
  assert.ok(S.matchOnly("debian-13-server", "mac/debian-13-server", "debian server"));
  assert.ok(S.matchOnly("ed-a", "hv1/ed-a", "ed-a hv1/ed-a"));
  assert.ok(!S.matchOnly("debian-13-server", "mac/debian-13-server", "debian cloud"));
  assert.ok(S.matchOnly("ed-a", "hv1/ed-a", "ed-b,hv1/ed-a"));
  assert.ok(S.matchOnly("debian-13-server", "mac/debian-13-server", "debian cloud,mac server"));
  assert.ok(!S.matchOnly("debian-13-server", "mac/debian-13-server", "debian cloud,mac workstation"));
  assert.ok(S.matchOnly("debian-13-server", "mac/debian-13-server", "debian"));
  assert.ok(S.matchOnly("alma-9-cloud", "hv1/alma-9-cloud", "CLOUD"));
  assert.ok(S.matchOnly("ed-a", "ed-a", "ed-?"));
  assert.ok(!S.matchOnly("ed-a", "ed-a", "ed-b"));
  assert.ok(!S.matchOnly("ed-a", "hv1/ed-a", "mac/*"));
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
  const filtered = S.inventory("ed-a");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].edition, "ed-a");
  assert.equal(S.inventory("hv1/*").length, 1);
  assert.equal(S.inventory("nope-*").length, 0);
  S.closeDbs();
});

test("inventory shows plan entries with no folder as missing", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), [
    "hosts:",
    "  hv1:",
    "    arch: x86_64",
    "    driver: proxmox",
    "    bases:",
    "      - ed-b",
    "      - ed-gone-remote",
    "bases:",
    "  - ed-a",
    "  - ed-gone",
    "",
  ].join("\n"));
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const inv = S.inventory();
  assert.equal(inv.length, 4);
  const byKey = Object.fromEntries(inv.map((r) => [(r.lane === "mac" ? r.edition : r.lane + "/" + r.edition), r]));
  assert.equal(byKey["ed-a"].state, "ready");
  assert.equal(byKey["hv1/ed-b"].state, "failed");
  assert.deepEqual(
    [byKey["ed-gone"].lane, byKey["ed-gone"].os, byKey["ed-gone"].arch, byKey["ed-gone"].state, byKey["ed-gone"].size, byKey["ed-gone"].pid],
    ["mac", "Mac", "arm64", "missing", "-", 0]
  );
  assert.deepEqual(
    [byKey["hv1/ed-gone-remote"].lane, byKey["hv1/ed-gone-remote"].os, byKey["hv1/ed-gone-remote"].arch, byKey["hv1/ed-gone-remote"].state],
    ["hv1", "Proxmox", "x86_64", "missing"]
  );
  assert.equal(inv.filter((r) => r.state === "ready").length, 1);
  assert.equal(S.inventory("hv1/*").length, 2);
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
    r = await fetch(base + "/api/inventory");
    assert.equal(r.status, 200);
    const inv = (await r.json()).inventory;
    assert.ok(inv.length >= 2 && inv.every((t) => t.lane && t.edition && t.state));
    r = await fetch(base + "/api/series?kind=lab");
    assert.equal(r.status, 200);
    assert.equal((await r.json()).series.length, 2);
  } finally {
    S.closeDbs();
    await new Promise((resolve) => srv.close(resolve));
  }
});

// Runner tests: a stub lab binary (sleep for commands, instant ok for
// stop/-dry-run) so no test ever touches the real lab.
function stubLabBin() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-stub-"));
  const bin = path.join(dir, "wgh-lab");
  fs.writeFileSync(bin, "#!/bin/sh\nlog=\"$WGH_ADMIN_STUB_LOG\"\ncase \" $* \" in\n*\" stop \"*) echo \"stub stopped$1\" >>\"$log\"; exit 0;;\n*\" -dry-run \"*) echo \"stub preview: $*\" >>\"$log\"; exit 0;;\n*) echo \"stub run: $*\" >>\"$log\"; exec sleep 60;;\nesac\n");
  fs.chmodSync(bin, 0o755);
  return { dir, bin, log: path.join(dir, "stub.log") };
}

async function runnerServer(t) {
  const fx = fixtureLab();
  const stub = stubLabBin();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  process.env.WGH_LAB_BIN = stub.bin;
  process.env.WGH_ADMIN_STUB_LOG = stub.log;
  S.closeDbs();
  // Reap any leftover from an earlier test through the real stop path.
  const srv = S.createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => {
    try {
      await fetch(base + "/api/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: S.getToken(), force: true }) });
    } catch { /* already idle */ }
    S.closeDbs();
    await new Promise((resolve) => srv.close(resolve));
  });
  const token = S.getToken();
  assert.ok(token && token.length >= 16, "startup token exists");
  return { base, token, stub };
}

const post = (base, p, body) =>
  fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("actions refuse non-POST and bad tokens", async (t) => {
  const { base, token } = await runnerServer(t);
  let r = await fetch(base + "/api/start");
  assert.equal(r.status, 405);
  r = await post(base, "/api/start", { command: "run" });
  assert.equal(r.status, 403);
  r = await post(base, "/api/start", { command: "run", token: "wrong" });
  assert.equal(r.status, 403);
  r = await post(base, "/api/stop", { token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).msg, /no run is under way/);
});

test("start runs the command, second start names it, stop ends it", async (t) => {
  const { base, token, stub } = await runnerServer(t);
  let r = await post(base, "/api/start", { command: "run", only: "ed-a", token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).started, /wgh-lab run -only ed-a/);
  r = await fetch(base + "/api/state");
  assert.match((await r.json()).running.display, /wgh-lab run/);
  r = await post(base, "/api/start", { command: "check", token });
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /is running/);
  r = await post(base, "/api/stop", { token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).msg, /asked|no run/);
  const log = fs.readFileSync(stub.log, "utf8");
  assert.ok(log.includes("stub run: run -only ed-a"), "stub lab saw the start:\n" + log);
  r = await post(base, "/api/stop", { token, force: true });
  assert.equal(r.status, 200);
  r = await fetch(base + "/api/state");
  assert.equal((await r.json()).running, null);
});

test("start refuses unknown commands with 400, before spawning", async (t) => {
  const { base, token } = await runnerServer(t);
  const r = await post(base, "/api/start", { command: "rm -rf", token });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /unknown command/);
  const st = await (await fetch(base + "/api/state")).json();
  assert.equal(st.running, null);
});

test("planFull reads lanes, flags, orphans, and settings", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.vms, "ed-orphan"), { recursive: true });
  fs.writeFileSync(path.join(fx.vms, "ed-orphan", "info"), "edition: ed-orphan\narch: arm64\nmade: 2026-11-25T00:51Z\nchecked: PASS ed-orphan\n");
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), [
    "packages: https://example.com/client/",
    "gateway:",
    "  host: gw-1.example.com",
    "  port: 9443",
    "hosts:",
    "  hv1:",
    "    arch: x86_64",
    "    driver: proxmox",
    "    bases:",
    "      - ed-b",
    "bases:",
    "  - ed-a",
    "  - ed-gone",
    "upgrade_from:",
    "  version: 0.22.11",
    "",
  ].join("\n"));
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const p = S.planFull();
  const byLane = Object.fromEntries(p.lanes.map((l) => [l.lane, l]));
  assert.deepEqual(Object.keys(byLane).sort(), ["hv1", "mac"]);
  assert.equal(byLane.mac.os, "Mac");
  assert.equal(byLane.hv1.driver, "proxmox");
  assert.equal(byLane.hv1.settings.arch, "x86_64");
  const macEd = Object.fromEntries(byLane.mac.editions.map((e) => [e.edition, e]));
  assert.deepEqual([macEd["ed-a"].built, macEd["ed-a"].state], [true, "ready"]);
  assert.deepEqual([macEd["ed-gone"].built, macEd["ed-gone"].state], [false, "missing"]);
  assert.equal(p.settings.gateway.host, "gw-1.example.com");
  assert.equal(p.settings.packages, "https://example.com/client/");
  assert.equal(p.settings.upgrade_from.version, "0.22.11");
  assert.deepEqual(p.orphans, [{ lane: "mac", edition: "ed-orphan", state: "ready" }]);
  S.closeDbs();
});

test("planFull is null when the plan cannot be read", () => {
  const fx = fixtureLab();
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  assert.equal(S.planFull(), null);
  S.closeDbs();
});

test("buildPlanArgs builds add/delete and refuses the rest", () => {
  assert.deepEqual(
    S.buildPlanArgs({ action: "add", edition: "ed-a", host: "mac", arch: "arm64" }),
    ["add", "ed-a", "-host", "mac", "-arch", "arm64"]
  );
  assert.deepEqual(
    S.buildPlanArgs({ action: "add", edition: "debian-13-cloud", host: "hv1", arch: "x86_64", image: "https://example.com/d.img", sums: "sha256:" + "ab".repeat(32) }),
    ["add", "debian-13-cloud", "-host", "hv1", "-arch", "x86_64", "-image", "https://example.com/d.img", "-sums", "sha256:" + "ab".repeat(32)]
  );
  assert.deepEqual(
    S.buildPlanArgs({ action: "delete", edition: "ed-a", host: "mac", arch: "arm64", purge: true }),
    ["delete", "ed-a", "-host", "mac", "-arch", "arm64", "-purge"]
  );
  for (const bad of [
    { action: "drop", edition: "ed-a", host: "mac", arch: "arm64" },
    { action: "add", edition: "../x", host: "mac", arch: "arm64" },
    { action: "add", edition: "ED-A", host: "mac", arch: "arm64" },
    { action: "add", edition: "ed-a", host: "nope", arch: "arm64" },
    { action: "add", edition: "ed-a", host: "mac", arch: "../../x" },
    { action: "add", edition: "ed-a", host: "mac", arch: "arm64", image: "ftp://x/y", sums: "none" },
    { action: "add", edition: "ed-a", host: "mac", arch: "arm64", image: "https://example.com/d.img", sums: "md5:abc" },
  ]) {
    assert.throws(() => S.buildPlanArgs(bad), /unknown plan action|bad edition|unknown host|bad arch|-image|-sums/);
  }
});

test("plan endpoints: read, preview, and guarded start", async (t) => {
  const { base, token } = await runnerServer(t);
  fs.mkdirSync(path.join(process.env.WGH_LAB_CONFIG), { recursive: true });
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "plan.yaml"), "bases:\n  - ed-a\n");
  let r = await fetch(base + "/api/plan");
  assert.equal(r.status, 200);
  const plan = (await r.json()).plan;
  assert.ok(plan.lanes.find((l) => l.lane === "mac").editions.find((e) => e.edition === "ed-a"));
  r = await post(base, "/api/plan-preview", { action: "add", edition: "ed-a", host: "mac", arch: "arm64", token });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).command, "wgh-lab add ed-a -host mac -arch arm64");
  r = await post(base, "/api/plan-preview", { action: "add", edition: "../x", host: "mac", arch: "arm64", token });
  assert.equal(r.status, 400);
  r = await post(base, "/api/plan-start", { action: "add", edition: "ed-a", host: "mac", arch: "arm64" });
  assert.equal(r.status, 403);
  r = await post(base, "/api/plan-start", { action: "drop", edition: "ed-a", host: "mac", arch: "arm64", token });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /unknown plan action/);
  r = await post(base, "/api/plan-start", { action: "add", edition: "ed-a", host: "mac", arch: "arm64", token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).started, /wgh-lab add ed-a -host mac -arch arm64/);
  r = await post(base, "/api/stop", { token, force: true });
  assert.equal(r.status, 200);
});

function writeSources(root, text) {
  fs.writeFileSync(path.join(root, "sources.yaml"), text);
}

const SOURCES = [
  "cloud:",
  "  ed-cloud:",
  "    arm64:",
  "      image: 'https://example.com/ed-cloud-arm64.qcow2'",
  "      sums: 'https://example.com/CHECKSUM'",
  "    x86_64:",
  "      image: 'https://example.com/ed-cloud-x86_64.qcow2'",
  "      sums: 'sha256:UNUSED'",
  "  ed-hand:",
  "    arm64:",
  "      image: '~/Downloads/ed-hand-dvd.iso'",
  "      sums: 'none'",
  "",
].join("\n");

test("sourcesPins parses the cloud section leniently", () => {
  const fx = fixtureLab();
  writeSources(fx.root + "/../..", "nonsense"); // wrong place: must not be read
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "config");
  writeSources(path.join(fx.root, "config"), SOURCES);
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const pins = S.sourcesPins();
  assert.equal(pins.length, 3);
  assert.deepEqual(pins[0], { edition: "ed-cloud", arch: "arm64", image: "https://example.com/ed-cloud-arm64.qcow2", sums: "https://example.com/CHECKSUM" });
  assert.equal(S.sourcesPins === null, false);
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "absent");
  assert.equal(S.sourcesPins(), null);
  S.closeDbs();
});

test("imagesFull joins pins with cache, hand files, and plan use", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "config");
  writeSources(path.join(fx.root, "config"), SOURCES);
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), ["hosts:", "  hv1:", "    arch: x86_64", "    driver: proxmox", "    bases:", "      - ed-cloud", "bases:", "  - ed-hand", ""].join("\n"));
  const iso = path.join(fx.vms, "iso", "cloud");
  fs.mkdirSync(iso, { recursive: true });
  fs.writeFileSync(path.join(iso, "ed-cloud-arm64.qcow2"), "fake-image-bytes");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const images = S.imagesFull();
  const byKey = Object.fromEntries(images.map((i) => [i.edition + "/" + i.arch, i]));
  assert.equal(byKey["ed-cloud/arm64"].cached, true);
  assert.equal(byKey["ed-cloud/arm64"].size, 16);
  assert.deepEqual(byKey["ed-cloud/arm64"].usedBy, ["hv1"]);
  assert.equal(byKey["ed-cloud/x86_64"].cached, false);
  assert.equal(byKey["ed-cloud/x86_64"].size, -1);
  assert.equal(byKey["ed-hand/arm64"].inCache, false);
  assert.ok(byKey["ed-hand/arm64"].file.endsWith("Downloads/ed-hand-dvd.iso"));
  assert.deepEqual(byKey["ed-hand/arm64"].usedBy, ["mac"]);
  S.closeDbs();
});

test("verifyImage decides sha256 pins and reports the rest", async () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "config");
  const crypto = require("node:crypto");
  const digest = crypto.createHash("sha256").update("fake-image-bytes").digest("hex");
  writeSources(path.join(fx.root, "config"), [
    "cloud:",
    "  ed-cloud:",
    "    arm64:",
    "      image: 'https://example.com/ed-cloud-arm64.qcow2'",
    "      sums: 'sha256:" + digest + "'",
    "",
  ].join("\n"));
  const iso = path.join(fx.vms, "iso", "cloud");
  fs.mkdirSync(iso, { recursive: true });
  fs.writeFileSync(path.join(iso, "ed-cloud-arm64.qcow2"), "fake-image-bytes");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  let r = await S.verifyImage({ edition: "ed-cloud", arch: "arm64" });
  assert.equal(r.code, 200);
  assert.equal(JSON.parse(r.body).match, true);
  r = await S.verifyImage({ edition: "nope", arch: "arm64" });
  assert.equal(r.code, 404);
  writeSources(path.join(fx.root, "config"), SOURCES.replace("https://example.com/CHECKSUM", "http://127.0.0.1:9/unreachable"));
  r = await S.verifyImage({ edition: "ed-cloud", arch: "arm64" });
  assert.equal(r.code, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.match, null);
  assert.match(body.note, /reported, not decided: couldn't fetch/);
  S.closeDbs();
});

test("purgeImage removes cache files and refuses hand files", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "config");
  writeSources(path.join(fx.root, "config"), SOURCES);
  const iso = path.join(fx.vms, "iso", "cloud");
  fs.mkdirSync(iso, { recursive: true });
  const cached = path.join(iso, "ed-cloud-arm64.qcow2");
  fs.writeFileSync(cached, "fake-image-bytes");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  let r = S.purgeImage({ edition: "ed-cloud", arch: "arm64" });
  assert.equal(r.code, 200);
  assert.equal(JSON.parse(r.body).bytes, 16);
  assert.equal(fs.existsSync(cached), false);
  r = S.purgeImage({ edition: "ed-cloud", arch: "arm64" });
  assert.equal(r.code, 400);
  r = S.purgeImage({ edition: "ed-hand", arch: "arm64" });
  assert.equal(r.code, 400);
  assert.match(JSON.parse(r.body).error, /iso cache/);
  r = S.purgeImage({ edition: "nope", arch: "arm64" });
  assert.equal(r.code, 404);
  S.closeDbs();
});

test("images endpoints: list, fetch preview/start guards", async (t) => {
  const { base, token } = await runnerServer(t);
  fs.mkdirSync(process.env.WGH_LAB_CONFIG, { recursive: true });
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "sources.yaml"), SOURCES);
  let r = await fetch(base + "/api/images");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).images.length, 3);
  r = await post(base, "/api/images/fetch-preview", { action: "fetch", host: "hv1", token });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).command, "wgh-lab media -from hv1");
  r = await post(base, "/api/images/fetch-preview", { action: "fetch", host: "nope", token });
  assert.equal(r.status, 400);
  r = await post(base, "/api/images/fetch-start", { action: "fetch", host: "hv1" });
  assert.equal(r.status, 403);
  r = await post(base, "/api/images/verify", { edition: "ed-cloud", arch: "arm64" });
  assert.equal(r.status, 403);
});

test("parseBasesDryRun names lanes needing a build", () => {
  const need = S.parseBasesDryRun([
    "hv1      rhel-9-server              base-kickstart.sh",
    "hv1      ed-cloud                   template on hv1 from its pinned image (no script)",
    "2 bases would be built",
    "",
  ].join("\n"));
  assert.deepEqual([...need].sort(), ["hv1/ed-cloud", "hv1/rhel-9-server"]);
  assert.deepEqual([...S.parseBasesDryRun("no bases would be built: all 74 base images are ready\n")], []);
  assert.deepEqual([...S.parseBasesDryRun("")], []);
});

test("templates lists what each lane clones from", async () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), [
    "hosts:", "  hv1:", "    arch: x86_64", "    driver: proxmox", "    bases:", "      - ed-b",
    "bases:", "  - ed-a", "  - ed-gone", "",
  ].join("\n"));
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  // The stub answers dry runs with a stub line: nothing needs building.
  const t = await S.templatesFull();
  const byKey = Object.fromEntries(t.templates.map((r) => [r.lane + "/" + r.edition, r]));
  assert.deepEqual([byKey["mac/ed-a"].kind, byKey["mac/ed-a"].state, byKey["mac/ed-a"].needsBuild], ["base", "ready", false]);
  assert.deepEqual([byKey["mac/ed-gone"].kind, byKey["mac/ed-gone"].state], ["base", "missing"]);
  assert.deepEqual([byKey["hv1/ed-b"].kind, byKey["hv1/ed-b"].state], ["template", "failed"]);
  assert.equal(byKey["hv1/ed-b"].only, "hv1/ed-b");
  assert.equal(t.note, "");
  S.closeDbs();
});

test("templates degrades when the dry run fails", async () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), "bases:\n  - ed-a\n");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  process.env.WGH_LAB_BIN = "/bin/false";
  S.closeDbs();
  const t = await S.templatesFull();
  assert.equal(t.templates.length, 1);
  assert.equal(t.templates[0].needsBuild, false);
  assert.match(t.note, /dry run unavailable/);
  S.closeDbs();
});

test("templates endpoint lists rows", async (t) => {
  const { base } = await runnerServer(t);
  fs.mkdirSync(process.env.WGH_LAB_CONFIG, { recursive: true });
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "plan.yaml"), "bases:\n  - ed-a\n");
  const r = await fetch(base + "/api/templates");
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.templates.length, 1);
  assert.equal(body.templates[0].kind, "base");
});

test("clonesFull lists the running change and building bases", async () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.vms, "locks"), { recursive: true });
  fs.writeFileSync(path.join(fx.vms, "locks", "ed-a"), String(process.pid) + "\n");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const idle = S.clonesFull();
  assert.equal(idle.running, null);
  assert.deepEqual(idle.building, [{ lane: "mac", edition: "ed-a", pid: process.pid }]);
  S.closeDbs();
});

test("buildCleanArgs allows only clean", () => {
  assert.deepEqual(S.buildCleanArgs({ action: "clean" }), ["clean"]);
  assert.throws(() => S.buildCleanArgs({ action: "purge" }), /unknown clones action/);
  assert.throws(() => S.buildCleanArgs({}), /unknown clones action/);
});

test("clones endpoints: list, clean preview, guarded start", async (t) => {
  const { base, token } = await runnerServer(t);
  let r = await fetch(base + "/api/clones");
  assert.equal(r.status, 200);
  const clones = await r.json();
  assert.equal(clones.running, null);
  assert.deepEqual(clones.building, []);
  r = await post(base, "/api/clean-preview", { action: "clean", token });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).command, "wgh-lab clean");
  r = await post(base, "/api/clean-preview", { action: "nope", token });
  assert.equal(r.status, 400);
  r = await post(base, "/api/clean-start", { action: "clean" });
  assert.equal(r.status, 403);
  r = await post(base, "/api/clean-start", { action: "clean", token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).started, /wgh-lab clean/);
  r = await post(base, "/api/start", { command: "run", token });
  assert.equal(r.status, 409);
  r = await post(base, "/api/stop", { token, force: true });
  assert.equal(r.status, 200);
});

test("plan settings drop trailing comments", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  fs.writeFileSync(path.join(fx.root, "config", "plan.yaml"), [
    "packages: https://example.com/client/ # the packages",
    "gateway:",
    "  host: gw-1.example.com # the gateway",
    "hosts:",
    "  hv1:",
    "    arch: x86_64",
    "    max: 9 # test machines at once",
    "    bases:",
    "      - ed-b",
    "bases:",
    "  - ed-a",
    "",
  ].join("\n"));
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const p = S.planFull();
  assert.equal(p.settings.packages, "https://example.com/client/");
  assert.equal(p.settings.gateway.host, "gw-1.example.com");
  assert.equal(p.lanes.find((l) => l.lane === "hv1").settings.max, "9");
  S.closeDbs();
});

test("buildFetchFile builds a curl download for uncached http pins", () => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  process.env.WGH_LAB_CONFIG = path.join(fx.root, "config");
  fs.writeFileSync(path.join(fx.root, "config", "sources.yaml"), [
    "cloud:",
    "  ed-a:",
    "    arm64:",
    "      image: 'https://example.com/ed-a-arm64.qcow2'",
    "      sums: 'https://example.com/CHECKSUM'",
    "  ed-hand:",
    "    arm64:",
    "      image: '~/Downloads/ed-hand-dvd.iso'",
    "      sums: 'none'",
    "",
  ].join("\n"));
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const job = S.buildFetchFile({ edition: "ed-a", arch: "arm64" });
  assert.equal(job.display, "fetch ed-a-arm64.qcow2");
  assert.deepEqual(job.cmd.slice(0, 6), ["curl", "-fsSL", "--retry", "5", "-C", "-"]);
  assert.ok(job.cmd.includes("https://example.com/ed-a-arm64.qcow2"));
  assert.ok(job.file.endsWith("iso/cloud/ed-a-arm64.qcow2"));
  assert.equal(job.part, job.file + ".part");
  assert.throws(() => S.buildFetchFile({ edition: "nope", arch: "arm64" }), /no pin/);
  assert.throws(() => S.buildFetchFile({ edition: "ed-hand", arch: "arm64" }), /hand-fetched/);
  fs.mkdirSync(path.join(fx.vms, "iso", "cloud"), { recursive: true });
  fs.writeFileSync(path.join(fx.vms, "iso", "cloud", "ed-a-arm64.qcow2"), "x");
  assert.throws(() => S.buildFetchFile({ edition: "ed-a", arch: "arm64" }), /already cached/);
  S.closeDbs();
});

test("fetch-file endpoints preview and refuse", async (t) => {
  const { base, token } = await runnerServer(t);
  fs.mkdirSync(process.env.WGH_LAB_CONFIG, { recursive: true });
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "sources.yaml"), [
    "cloud:", "  ed-a:", "    arm64:", "      image: 'https://example.com/ed-a-arm64.qcow2'", "      sums: 'https://example.com/CHECKSUM'", "",
  ].join("\n"));
  let r = await post(base, "/api/images/fetch-file-preview", { edition: "ed-a", arch: "arm64", token });
  assert.equal(r.status, 200);
  assert.match((await r.json()).command, /curl .*ed-a-arm64\.qcow2/);
  r = await post(base, "/api/images/fetch-file-preview", { edition: "nope", arch: "arm64", token });
  assert.equal(r.status, 400);
  r = await post(base, "/api/images/fetch-file-start", { edition: "ed-a", arch: "arm64" });
  assert.equal(r.status, 403);
});

test("matchSums reads GNU, BSD, and lone-hash sums", () => {
  const hex64 = "ab".repeat(32);
  const hex128 = "cd".repeat(64);
  assert.deepEqual(S.matchSums(`${hex64}  ed-a-arm64.qcow2\n`, "ed-a-arm64.qcow2"), { algo: "sha256", hex: hex64 });
  assert.deepEqual(S.matchSums(`${hex64} *ed-a-arm64.qcow2\n`, "ed-a-arm64.qcow2"), { algo: "sha256", hex: hex64 });
  assert.deepEqual(S.matchSums(`SHA256 (ed-a-arm64.qcow2) = ${hex64}\n`, "ed-a-arm64.qcow2"), { algo: "sha256", hex: hex64 });
  assert.deepEqual(S.matchSums(`SHA512 (ed-a-arm64.qcow2) = ${hex128}\n`, "ed-a-arm64.qcow2"), { algo: "sha512", hex: hex128 });
  assert.deepEqual(S.matchSums(`${hex64}\n`, "anything"), { algo: "sha256", hex: hex64 });
  assert.deepEqual(S.matchSums(`${hex64}  other.img\n`, "ed-a-arm64.qcow2"), null);
  assert.deepEqual(S.matchSums("", "ed-a-arm64.qcow2"), null);
});

test("verifyImage decides URL pins against the CHECKSUM file", async (t) => {
  const fx = fixtureLab();
  fs.mkdirSync(path.join(fx.root, "config"), { recursive: true });
  const crypto = require("node:crypto");
  const digest = crypto.createHash("sha256").update("fake-image-bytes").digest("hex");
  const http = require("node:http");
  const sums = `SHA256 (ed-x.qcow2) = WRONGHEX\n${digest}  ed-x.qcow2\n`;
  const srv = http.createServer((req, res) => res.end(sums));
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  const port = srv.address().port;
  fs.writeFileSync(path.join(fx.root, "config", "sources.yaml"), [
    "cloud:", "  ed-x:", "    arm64:",
    "      image: 'https://example.com/ed-x.qcow2'",
    `      sums: 'http://127.0.0.1:${port}/CHECKSUM'`, "",
  ].join("\n"));
  const iso = path.join(fx.vms, "iso", "cloud");
  fs.mkdirSync(iso, { recursive: true });
  fs.writeFileSync(path.join(iso, "ed-x.qcow2"), "fake-image-bytes");
  process.env.RESULTS_DB = fx.dbFile;
  process.env.WGH_VMS = fx.vms;
  S.closeDbs();
  const r = await S.verifyImage({ edition: "ed-x", arch: "arm64" });
  assert.equal(r.code, 200);
  const body = JSON.parse(r.body);
  assert.equal(body.match, true);
  assert.match(body.note, /distribution's CHECKSUM/);
  S.closeDbs();
});

test("a refused start launches nothing", async (t) => {
  const { base, token } = await runnerServer(t);
  fs.mkdirSync(process.env.WGH_LAB_CONFIG, { recursive: true });
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "sources.yaml"),
    "cloud:\n  ed-a:\n    arm64:\n      image: https://example.com/ed-a-arm64.qcow2\n      sums: none\n");
  // Count every launch: both the lab children and the curl download look
  // spawn up on child_process when they start.
  const cp = require("node:child_process");
  const real = cp.spawn;
  const launched = [];
  cp.spawn = (cmd, args, opts) => {
    launched.push([path.basename(cmd), ...args].join(" "));
    return real(cmd, args, opts);
  };
  t.after(() => { cp.spawn = real; });

  let r = await post(base, "/api/start", { command: "run", token });
  assert.equal(r.status, 200);
  assert.equal(launched.length, 1);

  for (const [url, fields] of [
    ["/api/start", { command: "check" }],
    ["/api/clean-start", { action: "clean" }],
    ["/api/plan-start", { action: "delete", edition: "ed-a", host: "mac", arch: "arm64", purge: true }],
    ["/api/images/fetch-start", { action: "fetch", host: "hv1" }],
    ["/api/images/fetch-file-start", { edition: "ed-a", arch: "arm64" }],
  ]) {
    r = await post(base, url, { ...fields, token });
    assert.equal(r.status, 409, url);
    assert.match((await r.json()).error, /wgh-lab run is running/, url);
    assert.deepEqual(launched.slice(1), [], url + " launched a refused command");
  }
});

// A stand-in wgh-lab with its own ending, for the run-outcome tests.
function endingStub(script) {
  const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-end-")), "wgh-lab");
  fs.writeFileSync(bin, "#!/bin/sh\n" + script + "\n");
  fs.chmodSync(bin, 0o755);
  process.env.WGH_LAB_BIN = bin;
}

// Wait for the run to be over and return what /api/state says about it.
async function outcome(base) {
  for (let i = 0; i < 100; i++) {
    const s = await (await fetch(base + "/api/state")).json();
    if (!s.running && s.last) return s.last;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail("no outcome reported");
}

const runOutput = () => fs.readFileSync(path.join(process.env.WGH_VMS, "logs", "admin-run.log"), "utf8");

test("a run the lab refuses is reported with the lab's own reason", async (t) => {
  const { base, token } = await runnerServer(t);
  endingStub([
    "echo '9          11:22:10 [wgh-lab] lock the hosts'",
    "echo '9          11:22:10 [wgh-lab] FAIL hv1 is held by pid 4123, wgh-lab build, since 11:20; wgh-lab stop, or wait for it'",
    "echo 'wgh-lab: held by another wgh-lab: hv1' >&2",
    "exit 1",
  ].join("\n"));
  await post(base, "/api/start", { command: "run", token });
  const last = await outcome(base);
  assert.equal(last.display, "wgh-lab run");
  assert.equal(last.ok, false);
  assert.equal(last.code, 1);
  assert.equal(last.stopped, false);
  assert.match(last.error, /hv1 is held by pid 4123/);
  assert.match(last.error, /wgh-lab: held by another wgh-lab: hv1/);
  assert.doesNotMatch(last.error, /lock the hosts/);

  // The page's live feed carries the same record.
  const ctl = new AbortController();
  const events = await fetch(base + "/events", { signal: ctl.signal });
  const { value } = await events.body.getReader().read();
  ctl.abort();
  assert.equal(JSON.parse(new TextDecoder().decode(value).replace(/^data: /, "")).last.error, last.error);
});

test("a failure with no marked lines reports the last output", async (t) => {
  const { base, token } = await runnerServer(t);
  endingStub("echo 'flag provided but not defined: -nope'; exit 2");
  await post(base, "/api/start", { command: "run", token });
  const last = await outcome(base);
  assert.equal(last.code, 2);
  assert.match(last.error, /flag provided but not defined/);
});

test("each run starts a fresh output file and a clean slate", async (t) => {
  const { base, token } = await runnerServer(t);
  endingStub("echo first-run; exit 1");
  await post(base, "/api/start", { command: "run", token });
  await outcome(base);
  endingStub("echo second-run");
  await post(base, "/api/start", { command: "check", token });
  const last = await outcome(base);
  assert.deepEqual([last.display, last.ok, last.code, last.error], ["wgh-lab check", true, 0, ""]);
  assert.equal(runOutput(), "second-run\n");
  endingStub("exec sleep 60");
  await post(base, "/api/start", { command: "smoke", token });
  assert.equal((await (await fetch(base + "/api/state")).json()).last, null);
});

test("a command that can't launch is reported", async (t) => {
  const { base, token } = await runnerServer(t);
  process.env.WGH_LAB_BIN = "/nonexistent/wgh-lab";
  await post(base, "/api/start", { command: "run", token });
  const last = await outcome(base);
  assert.equal(last.ok, false);
  assert.match(last.error, /can't launch.*ENOENT/);
});

test("a failed download is reported with curl's reason", async (t) => {
  const { base, token } = await runnerServer(t);
  fs.mkdirSync(process.env.WGH_LAB_CONFIG, { recursive: true });
  // Port 1 refuses the connection, so this needs no network.
  fs.writeFileSync(path.join(process.env.WGH_LAB_CONFIG, "sources.yaml"),
    "cloud:\n  ed-a:\n    arm64:\n      image: http://127.0.0.1:1/ed-a-arm64.qcow2\n      sums: none\n");
  const r = await post(base, "/api/images/fetch-file-start", { edition: "ed-a", arch: "arm64", token });
  assert.equal(r.status, 200);
  const last = await outcome(base);
  assert.equal(last.ok, false);
  assert.match(last.error, /^curl: /);
});

test("a run stopped from the page is not a failure", async (t) => {
  const { base, token } = await runnerServer(t);
  for (const force of [true, false]) {
    // The stand-in "stop" ends the sleeping run the way each stop does.
    endingStub('case " $* " in *" stop "*) [ -f "$0.pid" ] && kill $(cat "$0.pid"); exit 0;; esac\necho $$ >"$0.pid"; exec sleep 60');
    await post(base, "/api/start", { command: "run", token });
    await new Promise((r) => setTimeout(r, 300));
    await post(base, "/api/stop", { token, force });
    const last = await outcome(base);
    assert.equal(last.stopped, true, "force " + force);
    assert.equal(last.ok, false, "force " + force);
  }
});
