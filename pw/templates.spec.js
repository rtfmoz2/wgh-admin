// Templates stage spec: what each lane clones from — the base
// itself on mac, the platform template elsewhere — with build
// state, needs-build flags, and the rebuild launcher. The stub lab
// answers the dry run with nothing to build; the parser itself is
// unit-tested on the server.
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
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e.slice(0, 150))));
    await page.goto(base + "/#/templates/templates", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });

    // One row per plan member, mac rows as bases, hv1 as templates.
    const kinds = await page.$$eval(
      ".content table tbody tr",
      (els) => els.map((r) => r.cells[0].textContent.trim() + "/" + r.cells[1].textContent.trim() + "=" + r.cells[2].textContent.trim())
    );
    note(
      kinds.includes("mac/ed-a=base itself") && kinds.includes("mac/ed-gone=base itself") && kinds.includes("hv1/ed-b=platform template"),
      "lanes list their clone sources",
      kinds.join(",")
    );

    // Missing base shows as missing clone source.
    const gone = await page.evaluate(() => {
      const tr = [...document.querySelectorAll(".content table tbody tr")]
        .find((r) => r.cells[1].textContent.trim() === "ed-gone");
      return tr ? tr.cells[3].textContent.trim() : "?";
    });
    note(gone === "missing", "plan entry with no base is missing", gone);

    // Rebuild previews the exact build command for the picked row.
    await page.evaluate(() => {
      const tr = [...document.querySelectorAll(".content table tbody tr")]
        .find((r) => r.cells[1].textContent.trim() === "ed-b");
      [...tr.querySelectorAll("button")].find((b) => /rebuild/.test(b.textContent)).click();
    });
    await page.waitForSelector(".content pre.command", { timeout: 15000 });
    const preview = await page.evaluate(() => document.querySelector(".content pre.command").textContent);
    note(/wgh-lab bases -only hv1\/ed-b/.test(preview), "rebuild previews the scoped build", preview.trim());

    // Rebuild start spawns through the stub lab, then stop it.
    const token = await page.evaluate(() => fetch("/api/token").then((r) => r.json()).then((d) => d.token));
    const started = await page.evaluate((t) => fetch("/api/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: t, command: "build", only: "hv1/ed-b" }),
    }).then((r) => r.json()), token);
    note(/wgh-lab bases -only hv1\/ed-b/.test(started.started || ""), "rebuild start spawns", (started.started || started.error || "").slice(0, 60));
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
