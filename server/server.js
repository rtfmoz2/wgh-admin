// wgh-admin server.
//
// A small admin web interface for the wgh-lab test lab. It serves the
// built Svelte frontend (frontend/dist, same origin) and a JSON API over
// three things the lab already writes:
//
//   - results.db ......... test/build history (opened read-only)
//   - base info files .... per-edition inventory under ~/.cache/wgh-vms
//   - the wgh-lab binary  command and control (list, -dry-run previews)
//
// It never imports lab code and never writes lab state. Run with:
//   node server/server.js            (PORT env, default 8470)
// Test with:
//   npm test.                        (node:test, offline fixtures)
//
// Requires Node 22+ (uses node:http, node:child_process, node:test)
// and one dependency: better-sqlite3 (prebuilt binaries, no compiler).

const http = require("node:http");
const { execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");

// ---------------------------------------------------------------------------
// Configuration: everything is an env var with a this-Mac default, so the
// tests can point the whole server at a scratch fixture by setting env.
// ---------------------------------------------------------------------------

const dbFor = new Map();

/** Open (and cache) the read-only handle for the results database. */
function db() {
  const file = process.env.RESULTS_DB || `${process.env.HOME}/.cache/wgh-vms/results.db`;
  if (!dbFor.has(file)) dbFor.set(file, new Database(file, { readonly: true, fileMustExist: true }));
  return dbFor.get(file);
}

/** Close cached handles (tests call this between fixtures). */
function closeDbs() {
  for (const d of dbFor.values()) d.close();
  dbFor.clear();
}

/** Root of the lab's on-disk state (base folders, locks, results.db). */
const vmRoot = () => process.env.WGH_VMS || `${process.env.HOME}/.cache/wgh-vms`;

/**
 * The wgh-lab binary to shell out to for command and control, looked up
 * on PATH by default (override with WGH_LAB_BIN, e.g. a scratch build).
 */
const labBin = () => process.env.WGH_LAB_BIN || "wgh-lab";

/** Where the current run's own output goes, overwritten at each start.
  wgh-lab writes its step entries to logs/lab.log itself; this file is
  only for the child this server started, so a failure can be read back
  without picking up another run's lines. */
const runLog = () => path.join(vmRoot(), "logs", "admin-run.log");

/** Spawn a child with stdout and stderr in a fresh run log. A file, not
  a pipe, so the child doesn't depend on this server staying up. */
function spawnLogged(cmd, args) {
  fs.mkdirSync(path.dirname(runLog()), { recursive: true });
  const out = fs.openSync(runLog(), "w");
  try {
    const { spawn } = require("node:child_process");
    return spawn(cmd, args, { stdio: ["ignore", out, out] });
  } finally {
    fs.closeSync(out);
  }
}

/** Why the last run failed, from its output: the lines marked as errors
  (the lab's FAIL entries and "wgh-lab:" line, curl's "curl:"), or its
  last lines when none is marked. */
function failureLines() {
  let text = "";
  try {
    const buf = fs.readFileSync(runLog());
    text = buf.subarray(Math.max(0, buf.length - 64 * 1024)).toString("utf8");
  } catch {
    return "";
  }
  const lines = text.split("\n").filter((l) => l.trim());
  const marked = lines.filter((l) => /(^|\s)FAIL\s|^wgh-lab: |^curl: /.test(l));
  return (marked.length ? marked : lines).slice(-5).map((l) => l.slice(0, 300)).join("\n");
}

// ---------------------------------------------------------------------------
// Runner state: at most one lab-changing child at a time (single writer).
// Only this module touches `running`; every read goes through
// runningState(), which reaps a finished child first.
// ---------------------------------------------------------------------------

/** CSRF-style token minted at startup. Pages fetch it same-origin and
  must POST it back with every action, so another site open in the
  browser can't start or stop runs. */
const token = require("node:crypto").randomBytes(16).toString("hex");

/** The one running change, if any: {display, child, started}. */
let running = null;

/** How the latest run ended; null before the first and while one runs. */
let lastRun = null;

/** Start one lab command as a child of this server (spawn seam: tests
  replace it with a fake; production shells out to wgh-lab itself). */
let spawnChild = (args) => spawnLogged(labBin(), args);

/** The running change, or null (reaps a finished child first). A child
  whose exitCode or signalCode is set has ended one way or another. */
function runningState() {
  if (running && (running.child.exitCode !== null || running.child.signalCode !== null)) running = null;
  return running;
}

/** The single-writer lock: throws a 409 naming the running change. */
function refuseIfRunning() {
  const cur = runningState();
  if (cur) {
    throw Object.assign(new Error(`${cur.display} is running (since ${cur.started.toLocaleTimeString()}); wait for it or stop it first`), { code: 409 });
  }
}

/** Record cmd as the running change; a second start names what's running.
  kind is "lab" for wgh-lab children (stopped through the lab) or
  "plain" for anything else (a graceful stop interrupts it direct). */
function startRun(display, child, kind = "lab") {
  refuseIfRunning();
  const r = { display, child, started: new Date(), kind, stopped: false };
  let ended = false;
  const end = (code, signal, launchError) => {
    if (ended) return;
    ended = true;
    if (running === r) running = null;
    const ok = code === 0;
    lastRun = {
      display,
      started: r.started.toISOString(),
      ended: new Date().toISOString(),
      ok,
      code,
      signal,
      stopped: r.stopped,
      error: ok ? "" : launchError || failureLines(),
    };
  };
  child.on("exit", (code, signal) => end(code, signal));
  child.on("error", (e) => end(null, null, "can't launch: " + e.message));
  lastRun = null;
  running = r;
  return r;
}

/**
 * Spawn an already-allowlisted child as the single running change.
 * The token check and the child construction happen in the caller;
 * this owns the refuse-or-spawn tail every start endpoint shares.
 * The lock is checked before spawning, so a refused start launches
 * nothing. Keep it free of awaits: nothing may run between the check
 * and startRun recording the child.
 */
function startChild(res, display, spawnFn, onExit, kind = "lab") {
  try {
    refuseIfRunning();
  } catch (e) {
    const r = json({ error: e.message }, e.code);
    res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
    return;
  }
  let child;
  try {
    child = spawnFn();
  } catch (e) {
    const r = json({ error: "can't start: " + String((e && e.message) || e) }, 500);
    res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
    return;
  }
  if (onExit) child.on("exit", onExit);
  startRun(display, child, kind);
  const r = json({ started: display });
  res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
}

function startFromArgs(res, args) {
  startChild(res, "wgh-lab " + args.join(" "), () => spawnChild(args));
}

/** Escape text for embedding in HTML. */
const esc = (s) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// The commands the launcher may start (shell name -> wgh-lab command).
const CMD_MAP = { build: "bases", run: "run", check: "check", connect: "connect", smoke: "smoke", lifecycle: "lifecycle" };

// Lanes: where a base lives and what runs it. This is a deliberate
// simplification — the plan owns the real mapping; a lane here is just
// "this Mac" (mac) or one of the two remote builders (hv1, pc).
const LANES = { mac: { os: "Mac", arch: "arm64" }, hv1: { os: "Proxmox", arch: "x86_64" }, pc: { os: "Hyper-V", arch: "x86_64" } };

// ---------------------------------------------------------------------------
// wgh-lab subprocesses: the only way the page starts anything (previews,
// starts, stops). Stdout wins; stderr is the fallback because `wgh-lab -h`
// prints usage there with exit code 0.
// ---------------------------------------------------------------------------

/** Run the lab binary (or any command) and return combined output. */
function run(cmd, args, timeout = 60000) {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout }, (err, stdout, stderr) =>
      err && !stdout && !stderr
        ? reject(Object.assign(new Error(stderr || err.message), { stdout, stderr }))
        : resolve(stdout || stderr)
    )
  );
}

// ---------------------------------------------------------------------------
// Results database: small read-only queries. The DB lives page-cached, so
// these are sub-millisecond; no pooling or caching layer is needed.
// ---------------------------------------------------------------------------

/** All rows for a SELECT (better-sqlite3 returns plain objects). */
const q = (sql) => db().prepare(sql).all();

/** Test series matching the optional kind/host/edition filters, newest effort first. */
function series(f) {
  const w = [];
  if (f.kind) w.push(`kind='${f.kind.replace(/'/g, "''")}'`);
  if (f.host) w.push(`host='${f.host.replace(/'/g, "''")}'`);
  if (f.edition) w.push(`edition='${f.edition.replace(/'/g, "''")}'`);
  const where = w.length ? "WHERE " + w.join(" AND ") : "";
  return q(`SELECT kind, test, host, edition, COUNT(*) AS n, SUM(result='pass') AS passes,
    SUM(result!='pass') AS fails, MAX(time) AS last_time FROM results
    ${where} GROUP BY kind, test, host, edition ORDER BY n DESC LIMIT 20`);
}

/** Latest build rows, newest first (the Builds tab). */
function builds() {
  return q(`SELECT host, edition, arch, result, made, seconds, time FROM builds ORDER BY time DESC LIMIT 20`);
}

/** Recent runs, newest first (the Status tab). */
function runs() {
  return q(`SELECT id, kind, started, command, dir FROM runs ORDER BY id DESC LIMIT 10`);
}

// ---------------------------------------------------------------------------
// Run-tab form: turn ticked boxes into the exact command the shell would
// take, plus a -dry-run preview. Anything off the allowlist — an unknown
// command, a flag its command doesn't take — is refused with why, so the
// page can never be used to run an arbitrary command on the Mac.
// ---------------------------------------------------------------------------

/**
 * Build the child command for a Run-tab form: [wgh-lab-cmd, ...flags].
 * Throws a human-readable refusal for anything off the allowlist.
 */
function buildArgs(f) {
  const cmd = CMD_MAP[f.command];
  if (!cmd) throw new Error(`unknown command ${JSON.stringify(f.command || "")}`);
  const flags = [];
  if (f.only) flags.push("-only", f.only);
  if (f.command === "build") {
    if (f.keep || f.reboot) throw new Error("build takes -force, -debug, -max, -timeout");
    if (f.debug) flags.push("-debug");
    if (f.max) flags.push("-max", String(f.max));
    if (f.timeout) flags.push("-timeout", f.timeout);
  } else {
    if (f.debug || f.max || f.timeout) throw new Error(`${f.command} takes -keep, -reboot, -force`);
    if (f.keep) flags.push("-keep");
    if (f.reboot) flags.push("-reboot");
  }
  if (f.force) flags.push("-force");
  return [cmd, ...flags];
}

/** The preview is the same command with -dry-run: list what would run. */
function previewArgs(f) {
  return [...buildArgs(f), "-dry-run"];
}

/** Read a JSON request body ({} when empty or unparseable — the form
  fields, not the token, are what matters for error messages). */
function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

/** Refuse anything but a token-carrying POST. Returns the parsed body
  when the handler may proceed; otherwise it has already answered. */
async function checkAction(req, res) {
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" }).end('{"error":"use POST"}');
    return null;
  }
  const body = await readJsonBody(req);
  if (body.token !== token) {
    res.writeHead(403, { "Content-Type": "application/json" }).end('{"error":"bad token: reload the page and try again"}');
    return null;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Base inventory: a native reimplementation of `wgh-lab list` from the
// files the lab writes, so the Bases stage needs no lab process:
//
//   <base>/info ......... `key: value` lines (edition, arch, made, checked,
//                         install minutes, size bytes for remote bases)
//   <base>/base.qcow2 ... local disk image; its byte size is the Size column
//   locks/<base> ....... a PID file while a build holds the base; a live
//                         PID means state "building"
//   results DB .......... last passing connect per base (the Tested column)
//
// State precedence mirrors the shell: building > ready ("checked: PASS …")
// > failed ("checked: FAIL…") > unchecked (disk present) > missing.
// ---------------------------------------------------------------------------

/**
 * Where the lab keeps its configuration (mirrors the lab's own
 * convention: `$WGH_LAB_CONFIG` overrides, else `~/.wgh-lab/config`).
 * Reading the plan is how the inventory knows every base the plan
 * names — including ones with no folder on disk yet, which `wgh-lab
 * list` reports as missing.
 */
const labConfigDir = () => process.env.WGH_LAB_CONFIG || path.join(process.env.HOME || "", ".wgh-lab", "config");

/**
 * Every base the plan names, as {lane, edition}: the top-level `bases:`
 * list is this Mac's lane, each host's `bases:` list is that host's lane
 * (only lanes this server knows — see LANES). Null when the plan can't
 * be read, and the inventory stays disk-only as before.
 */
function planExpected() {
  let text;
  try {
    text = fs.readFileSync(path.join(labConfigDir(), "plan.yaml"), "utf8");
  } catch {
    return null;
  }
  const out = [];
  const seen = new Set();
  const add = (lane, edition) => {
    if (!LANES[lane] || !edition) return;
    const k = lane + "/" + edition;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ lane, edition });
  };
  let top = "";
  let host = "";
  let inBases = false;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    const t = line.trim();
    if (indent === 0 && t.endsWith(":")) { top = t.slice(0, -1); host = ""; inBases = false; continue; }
    if (top === "bases" && t.startsWith("- ")) { add("mac", t.slice(2).trim().split(/\s+/)[0]); continue; }
    if (top !== "hosts") continue;
    if (indent === 2 && t.endsWith(":")) { host = t.slice(0, -1); inBases = false; continue; }
    if (host && indent === 4) { inBases = t === "bases:"; continue; }
    if (inBases && t.startsWith("- ")) add(host, t.slice(2).trim().split(/\s+/)[0]);
  }
  return out;
}

/**
 * The whole plan: lanes with their editions plus the background
 * settings, so the Plan stage can show what should exist (and what
 * the lab works with) straight from `plan.yaml`. Membership rows
 * carry their build state from inventory(): member + built, member
 * + missing, or orphan (built, not in the plan). Null when the plan
 * can't be read.
 */
function planFull() {
  let text;
  try {
    text = fs.readFileSync(path.join(labConfigDir(), "plan.yaml"), "utf8");
  } catch {
    return null;
  }
  const lanes = {};
  const lane = (name) => {
    if (!lanes[name] && LANES[name]) {
      lanes[name] = {
        lane: name,
        os: LANES[name].os,
        arch: LANES[name].arch,
        driver: name === "mac" ? "qemu" : "",
        editions: [],
        settings: {},
      };
    }
    return lanes[name] || null;
  };
  const settings = { gateway: {}, packages: "", upgrade_from: {} };
  // Plan values carry trailing "# comment" notes; the page shows the value.
  const clean = (v) => v.replace(/\s+#.*$/, "");
  let top = "";
  let host = "";
  let inBases = false;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    const t = line.trim();
    if (indent === 0) {
      const m = t.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (!m) continue;
      top = m[1];
      host = "";
      inBases = false;
      if (top === "packages" && m[2]) settings.packages = clean(m[2]);
      continue;
    }
    if (top === "bases" && indent === 2 && t.startsWith("- ")) {
      const l = lane("mac");
      if (l && t.slice(2).trim()) l.editions.push(t.slice(2).trim().split(/\s+/)[0]);
      continue;
    }
    if (top === "hosts") {
      if (indent === 2 && t.endsWith(":")) {
        host = t.slice(0, -1);
        inBases = false;
        lane(host);
        continue;
      }
      const l = lane(host);
      if (!l) continue;
      if (inBases && !(t.startsWith("- ") && indent > 4)) inBases = false;
      if (inBases) {
        if (t.slice(2).trim()) l.editions.push(t.slice(2).trim().split(/\s+/)[0]);
        continue;
      }
      if (indent === 4 && t === "bases:") { inBases = true; continue; }
      if (indent === 4) {
        inBases = false;
        const m = t.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (m) {
          l.settings[m[1]] = clean(m[2]);
          if (m[1] === "arch" && m[2]) l.arch = m[2];
          if (m[1] === "driver" && m[2]) l.driver = m[2];
        }
        continue;
      }
      continue;
    }
    if (top === "gateway" && indent === 2) {
      const m = t.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (m) settings.gateway[m[1]] = clean(m[2]);
      continue;
    }
    if (top === "upgrade_from" && indent === 2) {
      const m = t.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (m) settings.upgrade_from[m[1]] = clean(m[2]);
      continue;
    }
  }
  // Build state per member, from the same inventory the Bases stage
  // shows, so the two views can't disagree.
  const byKey = {};
  for (const r of inventory()) byKey[r.lane + "/" + r.edition] = r;
  const members = new Set();
  const out = [];
  for (const name of Object.keys(lanes)) {
    const l = lanes[name];
    const rows = [];
    for (const edition of l.editions) {
      const key = name + "/" + edition;
      members.add(key);
      const inv = byKey[key];
      rows.push({ edition, built: !!inv && inv.state !== "missing", state: inv ? inv.state : "missing" });
    }
    out.push({ lane: l.lane, os: l.os, arch: l.arch, driver: l.driver, settings: l.settings, editions: rows });
  }
  const orphans = [];
  for (const r of Object.values(byKey)) {
    const key = r.lane + "/" + r.edition;
    if (!members.has(key) && r.state !== "missing") orphans.push({ lane: r.lane, edition: r.edition, state: r.state });
  }
  return { lanes: out, orphans, settings };
}

/** Edition names the lab accepts (mirrors its own check): lowercase
  letters and digits joined by single dots or dashes. Anything else
  can't name a path inside its own base, so the page refuses it. */
const EDITION_RE = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

/**
 * Where the lab pins its media (`sources.yaml` next to the plan).
 * Only -cloud editions are pinned; anything else an edition builds
 * from is hardcoded in its base script and out of scope here.
 */
const sourcesPath = () => path.join(labConfigDir(), "sources.yaml");

/**
 * Every pinned image as {edition, arch, image, sums}. Lenient on
 * purpose: a malformed row is skipped, never a 500 — the lab stays
 * the strict one (`loadSources` refuses to run on it). Null when the
 * file can't be read.
 */
function sourcesPins() {
  let text;
  try {
    text = fs.readFileSync(sourcesPath(), "utf8");
  } catch {
    return null;
  }
  const out = [];
  let top = "";
  let cur = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const indent = line.match(/^ */)[0].length;
    const t = line.trim();
    if (indent === 0) {
      top = t.endsWith(":") ? t.slice(0, -1) : "";
      cur = null;
      continue;
    }
    if (top !== "cloud") continue;
    if (indent === 2 && t.endsWith(":")) {
      if (cur && cur.arch) out.push(cur);
      cur = { edition: t.slice(0, -1), arch: "", image: "", sums: "" };
      continue;
    }
    if (indent === 4 && t.endsWith(":") && cur) {
      if (cur.arch) out.push(cur);
      cur = { edition: cur.edition, arch: t.slice(0, -1), image: "", sums: "" };
      continue;
    }
    if (indent === 6 && cur && cur.arch) {
      const m = t.match(/^(image|sums):\s*(.*)$/);
      if (m) cur[m[1]] = m[2].replace(/^['"]|['"]$/g, "");
      continue;
    }
  }
  if (cur && cur.arch) out.push(cur);
  return out.filter((p) => p.image || p.sums);
}

/**
 * Pins joined against what's actually on disk: cache files under
 * the iso cache for http(s) pins, the hand-fetched file itself for
 * ~/Downloads pins. usedBy names the plan lanes building the
 * edition, so an unused pin stands out. Null when sources.yaml
 * can't be read.
 */
function imagesFull() {
  const pins = sourcesPins();
  if (!pins) return null;
  const use = {};
  try {
    const p = planFull();
    if (p) for (const l of p.lanes) for (const e of l.editions) (use[e.edition] = use[e.edition] || []).push(l.lane);
  } catch {
    /* plan problems must not break the images view */
  }
  return pins.map((pin) => {
    const { file, inCache } = pinFile(pin);
    let size = -1;
    if (file) {
      try {
        size = fs.statSync(file).size;
      } catch {
        /* missing */
      }
    }
    return { ...pin, file, inCache, cached: size >= 0, size, usedBy: use[pin.edition] || [] };
  });
}

/**
 * Parse `wgh-lab bases -dry-run` into lane/edition keys that need a
 * (re)build: one per line ("hv1 rhel-9-server base-kickstart.sh"),
 * then the "N bases would be built" count line, which is skipped.
 * Local and fast (the lab decides from info files, no host queries),
 * so the Templates stage can call it on every load.
 */
function parseBasesDryRun(text) {
  const need = new Set();
  for (const line of String(text || "").split("\n")) {
    if (line.includes("would be built")) continue;
    // Job lines: "lane edition base-foo.sh", or "lane edition
    // template on HOST from its pinned image (no script)".
    const m = line.match(/^\s*(\S+)\s+(\S+)\s+(base-\S+\.sh|template on \S.*)$/);
    if (m) need.add(m[1] + "/" + m[2]);
  }
  return need;
}

/**
 * What each lane clones from, per plan member: on this Mac the base
 * itself (the base IS the template), on hv1/pc the platform template
 * made from the base. State mirrors inventory() — the same query the
 * Bases stage shows, so the two views can't disagree. needsBuild
 * comes from `bases -dry-run`: the lab's own verdict on what needs
 * (re)building. When the dry run fails the rows still list, flagged
 * with why.
 */
async function templatesFull() {
  const plan = planFull();
  if (!plan) return null;
  const byKey = {};
  for (const r of inventory()) byKey[r.lane + "/" + r.edition] = r;
  let need = new Set();
  let dryNote = "";
  try {
    need = parseBasesDryRun(await run(labBin(), ["bases", "-dry-run"]));
  } catch (e) {
    dryNote = "dry run unavailable: " + String((e && e.message) || e).split("\n")[0];
  }
  const keyOf = (lane, edition) => (lane === "mac" ? edition : lane + "/" + edition);
  const rows = [];
  for (const l of plan.lanes) {
    for (const e of l.editions.map((x) => x.edition)) {
      const key = l.lane + "/" + e;
      const inv = byKey[key];
      rows.push({
        lane: l.lane,
        edition: e,
        kind: l.lane === "mac" ? "base" : "template",
        state: inv ? inv.state : "missing",
        needsBuild: need.has(key) || need.has(keyOf(l.lane, e)),
        only: keyOf(l.lane, e),
      });
    }
  }
  rows.sort((a, b) => (a.lane + a.edition < b.lane + b.edition ? -1 : 1));
  return { templates: rows, note: dryNote };
}

/**
 * Live clones: test machines and builds running right now. The
 * single lab child (one at a time, see startRun) plus every base a
 * lock pid holds (inventory() already resolves live pids). Recent
 * runs stay on /api/runs; this is only what's alive.
 */
function clonesFull() {
  const cur = runningState();
  const building = inventory()
    .filter((r) => r.state === "building")
    .map((r) => ({ lane: r.lane, edition: r.edition, pid: r.pid }));
  return {
    running: cur ? { display: cur.display, started: cur.started.toISOString() } : null,
    building,
  };
}

/**
 * Build the child command for the Clones upkeep form. Only `clean`
 * runs a child (it destroys kept/killed-run machines and joins the
 * single-writer queue); stop has its own endpoint.
 */
function buildCleanArgs(f) {
  if (f.action !== "clean") throw new Error(`unknown clones action ${JSON.stringify(f.action || "")}; want clean`);
  return ["clean"];
}

/**
 * Build a single-file fetch: download just this pin's image into the
 * cache with curl (resume partials, like the lab's own fetch). Only
 * http(s) pins that map into the cache qualify — hand-fetched files
 * are the user's to place, and cached files purge first. Runs as a
 * single-writer child so it 409s, stops, and logs like any start.
 */
function buildFetchFile(f) {
  const pin = findPin(f.edition, f.arch);
  if (!pin) throw new Error(`no pin for ${f.edition || "?"} ${f.arch || "?"}`);
  const { file, inCache } = pinFile(pin);
  if (!file || !inCache) {
    throw new Error("only http(s)-pinned cache files fetch here; hand-fetched files go in ~/Downloads yourself");
  }
  let size = -1;
  try {
    size = fs.statSync(file).size;
  } catch {
    /* missing: the fetchable case */
  }
  if (size >= 0) throw new Error(`${file.split("/").pop()} is already cached; purge it first to re-fetch`);
  const part = file + ".part";
  return {
    display: `fetch ${file.split("/").pop()}`,
    cmd: ["curl", "-fsSL", "--retry", "5", "-C", "-", "-o", part, pin.image],
    file,
    part,
  };
}

/** Find one pin by edition and arch, or null. */
function findPin(edition, arch) {
  const pins = sourcesPins();
  if (!pins) return null;
  return pins.find((p) => p.edition === edition && p.arch === arch) || null;
}

/** The cache file a pin maps to, with whether it's inside the cache
  (purge only touches the cache — never a hand-fetched file). */
function pinFile(pin) {
  const cacheBase = path.resolve(path.join(vmRoot(), "iso", "cloud"));
  let file = null;
  let inCache = false;
  if (/^https?:\/\//.test(pin.image || "")) {
    const base = (pin.image.split("/").pop() || "").split("?")[0];
    if (base && !base.includes("..")) {
      file = path.join(cacheBase, base);
      inCache = true;
    }
  } else if ((pin.image || "").startsWith("~/")) {
    file = path.join(process.env.HOME || "", pin.image.slice(2));
  }
  if (file && path.resolve(file) !== file) file = null;
  return { file, inCache, cacheBase };
}

/**
 * Find an image's checksum in a CHECKSUM file, mirroring the lab's
 * sum_of: "SHA256 (NAME) = hex" (Fedora, Rocky, CentOS), "hex  NAME"
 * or "hex *NAME" (Alma, Debian, Ubuntu, Amazon), or a file holding
 * the hash alone (Alpine's NAME.sha512). Length decides the algo.
 */
function matchSums(text, name) {
  const hexOf = (hex) => {
    const h = hex.toLowerCase();
    if (/^[0-9a-f]{64}$/.test(h)) return { algo: "sha256", hex: h };
    if (/^[0-9a-f]{128}$/.test(h)) return { algo: "sha512", hex: h };
    return null;
  };
  let only = null;
  for (const raw of String(text || "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let m = line.match(/^SHA(256|512)\s*\(\s*([^)]+?)\s*\)\s*=\s*([0-9a-fA-F]+)\s*$/);
    if (m && (m[2] === name || m[2].endsWith("/" + name))) {
      const w = hexOf(m[3]);
      if (w) return w;
      continue;
    }
    m = line.match(/^([0-9a-fA-F]+)\s+\*?(\S+)\s*$/);
    if (m && (m[2] === name || m[2].endsWith("/" + name))) {
      const w = hexOf(m[1]);
      if (w) return w;
      continue;
    }
    m = line.match(/^([0-9a-fA-F]+)$/);
    if (m) only = m[1];
  }
  return only ? hexOf(only) : null;
}

/** Fetch a sums file, capped: CHECKSUM files are kilobytes. */
async function fetchSums(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(url, { signal: ctl.signal, redirect: "follow" });
    if (!r.ok) return null;
    const len = Number(r.headers.get("content-length") || 0);
    if (len > 2 * 1024 * 1024) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) return null;
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Hash a cached image and compare it against its pin. sha256: pins
 * decide directly; URL CHECKSUM pins are downloaded and parsed the
 * way the lab does (Fedora's signature is not re-checked here — the
 * build does that). `none` pins have nothing to check against.
 */
async function verifyImage(f) {
  const pin = findPin(f.edition, f.arch);
  if (!pin) return json({ error: `no pin for ${f.edition || "?"} ${f.arch || "?"}` }, 404);
  const { file } = pinFile(pin);
  if (!file) return json({ error: `no file maps to the ${pin.edition} ${pin.arch} pin` }, 400);
  let size = -1;
  try {
    size = fs.statSync(file).size;
  } catch {
    return json({ error: `${file} is not on disk` }, 400);
  }
  const crypto = require("node:crypto");
  const sha = crypto.createHash("sha256");
  const sha512sum = crypto.createHash("sha512");
  await new Promise((resolve, reject) => {
    fs.createReadStream(file).on("data", (c) => { sha.update(c); sha512sum.update(c); }).on("end", resolve).on("error", reject);
  });
  const sha256 = sha.digest("hex");
  const m = /^sha256:([0-9a-fA-F]{64})$/.exec(pin.sums || "");
  if (m) {
    const match = sha256 === m[1].toLowerCase();
    return json({ file, size, sha256, pin: pin.sums, match });
  }
  if (/^https?:\/\//.test(pin.sums || "")) {
    const sumsText = await fetchSums(pin.sums);
    if (!sumsText) {
      return json({ file, size, sha256, pin: pin.sums, match: null, note: "reported, not decided: couldn't fetch the sums file" });
    }
    const want = matchSums(sumsText, file.split("/").pop());
    if (!want) {
      return json({ file, size, sha256, pin: pin.sums, match: null, note: "reported, not decided: sums give no checksum for this file" });
    }
    const got = want.algo === "sha256" ? sha256 : sha512sum.digest("hex");
    const match = got === want.hex;
    const sig = /^fedora-/i.test(pin.edition) ? " (signature not checked here — the build checks it)" : "";
    return json({ file, size, sha256, pin: pin.sums, match, note: match ? "checked against the distribution's CHECKSUM" + sig : undefined });
  }
  return json({ file, size, sha256, pin: pin.sums, match: null, note: "reported, not decided: nothing to check a none pin against" });
}

/**
 * Delete a cached image file. Only files inside the iso cache go:
 * hand-fetched ~/Downloads files are the user's, not the lab's.
 */
function purgeImage(f) {
  const pin = findPin(f.edition, f.arch);
  if (!pin) return json({ error: `no pin for ${f.edition || "?"} ${f.arch || "?"}` }, 404);
  const { file, inCache, cacheBase } = pinFile(pin);
  if (!file || !inCache || !path.resolve(file).startsWith(cacheBase + path.sep)) {
    return json({ error: "purge only removes files inside the iso cache" }, 400);
  }
  let size = -1;
  try {
    size = fs.statSync(file).size;
  } catch {
    return json({ error: `${file} is not on disk` }, 400);
  }
  try {
    fs.unlinkSync(file);
  } catch (e) {
    return json({ error: "can't purge: " + String((e && e.message) || e) }, 500);
  }
  return json({ purged: file, bytes: size });
}

/**
 * Build the child command for an Images form. Only `media -from`
 * runs a child (it copies a builder host's cache here and can take a
 * while, so it joins the single-writer queue); verify and purge are
 * answered in-process below.
 */
function buildImagesArgs(f) {
  if (f.action !== "fetch") throw new Error(`unknown images action ${JSON.stringify(f.action || "")}; want fetch`);
  if (!LANES[f.host]) throw new Error(`unknown host ${JSON.stringify(f.host || "")}; want one of ${Object.keys(LANES).join(", ")}`);
  return ["media", "-from", f.host];
}

/**
 * Build the child command for a Plan form: [wgh-lab-cmd, ...flags].
 * Shape is allowlisted like buildArgs; the lab validates semantics
 * (unknown base script, already a member, unpinned cloud image) and
 * its errors surface verbatim. Delete without -purge edits the plan
 * only and reports what's left on disk; -purge removes the built
 * base too.
 */
function buildPlanArgs(f) {
  if (f.action !== "add" && f.action !== "delete") {
    throw new Error(`unknown plan action ${JSON.stringify(f.action || "")}; want add or delete`);
  }
  if (!EDITION_RE.test(f.edition || "")) throw new Error(`bad edition ${JSON.stringify(f.edition || "")}`);
  if (!LANES[f.host]) throw new Error(`unknown host ${JSON.stringify(f.host || "")}; want one of ${Object.keys(LANES).join(", ")}`);
  if (!/^[a-z0-9_]+$/.test(f.arch || "")) throw new Error(`bad arch ${JSON.stringify(f.arch || "")}`);
  if (f.action === "add") {
    const args = ["add", f.edition, "-host", f.host, "-arch", f.arch];
    if (f.image || f.sums) {
      if (!/^(https?:\/\/\S+|~\/Downloads\/\S+)$/.test(f.image || "")) {
        throw new Error("add -image must be an https URL or ~/Downloads/<file>");
      }
      if (!/^(https?:\/\/\S+|sha256:[0-9a-fA-F]{64}|none)$/.test(f.sums || "")) {
        throw new Error("add -sums must be a sums URL, sha256:HEX, or none");
      }
      args.push("-image", f.image, "-sums", f.sums);
    }
    return args;
  }
  const args = ["delete", f.edition, "-host", f.host, "-arch", f.arch];
  if (f.purge) args.push("-purge");
  return args;
}

/** Read one base's `info` file into {field: value}. Missing file -> {}. */
function infoFields(dir) {
  const fields = {};
  let text;
  try {
    text = fs.readFileSync(path.join(dir, "info"), "utf8");
  } catch {
    return fields;
  }
  for (const line of text.split("\n")) {
    const i = line.indexOf(": ");
    if (i > 0) fields[line.slice(0, i)] = line.slice(i + 2);
  }
  return fields;
}

/** Bytes as list shows them ("6.1 GiB", "512 MiB", "5 KiB"). */
function humanSize(n) {
  if (n >= 1 << 30) return (n / (1 << 30)).toFixed(1) + " GiB";
  if (n >= 1 << 20) return (n >> 20) + " MiB";
  return (n >> 10) + " KiB";
}

/** True when pid names a live process (portable: `ps -p`). */
function pidAlive(pid) {
  try {
    execFileSync("ps", ["-p", String(pid)], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * A shell-style glob (`*` for any run, `?` for one char) as a RegExp.
 * Characters are translated one by one so escapes can never eat a
 * wildcard (a naive split-then-escape turns `?` into a literal).
 */
function globToRegExp(glob) {
  let out = "";
  for (const ch of glob) {
    if (ch === "*") out += ".*";
    else if (ch === "?") out += ".";
    else out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("^" + out + "$", "i");
}

/**
 * -only matching for the inventory: comma-separated groups (OR), each
 * group whitespace-separated keywords that must ALL match (AND) — so
 * `alma server` narrows `alma` down to the server builds, while
 * `debian-*,hv1/*-cloud` takes either side. Each keyword is a glob
 * tested against the edition and the lane/edition key; a bare word
 * with no wildcards matches anywhere inside (typing `debian` finds
 * every debian base); matching is case-insensitive, like a human
 * typing. The lab's own `list` has no -only flag, so this filter
 * lives here.
 */
function matchOnly(edition, key, only) {
  if (!only) return true;
  return only.split(",").map((g) => g.trim()).filter(Boolean).some((group) =>
    group.split(/\s+/).map((g) => g.trim()).filter(Boolean).every((glob) => {
      if (!/[*?]/.test(glob)) glob = `*${glob}*`;
      const re = globToRegExp(glob);
      return re.test(edition) || re.test(key);
    })
  );
}

/** Every base image on every lane, with the columns `wgh-lab list` shows. */
function inventory(only) {
  const root = vmRoot();
  const tested = q(`SELECT host, edition, MAX(time) AS t FROM results WHERE suite='connect' AND result='pass' GROUP BY host, edition`);
  const testedByBase = {};
  for (const r of tested) testedByBase[r.host + "/" + r.edition] = r.t;

  const rows = [];
  for (const lane of ["mac", "hv1", "pc"]) {
    const dir = lane === "mac" ? root : path.join(root, lane);
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // a lane with no folder here simply has no bases
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const info = infoFields(path.join(dir, e.name));
      if (!("edition" in info)) continue; // locks/, logs/, iso/ etc. are not bases
      const key = lane === "mac" ? e.name : lane + "/" + e.name;
      if (!matchOnly(e.name, key, only)) continue;

      let size = "";
      try {
        size = humanSize(fs.statSync(path.join(dir, e.name, "base.qcow2")).size);
      } catch {
        const recorded = parseInt(info["size bytes"] || "", 10);
        if (recorded > 0) size = humanSize(recorded); // remote base: size kept in its info
      }

      let buildPid = 0;
      try {
        const pid = parseInt(fs.readFileSync(path.join(root, "locks", key.replace(/\//g, "-")), "utf8").trim(), 10);
        if (pid > 0 && pidAlive(pid)) buildPid = pid;
      } catch {
        /* no live lock: nothing building this base */
      }

      const checked = info.checked || "";
      const state = buildPid > 0 ? "building" : checked.startsWith("PASS ") ? "ready" : checked.startsWith("FAIL") ? "failed" : size ? "unchecked" : "missing";
      const madeAt = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(info.made || "");
      rows.push({
        edition: e.name,
        lane,
        os: LANES[lane].os,
        arch: info.arch || LANES[lane].arch,
        state,
        made: madeAt ? `${madeAt[1]} ${madeAt[2]}` : "",
        tested: ((testedByBase[lane === "mac" ? "mac/" + e.name : key] || "").slice(0, 16).replace("T", " ") || "-"),
        install: info["install minutes"] ? info["install minutes"] + " min" : "-",
        size: size || "-",
        pid: buildPid,
      });
    }
  }
  // The plan names every base; the disk only has the made ones. Any
  // plan entry with no folder (or a folder with no info, like a build
  // that never wrote one) is missing — `wgh-lab list` shows it as a
  // missing row, so the inventory does too. Folders on disk that the
  // plan no longer names stay visible as orphans.
  const expected = planExpected();
  if (expected) {
    const have = new Set(rows.map((r) => (r.lane === "mac" ? r.edition : r.lane + "/" + r.edition)));
    for (const { lane, edition } of expected) {
      const key = lane === "mac" ? edition : lane + "/" + edition;
      if (have.has(key) || !matchOnly(edition, key, only)) continue;
      have.add(key);
      rows.push({
        edition,
        lane,
        os: LANES[lane].os,
        arch: LANES[lane].arch,
        state: "missing",
        made: "",
        tested: "-",
        install: "-",
        size: "-",
        pid: 0,
      });
    }
  }
  rows.sort((a, b) => (a.lane + a.edition < b.lane + b.edition ? -1 : 1));
  return rows;
}

// ---------------------------------------------------------------------------
// HTTP API: small JSON endpoints the Svelte frontend calls, plus the Svelte
// bundle itself (frontend/dist, same origin) and the /events live tail.
// ---------------------------------------------------------------------------

const json = (o, code = 200) => ({ code, type: "application/json", body: JSON.stringify(o) });

function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const params = Object.fromEntries(url.searchParams.entries());
    try {
      if (url.pathname === "/api/health") {
        const r = json({ ok: true });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/series") {
        const r = json({ series: series(params) });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/builds") {
        const r = json({ builds: builds() });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/inventory") {
        const r = json({ inventory: inventory(params.only) });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/runs") {
        const r = json({ runs: runs() });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/preview") {
        try {
          const args = previewArgs(params);
          const out = await run(labBin(), args);
          const r = json({ command: "wgh-lab " + args.slice(0, -1).join(" "), output: out.slice(0, 4000) });
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/clones") {
        const r = json(clonesFull());
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/clean-preview") {
        const body = await checkAction(req, res);
        if (!body) return;
        try {
          const args = buildCleanArgs(body);
          const r = json({ command: "wgh-lab " + args.join(" "), note: "clean has no dry run: this is the exact command" });
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/clean-start") {
        const body = await checkAction(req, res);
        if (!body) return;
        try {
          startFromArgs(res, buildCleanArgs(body));
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/templates") {
        const t = await templatesFull();
        const r = t ? json(t) : json({ error: "can't read plan.yaml in " + labConfigDir() });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/plan") {
        const plan = planFull();
        const r = plan ? json({ plan }) : json({ error: "can't read plan.yaml in " + labConfigDir() });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/plan-preview") {
        const body = await checkAction(req, res);
        if (!body) return;
        try {
          const args = buildPlanArgs(body);
          const r = json({ command: "wgh-lab " + args.join(" ") });
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/plan-start") {
        const body = await checkAction(req, res);
        if (!body) return;
        let args;
        try {
          args = buildPlanArgs(body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
          return;
        }
        startFromArgs(res, args);
      } else if (url.pathname === "/api/images") {
        const images = imagesFull();
        const r = images ? json({ images }) : json({ error: "can't read sources.yaml in " + labConfigDir() });
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/images/verify") {
        const body = await checkAction(req, res);
        if (!body) return;
        const r = await verifyImage(body);
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/images/purge") {
        const body = await checkAction(req, res);
        if (!body) return;
        const r = purgeImage(body);
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
      } else if (url.pathname === "/api/images/fetch-preview") {
        const body = await checkAction(req, res);
        if (!body) return;
        try {
          const args = buildImagesArgs(body);
          const r = json({ command: "wgh-lab " + args.join(" ") });
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/images/fetch-file-preview") {
        const body = await checkAction(req, res);
        if (!body) return;
        try {
          const job = buildFetchFile(body);
          const r = json({ command: job.cmd.join(" ") });
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        }
      } else if (url.pathname === "/api/images/fetch-file-start") {
        const body = await checkAction(req, res);
        if (!body) return;
        let job;
        try {
          job = buildFetchFile(body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
          return;
        }
        startChild(
          res,
          job.display,
          () => spawnLogged(job.cmd[0], job.cmd.slice(1)),
          (code) => {
            if (code === 0) {
              try {
                fs.renameSync(job.part, job.file);
              } catch {
                /* curl said ok but the file isn't there; next loadStage shows it missing */
              }
            }
          },
          "plain"
        );
      } else if (url.pathname === "/api/images/fetch-start") {
        const body = await checkAction(req, res);
        if (!body) return;
        let args;
        try {
          args = buildImagesArgs(body);
        } catch (e) {
          const r = json({ error: String((e && e.message) || e) }, 400);
          res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
          return;
        }
        startFromArgs(res, args);
      } else if (url.pathname === "/api/token") {
      // Same-origin pages fetch this once and POST it back with every
      // action. Another site can't read it (no CORS), so it can't act.
      const r = json({ token });
      res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
    } else if (url.pathname === "/api/state") {
      const cur = runningState();
      const r = json({ running: cur ? { display: cur.display, started: cur.started.toISOString() } : null, last: lastRun });
      res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
    } else if (url.pathname === "/api/start") {
      const body = await checkAction(req, res);
      if (!body) return;
      let args;
      try {
        args = buildArgs(body);
      } catch (e) {
        const r = json({ error: String((e && e.message) || e) }, 400);
        res.writeHead(r.code, { "Content-Type": r.type }).end(r.body);
        return;
      }
      startFromArgs(res, args);
    } else if (url.pathname === "/api/stop") {
      const body = await checkAction(req, res);
      if (!body) return;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ msg: await stopRun(!!body.force) }));
    } else if (url.pathname === "/events") {
        // Live tail: row count (and the running command, if any) every 2
        // seconds over server-sent events. The page updates its pill from
        // this; it never re-fetches tables for liveness.
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        const tick = () => {
          try {
            const row = q("SELECT COUNT(*) AS c, MAX(id) AS m FROM results")[0];
            const cur = runningState();
            const run = cur ? { display: cur.display, started: cur.started.toISOString() } : null;
            res.write(`data: ${JSON.stringify({ t: new Date().toISOString(), ...row, run, last: lastRun })}\n\n`);
          } catch {
            /* next tick */
          }
        };
        const iv = setInterval(tick, 2000);
        tick();
        req.on("close", () => clearInterval(iv));
      } else {
        serveFrontend(req, res, url.pathname);
      }
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String((e && e.message) || e) }));
    }
  });
}

/**
 * Serve the built Svelte app (frontend/dist) same-origin as the API, so
 * the page needs no CORS. Before `npm run build-frontend` has run, show
 * a pointer instead of a blank page.
 */
function serveFrontend(req, res, pathname) {
  const dist = path.join(__dirname, "..", "frontend", "dist");
  let file = path.join(dist, pathname === "/" ? "index.html" : pathname.slice(1));
  if (!path.resolve(file).startsWith(dist)) {
    res.writeHead(403).end("no"); // no path escapes the bundle
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      if (pathname.startsWith("/api/")) {
        res.writeHead(404, { "Content-Type": "application/json" }).end('{"error":"not found"}');
      } else {
        res.writeHead(200, { "Content-Type": "text/html" }).end("<h1>wgh-admin</h1><p>Build the frontend: <code>npm run build-frontend</code></p>");
      }
      return;
    }
    const type = file.endsWith(".html")
      ? "text/html"
      : file.endsWith(".js")
        ? "text/javascript"
        : file.endsWith(".css")
          ? "text/css"
          : file.endsWith(".jpg")
            ? "image/jpeg"
            : "application/octet-stream";
    const headers = { "Content-Type": type };
    if (/\.(js|css|jpg|png|svg|woff2?)$/.test(file)) headers["Cache-Control"] = "public, max-age=86400";
    res.writeHead(200, headers).end(data);
  });
}

/**
 * Ask the running change to finish (graceful), or interrupt it (force).
 * Graceful goes through `wgh-lab stop` so the lab's own coordination
 * applies; force does the same with `stop -force` plus SIGINT to our
 * own child as backup, then waits for it to die (10 s).
 */
async function stopRun(force) {
  const cur = runningState();
  if (!cur) return "no run is under way";
  // Marked before asking: the run can end while we wait for the answer.
  cur.stopped = true;
  if (force) {
    try {
      await run(labBin(), ["stop", "-force"]);
    } catch (e) {
      /* the lab stop failing must not wedge us: SIGINT below still lands */
    }
    try {
      if (cur.child.exitCode === null) cur.child.kill("SIGINT");
    } catch {
      /* already gone */
    }
    const deadline = Date.now() + 10_000;
    while (runningState() === cur && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    runningState();
    return running ? "still stopping " + cur.display : "interrupted " + cur.display;
  }
  if (cur.kind !== "lab") {
    // Not a lab child (a curl fetch): there is nothing to ask, so
    // interrupt it direct. The .part resume file stays for next time.
    try {
      if (cur.child.exitCode === null) cur.child.kill("SIGINT");
    } catch {
      /* already gone */
    }
    const deadline = Date.now() + 10_000;
    while (runningState() === cur && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    runningState();
    return running ? "still stopping " + cur.display : "interrupted " + cur.display;
  }
  try {
    const out = await run(labBin(), ["stop"]);
    const line = String(out).trim().split("\n").pop() || "";
    return line ? "asked to finish: " + line : "asked " + cur.display + " to finish what it is running and start no more";
  } catch (e) {
    cur.stopped = false;
    return "stop said: " + String((e && e.message) || e);
  }
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8470);
  // Fail fast on a broken install: if the native driver can't load
  // (e.g. server started under the wrong Node — needs v22+, see
  // .nvmrc), say so once at boot instead of 500ing every DB endpoint.
  try {
    new Database(":memory:").exec("SELECT 1");
  } catch (e) {
    console.error("wgh-admin cannot start: better-sqlite3 failed to load. Run under Node 22 (`nvm use`) and reinstall deps (`npm rebuild better-sqlite3` or `npm ci`).\n" + String((e && e.message) || e).split("\n")[0]);
    process.exit(1);
  }
  const srv = createServer();
  srv.listen(port, "127.0.0.1", () => {
    const addr = srv.address();
    const real = typeof addr === "object" && addr ? addr.port : port;
    console.log(`wgh-admin on http://127.0.0.1:${real}/`);
  });
}

module.exports = {
  createServer, closeDbs, humanSize, buildArgs, previewArgs, inventory,
  series, builds, runs, CMD_MAP, stopRun, startRun, runningState, matchOnly, planFull, buildPlanArgs,
  sourcesPins, imagesFull, buildImagesArgs, verifyImage, purgeImage, parseBasesDryRun, templatesFull,
  clonesFull, buildCleanArgs, buildFetchFile, matchSums,
  getToken: () => token,
  setSpawnChild: (fn) => { spawnChild = fn; },
};
