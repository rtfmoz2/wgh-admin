// Plan stage spec: the five-stage nav, lane membership with build
// flags, read-only settings, and the add/delete change forms
// (preview + validation; starts run the stub lab, never the real one).
const { chromium } = require("playwright");
const { startServer } = require("./fixture");

const PLAN = [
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
  "",
].join("\n");

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  const { srv, dead, base } = await startServer(0, {}, { planYaml: PLAN });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e).slice(0, 150)));
    await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".stages a", { timeout: 15000 });

    // Five stages in the nav, Plan first and active.
    const stages = await page.$$eval(".stages a span:first-child", (els) => els.map((e) => e.textContent.trim()));
    note(JSON.stringify(stages) === JSON.stringify(["Plan", "Images", "Bases", "Templates", "Clones"]), "five stages in the nav", stages.join(","));

    // Members: both lanes, missing flagged, counts add up.
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });
    const rows = await page.$$eval(".content table tbody tr td:first-child", (els) => els.map((e) => e.textContent.trim()));
    note(rows.includes("ed-a") && rows.includes("ed-b") && rows.includes("ed-gone"), "lanes list their editions", rows.join(","));
    const gone = await page.evaluate(() => {
      const tr = [...document.querySelectorAll(".content table tbody tr")]
        .find((r) => r.cells[0].textContent.trim() === "ed-gone");
      return tr ? tr.cells[2].textContent.trim() : "?";
    });
    note(gone === "missing", "plan entry with no base is missing", gone);

    // Refresh keeps stage and tab.
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });
    const kept = await page.evaluate(() => location.hash);
    note(/#\/plan\/members/.test(kept), "refresh stays on the plan members", kept);

    // Settings tab shows gateway and packages, read-only.
    await page.click(".tabbar button:nth-child(2)");
    await page.waitForFunction(() => /Gateway/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const settingsText = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/gw-1\.example\.com/.test(settingsText) && /example\.com\/client/.test(settingsText), "settings are visible", "gateway + packages");

    // Change tab: preview shows the exact command.
    await page.click(".tabbar button:nth-child(3)");
    await page.fill("form:first-of-type input", "debian-14-server");
    await page.click("form:first-of-type button.action");
    await page.waitForSelector(".content pre.command, .content .refused", { timeout: 15000 });
    const preview = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/wgh-lab add debian-14-server -host mac -arch arm64/.test(preview), "preview shows the add command", "add debian-14-server");

    // Change tab: validation refuses a bad edition before spawning.
    await page.fill("form:first-of-type input", "../x");
    await page.click("form:first-of-type button.action");
    await page.waitForSelector(".content .refused", { timeout: 15000 });
    const refused = await page.evaluate(() => document.querySelector(".content .refused").textContent);
    note(/bad edition/.test(refused), "bad edition refused", refused.slice(0, 60));

    // Change tab: start runs through the stub lab, then stop it.
    await page.fill("form:first-of-type input", "debian-14-server");
    await page.click("form:first-of-type button.action");
    await page.waitForSelector(".content pre.command", { timeout: 15000 });
    const token = await page.evaluate(() => fetch("/api/token").then((r) => r.json()).then((d) => d.token));
    const started = await page.evaluate((t) => fetch("/api/plan-start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, action: "add", edition: "debian-14-server", host: "mac", arch: "arm64" }),
    }).then((r) => r.json()), token);
    note(/wgh-lab add debian-14-server/.test(started.started || ""), "plan start spawns", (started.started || started.error || "").slice(0, 60));
    await page.evaluate((t) => fetch("/api/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, force: true }),
    }), token);

    const unexpected = errs.filter((e) => true);
    note(unexpected.length === 0, "no page errors", unexpected.slice(0, 3).join(" | ") || "clean");
    await page.close();
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  } finally {
    await browser.close().catch(() => {});
    srv.kill("SIGKILL");
    await Promise.race([dead, new Promise((r) => setTimeout(r, 5000))]);
  }
})().catch((e) => { console.error("FATAL", e.message); process.exit(2); });
