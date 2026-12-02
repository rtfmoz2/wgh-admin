// Runner shakedown: drives the real server + real Svelte UI in Chromium
// against a STUB lab binary (sleep for commands, instant ok for stop and
// -dry-run) plus a scratch DB. No real lab is touched. Asserts the full
// loop: preview -> start -> running pill -> second-start refusal ->
// stop now -> idle, plus token enforcement at the API.
const fs = require("node:fs");
const { chromium } = require("playwright");
const { startServer } = require("./fixture");

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  // Ephemeral port: parallel or leftover servers can never collide.
  const { fx, srv, dead, base: B } = await startServer(0);
  const browser = await chromium.launch();
  const videoDir = require("os").tmpdir() + "/wgh-admin-video";
  require("fs").mkdirSync(videoDir, { recursive: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, recordVideo: { dir: videoDir } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e).slice(0, 150)));
    page.on("console", (m) => { if (m.type() === "error") errs.push("console: " + m.text().slice(0, 150)); });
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
    await page.close();
    const vids = require("fs").readdirSync(videoDir).filter((f) => f.endsWith(".webm"));
    if (vids.length) console.log("watch the recording: " + videoDir + "/" + vids[0]);
  } finally {
    await browser.close().catch(() => {});
    srv.kill("SIGKILL");
    await Promise.race([dead, new Promise((r) => setTimeout(r, 5000))]);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("FATAL", e.message); process.exit(2); });
