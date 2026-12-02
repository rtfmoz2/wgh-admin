// Runner shakedown: drives the real server + real Svelte UI in Chromium
// against a STUB lab binary (sleep for commands, instant ok for stop and
// -dry-run) plus a scratch DB. No real lab is touched. Asserts the full
// loop: preview -> start -> running pill -> second-start refusal ->
// stop now -> idle, plus token enforcement at the API.
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

const ROOT = path.join(__dirname, "..");
const Better = require(ROOT + "/node_modules/better-sqlite3");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-shake-"));
  const vms = path.join(root, "vms");
  fs.mkdirSync(path.join(vms, "ed-a"), { recursive: true });
  fs.mkdirSync(path.join(vms, "locks"), { recursive: true });
  fs.writeFileSync(path.join(vms, "ed-a", "info"), "edition: ed-a\narch: arm64\nmade: 2026-11-24T20:53Z\nchecked: PASS ed-a on a clone\ninstall minutes: 6\n");
  fs.writeFileSync(path.join(vms, "ed-a", "base.qcow2"), Buffer.alloc(3 * 1024 * 1024));
  const dbFile = path.join(root, "results.db");
  const db = new Better(dbFile);
  db.exec("CREATE TABLE runs(id INTEGER PRIMARY KEY, kind TEXT NOT NULL, started TEXT NOT NULL, ended TEXT, command TEXT, dir TEXT, \"commit\" TEXT)");
  db.exec("CREATE TABLE results(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, kind TEXT NOT NULL, test TEXT NOT NULL, name TEXT, suite TEXT, host TEXT, edition TEXT, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, base_made TEXT, package TEXT, package_sha256 TEXT, older TEXT, older_sha256 TEXT, log TEXT)");
  db.exec("CREATE TABLE builds(id INTEGER PRIMARY KEY, run INTEGER NOT NULL, time TEXT NOT NULL, host TEXT NOT NULL, edition TEXT NOT NULL, arch TEXT, result TEXT NOT NULL, seconds REAL, detail TEXT, made TEXT, log TEXT)");
  const r1 = db.prepare("INSERT INTO runs(kind, started, command, dir) VALUES (?,?,?,?)").run("lab", "2026-12-01T09:00", "wgh-lab connect", "2026-12-01T090000").lastInsertRowid;
  const res = db.prepare("INSERT INTO results(run, time, kind, test, suite, host, edition, result) VALUES (?,?,?,?,?,?,?,?)");
  res.run(r1, "2026-12-01T09:00:00+11:00", "lab", "3.2.3", "connect", "mac", "ed-a", "pass");
  db.close();
  const bin = path.join(root, "wgh-lab");
  fs.writeFileSync(bin, "#!/bin/sh\nlog=\"$WGH_ADMIN_STUB_LOG\"\ncase \" $* \" in\n*\" stop \"*) echo \"stub stop: $*\" >>\"$log\"; exit 0;;\n*\" -dry-run \"*) echo \"stub preview: $*\"; exit 0;;\n*) echo \"stub run: $*\" >>\"$log\"; exec sleep 60;;\nesac\n");
  fs.chmodSync(bin, 0o755);
  return { root, vms, dbFile, bin, log: path.join(root, "stub.log") };
}

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  const fx = fixture();
  const env = {
    ...process.env,
    RESULTS_DB: fx.dbFile,
    WGH_VMS: fx.vms,
    WGH_LAB_BIN: fx.bin,
    WGH_ADMIN_STUB_LOG: fx.log,
    PORT: "8479",
  };
  const srv = spawn(process.execPath, [ROOT + "/server/server.js"], { env, stdio: "ignore" });
  const dead = new Promise((r) => srv.on("exit", r));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e).slice(0, 150)));
    page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 150)); });
    const B = "http://127.0.0.1:8479";
    await page.goto(B + "/", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector("header.top", { timeout: 15000 });

    // run tab + preview (dry-run through the stub)
    await page.click(".tabbar button:nth-child(4)");
    await page.waitForTimeout(800);
    await page.selectOption(".content form select", "run");
    await page.fill(".content form input[name=only], .content form input", "ed-a").catch(() => {});
    await page.click(".content form button[type=submit]");
    await page.waitForFunction(() => document.querySelector(".content pre")?.textContent?.includes("stub preview"), null, { timeout: 15000 }).catch(() => {});
    const prevText = await page.locator(".content pre").first().textContent().catch(() => "?");
    note(/stub preview/.test(prevText || ""), "preview runs -dry-run through stub", (prevText || "").slice(0, 80));

    // start -> running pill + stop controls
    await page.click(".content form button.action[type=button], .content button.action[type=button]");
    await page.waitForFunction(() => document.body.textContent.includes("started wgh-lab"), null, { timeout: 15000 }).catch(() => {});
    const started = await page.locator(".content").textContent();
    note(/started wgh-lab run/.test(started), "start launches command", started.match(/started [^\n]*/)?.[0]);
    await page.waitForTimeout(2500);
    const pill = await page.locator("header.top .pill").textContent();
    note(/wgh-lab run/.test(pill), "pill names running command", pill.trim());
    await page.screenshot({ path: process.env.PW_SHOTS ? process.env.PW_SHOTS + "/shake-running.png" : require("os").tmpdir() + "/shake-running.png" });

    // second start refused naming what's running
    await page.click(".content form button.action[type=button], .content button.action[type=button]");
    await page.waitForTimeout(1200);
    const refused = await page.locator(".content").textContent();
    note(/is running/.test(refused), "second start refused single-writer", (refused.match(/wgh-lab run[^\n]*is running[^\n]*/) || ["?"])[0].slice(0, 100));

    // stop now -> idle
    const stopBtns = page.locator(".content button", { hasText: "Stop now" });
    await stopBtns.first().click();
    await page.waitForFunction(() => !document.body.textContent.includes("Running:"), null, { timeout: 15000 }).catch(() => {});
    const idlePill = await page.locator("header.top .pill").textContent();
    note(/live/.test(idlePill), "stop now returns to idle", idlePill.trim());

    // token enforced at the API (no token / wrong token / GET)
    const noTok = await page.evaluate(() => fetch("/api/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).then((r) => r.status));
    const badTok = await page.evaluate(() => fetch("/api/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command: "run", token: "wrong" }) }).then((r) => r.status));
    const getTok = await page.evaluate(() => fetch("/api/start").then((r) => r.status));
    note(noTok === 403 && badTok === 403 && getTok === 405, "token enforced (403/403/405)", `${noTok}/${badTok}/${getTok}`);

    // stub saw the whole conversation
    const log = fs.existsSync(fx.log) ? fs.readFileSync(fx.log, "utf8") : "";
    note(/stub run: run -only ed-a/.test(log) && /stub stop: stop/.test(log), "stub lab saw start + stop", JSON.stringify(log.trim().split("\n")));
    const unexpected = errs.filter((e) => !/ 40[359] \(/.test(e) && !/status of 40[359]/.test(e));
    // Deliberate negative tests (bad token, second start, GET instead of
    // POST) produce 403/409/405 responses; the browser logs those as
    // console errors, so they don't count here. Anything else does.
    note(unexpected.length === 0, "no unexpected page errors", unexpected.slice(0, 3).join(" | ") || "clean");
    await page.screenshot({ path: process.env.PW_SHOTS ? process.env.PW_SHOTS + "/shake-idle.png" : require("os").tmpdir() + "/shake-idle.png" });
  } finally {
    await browser.close().catch(() => {});
    srv.kill("SIGKILL");
    await Promise.race([dead, new Promise((r) => setTimeout(r, 5000))]);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("FATAL", e.message); process.exit(2); });
