// Shared scaffold for the browser specs: temp lab (info files + a
// two-row results DB), a stub wgh-lab binary, and a server on an
// ephemeral port. Nothing touches the real lab.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const Better = require(ROOT + "/node_modules/better-sqlite3");

function fixture({ extraLanes = 0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-test-"));
  const vms = path.join(root, "vms");
  fs.mkdirSync(path.join(vms, "ed-a"), { recursive: true });
  fs.mkdirSync(path.join(vms, "hv1", "ed-b"), { recursive: true });
  // Extra lanes so layout tests get a sidebar tall enough to scroll.
  for (let i = 0; i < extraLanes; i++) {
    const name = "ed-" + String(i).padStart(2, "0");
    fs.mkdirSync(path.join(vms, name), { recursive: true });
    fs.writeFileSync(path.join(vms, name, "info"), `edition: ${name}\narch: arm64\nmade: 2026-11-24T20:53Z\nchecked: PASS ${name}\n`);
  }
  fs.writeFileSync(path.join(vms, "ed-a", "info"), "edition: ed-a\narch: arm64\nmade: 2026-11-24T20:53Z\nchecked: PASS ed-a on a clone\ninstall minutes: 6\n");
  fs.writeFileSync(path.join(vms, "ed-a", "base.qcow2"), Buffer.alloc(3 * 1024 * 1024));
  fs.writeFileSync(path.join(vms, "hv1", "ed-b", "info"), "edition: ed-b\narch: x86_64\nmade: 2026-11-27T11:31Z\nchecked: FAIL ed-b\nsize bytes: 1073741824\n");
  const dbFile = path.join(root, "results.db");
  const db = new Better(dbFile);
  db.exec("CREATE TABLE runs(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, started TEXT NOT NULL, ended TEXT, command TEXT, dir TEXT, \"commit\" TEXT)");
  db.exec("CREATE TABLE results(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, kind TEXT NOT NULL, test TEXT NOT NULL, name TEXT, suite TEXT, host TEXT, edition TEXT, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, base_made TEXT, package TEXT, package_sha256 TEXT, older TEXT, older_sha256 TEXT, log TEXT)");
  db.exec("CREATE TABLE builds(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, host TEXT NOT NULL, edition TEXT NOT NULL, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, made TEXT, log TEXT)");
  const r1 = db.prepare("INSERT INTO runs(kind, started, command, dir) VALUES (?,?,?,?)").run("lab", "2026-12-01T09:00", "wgh-lab connect", "2026-12-01T090000").lastInsertRowid;
  const res = db.prepare("INSERT INTO results(run, time, kind, test, suite, host, edition, result) VALUES (?,?,?,?,?,?,?,?)");
  res.run(r1, "2026-12-01T09:00:00+11:00", "lab", "3.2.3", "connect", "mac", "ed-a", "pass");
  res.run(r1, "2026-12-01T09:00:00+11:00", "lab", "3.2.4", "connect", "hv1", "ed-b", "pass");
  // Degenerate rows, shaped like the real DB: the lab's own Go tests
  // record empty host/edition. The tree must never turn these into a
  // phantom platform (that bug shipped once already).
  res.run(r1, "2026-12-01T09:00:00+11:00", "go", "TestSomething", "", "mac", "", "pass");
  res.run(r1, "2026-12-01T09:00:00+11:00", "go", "TestElse", "", "", "", "fail");
  db.prepare("INSERT INTO builds(run, time, host, edition, result, made, seconds) VALUES (?,?,?,?,?,?,?)")
    .run(r1, "2026-11-25T00:51:00+11:00", "mac", "ed-a", "ok", "2026-11-25T00:51Z", 360);
  db.close();
  const bin = path.join(root, "wgh-lab");
  fs.writeFileSync(bin, "#!/bin/sh\nlog=\"$WGH_ADMIN_STUB_LOG\"\necho \"stub got: $*\" >>\"$log\"\ncase \" $* \" in\n*\" stop \"*) echo \"stub stop: $*\" >>\"$log\"; exit 0;;\n*\" fail-me \"*) echo \"9 11:22:10 [wgh-lab] FAIL hv1 is held by pid 4123\"; echo \"wgh-lab: held by another wgh-lab: hv1\" >&2; exit 1;;\n*\" -dry-run \"*) echo \"stub preview: $*\"; exit 0;;\n*) echo \"stub run: $*\" >>\"$log\"; exec sleep 60;;\nesac\n");
  fs.chmodSync(bin, 0o755);
  return { root, vms, dbFile, bin, log: path.join(root, "stub.log") };
}

async function startServer(port, envExtra = {}, fixtureOpts = {}) {
  const fx = fixture(fixtureOpts);
  if (fixtureOpts.planYaml) {
    // WGH_LAB_CONFIG is the config dir itself: the plan sits at its top.
    fs.writeFileSync(path.join(fx.root, "plan.yaml"), fixtureOpts.planYaml);
  }
  if (fixtureOpts.sourcesYaml) {
    fs.writeFileSync(path.join(fx.root, "sources.yaml"), fixtureOpts.sourcesYaml);
  }
  const env = {
    ...process.env,
    RESULTS_DB: fx.dbFile,
    WGH_VMS: fx.vms,
    WGH_LAB_BIN: fx.bin,
    WGH_LAB_CONFIG: fx.root, // no plan.yaml here: specs stay hermetic, inventory disk-only
    WGH_ADMIN_STUB_LOG: fx.log,
    PORT: String(port),
    ...envExtra,
  };
  const srv = spawn(process.execPath, [path.join(ROOT, "server", "server.js")], { env, stdio: ["ignore", "pipe", "inherit"] });
  const dead = new Promise((r) => srv.on("exit", r));
  // Node leaves children running when it exits, and specs leave through
  // process.exit(), which skips their finally blocks. A leaked server
  // holds the inherited stderr open and a piped run never finishes.
  process.once("exit", () => srv.kill("SIGKILL"));
  // Signals skip the exit event unless turned into a normal exit.
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143], ["SIGHUP", 129]]) {
    process.once(signal, () => process.exit(code));
  }
  // Read the actual port back: pass 0 for an ephemeral one and parse it
  // out of the startup line, so specs never fight over fixed ports.
  let actual = port;
  if (Number(port) === 0) {
    const line = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no startup line")), 20000);
      let buf = "";
      srv.stdout.on("data", (c) => {
        buf += c;
        const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (m) {
          clearTimeout(t);
          resolve(m[0]);
        }
      });
    });
    actual = Number(line.match(/:(\d+)$/)[1]);
  }
  const base = `http://127.0.0.1:${actual}`;
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(base + "/api/health");
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    if (Date.now() - t0 > 20000) throw new Error("server did not start on " + actual);
    await new Promise((r) => setTimeout(r, 200));
  }
  return { fx, srv, dead, base };
}

module.exports = { ROOT, fixture, startServer };
