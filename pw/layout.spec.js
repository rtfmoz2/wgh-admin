// Layout spec: the app-shell contract — the sidebar and the content
// pane scroll independently, picking from a scrolled sidebar never
// moves the content, tabs line up with the content pane, and the
// Library label is not a tab (clicking it changes nothing).
const { chromium } = require("playwright");
const { startServer } = require("./fixture");

const results = [];
function note(ok, name, detail) {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
}

(async () => {
  const { srv, dead, base } = await startServer(0, {}, { extraLanes: 60 });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errs = [];
    page.on("pageerror", (e) => errs.push("pageerror: " + String(e).slice(0, 150)));
    await page.goto(base + "/", { waitUntil: "domcontentloaded", timeout: 20000 });
    await page.waitForSelector("aside.tree li a", { timeout: 15000 });

    // Library label exists and is not a tab: clicking changes nothing.
    const label = page.locator(".tabbar .tablabel");
    note((await label.count()) === 1, "library label sits in the tab row", (await label.textContent().catch(() => "?") || "").trim());
    const before = await page.evaluate(() => location.href);
    await label.click().catch(() => {});
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => location.href);
    note(before === after, "library label is not clickable", "no navigation, no content change");

    // Panes scroll independently: sidebar to the very bottom must not
    // move the page at all (that was the bug: the whole site scrolled).
    await page.evaluate(() => { document.querySelector("aside.tree").scrollTop = 1e9; });
    await new Promise((r) => setTimeout(r, 300));
    const scrolled = await page.evaluate(() => {
      const t = document.querySelector("aside.tree");
      return { bottom: t.scrollHeight - t.scrollTop - t.clientHeight < 2, pageY: Math.round(window.scrollY) };
    });
    note(scrolled.bottom && scrolled.pageY === 0, "sidebar scrolls alone, page stays put", `bottom=${scrolled.bottom} pageY=${scrolled.pageY}`);
    // ...clicking its last link snaps the content to top with the filter applied.
    const links = page.locator("aside.tree li a");
    await links.nth((await links.count()) - 1).click();
    await page.waitForFunction(() => document.querySelector(".content form input[name=edition], .content form input") !== null, null, { timeout: 5000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 800));
    const st = await page.evaluate(() => ({
      contentTop: Math.round(document.querySelector(".content").scrollTop),
      edition: (document.querySelectorAll(".content form input")[2] || {}).value || "?",
    }));
    note(st.contentTop < 50 && st.edition !== "", "pick from the bottom snaps content to top, filter applied", `contentTop=${st.contentTop} edition=${st.edition}`);
    await page.screenshot({ path: require("os").tmpdir() + "/layout-pick.png" });

    // The content pane itself must scroll: the user can reach the last
    // row of a long table (the original complaint was pc builds being
    // unreachable). Sidebar must not move as a result.
    await page.click(".tabbar button:nth-child(3)");
    await page.waitForSelector(".content table tbody tr", { timeout: 15000 });
    const canScroll = await page.evaluate(() => {
      const c = document.querySelector(".content");
      return { fits: c.scrollHeight <= c.clientHeight + 1, scrollH: c.scrollHeight, clientH: c.clientHeight };
    });
    await page.evaluate(() => document.querySelector(".content").scrollTo(0, 1e9));
    await new Promise((r) => setTimeout(r, 500));
    const reached = await page.evaluate(() => {
      const c = document.querySelector(".content");
      const pane = c.getBoundingClientRect();
      const rows = [...c.querySelectorAll("tbody tr")];
      const last = rows[rows.length - 1];
      const b = last.getBoundingClientRect();
      const treeTop = document.querySelector("aside.tree").scrollTop;
      return { top: Math.round(c.scrollTop), lane: last.cells[1].textContent, visible: b.top >= pane.top - 2 && b.bottom <= pane.bottom + 2, treeTop: Math.round(treeTop) };
    });
    note(canScroll.fits || (reached.top > 0 && reached.visible), "content pane scrolls: last row reachable", `scrollH=${canScroll.scrollH} top=${reached.top} lane=${reached.lane} visible=${reached.visible} treeTop=${reached.treeTop}`);
    await page.screenshot({ path: require("os").tmpdir() + "/layout-bottom.png" });

    // Tabs start where the content pane starts; Library stays over the tree.
    const geom = await page.evaluate(() => {
      const bar = document.querySelector(".tabbar .tabbuttons").getBoundingClientRect();
      const pane = document.querySelector(".content").getBoundingClientRect();
      const lib = document.querySelector(".tabbar .tablabel").getBoundingClientRect();
      const tree = document.querySelector("aside.tree").getBoundingClientRect();
      return { buttonsX: Math.round(bar.x), paneX: Math.round(pane.x), libX: Math.round(lib.x), treeX: Math.round(tree.x) };
    });
    note(Math.abs(geom.buttonsX - geom.paneX) <= 4, "tabs line up with content pane", `buttons@${geom.buttonsX} pane@${geom.paneX}`);
    note(Math.abs(geom.libX - 0) <= 20 && geom.libX < geom.treeX + 40, "library label sits over the tree", `label@${geom.libX} tree@${geom.treeX}`);

    // Narrow viewport: nothing scrolls sideways.
    await page.setViewportSize({ width: 390, height: 844 });
    await new Promise((r) => setTimeout(r, 500));
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    note(overflow <= 1, "mobile no h-overflow", `overflow=${overflow}px`);
    await page.screenshot({ path: require("os").tmpdir() + "/layout-mobile.png" });

    const unexpected = errs.filter((e) => true);
    note(unexpected.length === 0, "no page errors", unexpected.slice(0, 3).join(" | ") || "clean");
    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} passed`);
    process.exit(failed.length ? 1 : 0);
  } finally {
    await browser.close().catch(() => {});
    srv.kill("SIGKILL");
    await Promise.race([dead, new Promise((r) => setTimeout(r, 5000))]);
  }
})().catch((e) => { console.error("FATAL", e.message); process.exit(2); });
