// Theme spec: dark by default (the old look), a top-right toggle,
// persistence across reloads.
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
    await page.goto(base + "/#/plan/members", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".theme-switch", { timeout: 15000 });

    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    note(darkBg === "rgb(20, 22, 26)", "dark by default", darkBg);
    const on = await page.evaluate(() => document.querySelector(".theme-switch").getAttribute("aria-checked"));
    note(on === "true", "switch starts on in dark", "aria-checked=" + on);

    await page.click(".theme-switch");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "light", null, { timeout: 15000 });
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    note(lightBg === "rgb(242, 243, 245)", "switch slides to light", lightBg);

    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForSelector(".theme-switch", { timeout: 15000 });
    const kept = await page.evaluate(() => document.documentElement.dataset.theme);
    note(kept === "light", "choice persists across reload", kept);

    await page.click(".theme-switch");
    await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 15000 });
    const back = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    note(back === "rgb(20, 22, 26)", "toggle switches back to dark", back);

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
