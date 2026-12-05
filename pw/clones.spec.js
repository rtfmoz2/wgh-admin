// Clones stage spec: live machines, the full test-run launcher,
// destroy-kept-machines, and recent runs. The stub lab stands in
// for wgh-lab; nothing here touches the real lab.
const { chromium } = require("playwright");
const { startServer } = require("./fixture");

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  const { srv, dead, base } = await startServer(0, {}, { planYaml: "bases:\n  - ed-a\n" });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e.slice(0, 150))));
    await page.goto(base + "/#/clones/machines", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForFunction(() => /No lab command is running|Running:/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });

    // Idle lab: nothing running, nothing building, clean preview works.
    const idle = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/No lab command is running/.test(idle) && /No bases are building/.test(idle), "idle lab shows no clones", "nothing running");
    await page.click(".content form button.action");
    await page.waitForSelector(".content pre.command", { timeout: 15000 });
    const cleanPreview = await page.evaluate(() => document.querySelector(".content pre.command").textContent);
    note(/wgh-lab clean/.test(cleanPreview), "clean preview shows the command", cleanPreview.trim());

    // Launch tab: preview shows the exact run command.
    await page.click(".tabbar button:nth-child(2)");
    await page.selectOption(".content select", "connect");
    await page.fill(".content form input", "ed-a");
    await page.click(".content form button.action");
    await page.waitForSelector(".content pre.command", { timeout: 15000 });
    const preview = await page.evaluate(() => document.querySelector(".content pre.command").textContent);
    note(/wgh-lab connect -only ed-a/.test(preview), "launch preview shows the command", preview.trim());

    // Launch start spawns through the stub lab; machines shows it live.
    const token = await page.evaluate(() => fetch("/api/token").then((r) => r.json()).then((d) => d.token));
    const started = await page.evaluate((t) => fetch("/api/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, command: "connect", only: "ed-a" }),
    }).then((r) => r.json()), token);
    note(/wgh-lab connect -only ed-a/.test(started.started || ""), "launch start spawns", (started.started || started.error || "").slice(0, 60));
    await page.click(".tabbar button:nth-child(1)");
    await page.waitForFunction(() => /Running: wgh-lab connect/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const live = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/Running: wgh-lab connect/.test(live), "running command shows live", "connect live");
    await page.evaluate((t) => fetch("/api/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, force: true }),
    }), token);

    // A run that fails says why, on whatever stage the page is showing.
    const start = (only) => page.evaluate(([t, only]) => fetch("/api/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, command: "connect", only }),
    }).then((r) => r.json()), [token, only]);
    await start("fail-me");
    await page.waitForSelector(".content p.run-failed", { timeout: 15000 });
    await page.click("ul.stages li:nth-child(1) a");
    const failure = await page.textContent(".content p.run-failed");
    note(/wgh-lab connect -only fail-me failed/.test(failure) && /hv1 is held by pid 4123/.test(failure), "failed run shows the reason", failure.replace(/\n/g, " / ").slice(0, 100));
    // The next run clears it.
    await start("ed-a");
    await page.waitForSelector(".content p.run-failed", { state: "detached", timeout: 15000 });
    note(true, "a new run clears the failure", "gone");
    await page.evaluate((t) => fetch("/api/stop", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, force: true }),
    }), token);
    await page.click("ul.stages li:nth-child(5) a");

    // Runs tab lists recent runs.
    await page.click(".tabbar button:nth-child(3)");
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });
    const runs = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/wgh-lab connect/.test(runs), "recent runs listed", "run history present");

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
