// Bases stage spec: inventory with missing rows, per-base results
// and builds, and the build launcher (preview + stub-lab start).
// Nothing here touches the real lab.
const { chromium } = require("playwright");
const { startServer } = require("./fixture");

const PLAN = [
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
    await page.goto(base + "/#/bases/inventory", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });

    const rows = await page.$$eval(".content table tbody tr td:first-child", (els) => els.map((e) => e.textContent.trim()));
    note(rows.includes("ed-a") && rows.includes("ed-b") && rows.includes("ed-gone"), "inventory lists built and missing", rows.join(","));

    // Selecting a base filters results to it.
    await page.evaluate(() => {
      const tr = [...document.querySelectorAll(".content table tbody tr")]
        .find((r) => r.cells[0].textContent.trim() === "ed-a");
      tr.querySelector("button").click();
    });
    await page.waitForFunction(() => {
      const c = document.querySelector(".content");
      return /Results: mac\/ed-a/.test(c.textContent) && c.querySelectorAll("table tbody tr").length > 0;
    }, null, { timeout: 15000 });
    const seriesEditions = await page.$$eval(".content table tbody tr td:nth-child(4)", (els) => els.map((e) => e.textContent.trim()));
    note(seriesEditions.length > 0 && seriesEditions.every((e) => e === "ed-a"), "results filtered to the selected base", seriesEditions.join(","));

    // Builds tab shows the base's builds.
    await page.click(".tabbar button:nth-child(3)");
    await page.waitForFunction(() => {
      const c = document.querySelector(".content");
      return /Builds: mac\/ed-a/.test(c.textContent) && /Secs/.test(c.textContent) && c.querySelectorAll("table tbody tr").length > 0;
    }, null, { timeout: 15000 });
    const buildEditions = await page.$$eval(".content table tbody tr td:nth-child(2)", (els) => els.map((e) => e.textContent.trim()));
    note(buildEditions.includes("ed-a"), "builds show the selected base", buildEditions.join(","));

    // Build tab: preview shows the exact command, start spawns the stub.
    await page.click(".tabbar button:nth-child(4)");
    await page.fill(".content form input", "ed-*");
    await page.click(".content form button.action");
    await page.waitForSelector(".content pre.command", { timeout: 15000 });
    const preview = await page.evaluate(() => document.querySelector(".content pre.command").textContent);
    note(/wgh-lab bases -only ed-\*/.test(preview), "build preview shows the command", preview.trim());
    const token = await page.evaluate(() => fetch("/api/token").then((r) => r.json()).then((d) => d.token));
    const started = await page.evaluate((t) => fetch("/api/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, command: "build", only: "ed-*" }),
    }).then((r) => r.json()), token);
    note(/wgh-lab bases -only ed-\*/.test(started.started || ""), "build start spawns", (started.started || started.error || "").slice(0, 60));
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
