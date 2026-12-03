// Images stage spec: pins with cache state, sha256 verify, purge,
// and the media fetch preview. The cache is a seeded scratch dir
// (WGH_VMS override), the pins are scratch sources.yaml; the stub
// lab stands in for wgh-lab. Nothing touches the real lab.
const { chromium } = require("playwright");
const { startServer } = require("./fixture");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const BYTES = "fake-image-bytes-for-verify";
const DIGEST = crypto.createHash("sha256").update(BYTES).digest("hex");

const SOURCES = [
  "cloud:",
  "  ed-cloud:",
  "    arm64:",
  "      image: 'https://example.com/ed-cloud-arm64.qcow2'",
  "      sums: 'sha256:" + DIGEST + "'",
  "  ed-missing:",
  "    arm64:",
  "      image: 'https://example.com/ed-missing-arm64.qcow2'",
  "      sums: 'https://example.com/CHECKSUM'",
  "  ed-fetch:",
  "    arm64:",
  "      image: 'https://example.com/ed-fetch-arm64.qcow2'",
  "      sums: 'https://example.com/CHECKSUM'",
  "",
].join("\n");

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  // Seed the hermetic cache: the server reads iso/cloud/ under WGH_VMS.
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), "wgh-admin-imgcache-"));
  const seedIso = path.join(cache, "iso", "cloud");
  fs.mkdirSync(seedIso, { recursive: true });
  fs.writeFileSync(path.join(seedIso, "ed-cloud-arm64.qcow2"), BYTES);
  fs.writeFileSync(path.join(seedIso, "ed-missing-arm64.qcow2"), BYTES);

  const { srv, dead, base } = await startServer(
    0,
    { WGH_VMS: cache },
    {
      planYaml: ["hosts:", "  pc:", "    arch: x86_64", "    driver: hyperv", "    bases:", "      - ed-fetch", "bases:", "  - ed-hand", ""].join("\n"),
      sourcesYaml: SOURCES,
    }
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e).slice(0, 150)));
    await page.goto(base + "/#/images/pins", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });

    const rows = await page.$$eval(".content table tbody tr td:first-child", (els) => els.map((e) => e.textContent.trim()));
    note(rows.includes("ed-cloud") && rows.includes("ed-missing"), "pins list their editions", rows.join(","));

    // Uncached pins offer a fetch shortcut to the fetch tab.
    await page.evaluate(() => {
      const tr = [...document.querySelectorAll(".content table tbody tr")]
        .find((r) => r.cells[0].textContent.trim() === "ed-fetch");
      [...tr.querySelectorAll("button")].find((b) => /fetch/.test(b.textContent)).click();
    });
    await page.waitForFunction(() => /\/images\/fetch/.test(location.hash), null, { timeout: 15000 });
    note(/\/images\/fetch/.test(await page.evaluate(() => location.hash)), "fetch shortcut opens the fetch tab", "#/images/fetch");
    await page.waitForFunction(() => /For ed-fetch arm64/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const ctx = await page.evaluate(() => document.querySelector(".content").textContent);
    const hostSel = await page.evaluate(() => document.querySelector(".content select").value);
    note(/For ed-fetch arm64/.test(ctx) && hostSel === "pc", "fetch tab carries the pin and preselects its builder", "ed-fetch + host pc");
    await page.waitForFunction(() => /Download ed-fetch-arm64\.qcow2/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const filePreview = await page.evaluate(() => document.querySelector(".content").textContent);
    const hasDetails = await page.evaluate(() => [...document.querySelectorAll(".content details summary")].some((e) => /Exact command/.test(e.textContent)));
    note(/Download ed-fetch-arm64\.qcow2/.test(filePreview) && hasDetails, "single-file fetch is composed, command tucked away", "download summary + details");
    await page.goto(base + "/#/images/fetch/ed-cloud/arm64", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForFunction(() => /already in the cache/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const cachedMsg = await page.evaluate(() => ({
      text: document.querySelector(".content").textContent,
      refused: [...document.querySelectorAll(".content .refused")].map((e) => e.textContent),
      verify: [...document.querySelectorAll(".content button")].some((b) => /Verify it/.test(b.textContent)),
    }));
    note(/already in the cache/.test(cachedMsg.text) && cachedMsg.refused.length === 0 && cachedMsg.verify, "cached pin shows a friendly note, not red", "already in the cache + verify");
    await page.goto(base + "/#/images/pins", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });

    // sha256 pin on a cached file verifies as MATCH.
    await page.click(".content table tbody tr:first-child button:nth-child(2)");
    await page.waitForFunction(() => /MATCH|MISMATCH|reported/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const verdict = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/MATCH/.test(verdict) && !/MISMATCH/.test(verdict), "sha256 pin verifies MATCH", DIGEST.slice(0, 16));

    // URL-sums pin is reported, not decided.
    await page.click(".content table tbody tr:nth-child(2) button:nth-child(2)");
    await page.waitForFunction(() => /reported, not decided/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const reported = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/reported, not decided/.test(reported), "URL sums pin is reported", "reported, not decided");

    // Purge removes the cached file, then reports it missing.
    await page.click(".content table tbody tr:first-child button:nth-child(3)");
    await page.waitForFunction(() => /purged/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const purged = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/purged/.test(purged), "purge removes the cached file", purged.slice(0, 80));

    // Fetch tab: preview shows the exact command.
    await page.click(".tabbar button:nth-child(2)");
    await page.selectOption(".content select", "hv1");
    await page.click(".content form button.action");
    await page.waitForFunction(() => /Ready: copy everything missing/.test(document.querySelector(".content").textContent), null, { timeout: 15000 });
    const preview = await page.evaluate(() => document.querySelector(".content").textContent);
    note(/Ready: copy everything missing from the hv1 builder cache/.test(preview), "bulk fetch preview is composed", "copy summary");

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
