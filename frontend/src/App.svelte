<script>
  import { STAGES, TABS, routeFromHash, get, postAction, ensureToken, watchEvents, fmtSize, theme, setTheme, urlHost } from "./api.js";

  let stage = "plan";
  let tab = "members";
  let item = [];
  let plan = null;
  let planErr = "";
  let images = null;
  let imagesErr = "";
  let verifyRes = null;
  let imagesMsg = null;
  let fetchHost = "hv1";
  let fetchPreview = null;
  let inv = [];
  let invOnly = "";
  let invErr = "";
  let series = [];
  let seriesErr = "";
  let builds = [];
  let shownBuilds = [];
  let buildsErr = "";
  let buildOnly = "";
  let buildForce = false;
  let buildDebug = false;
  let buildPreview = null;
  let buildMsg = null;
  let templates = null;
  let templatesErr = "";
  let templatesNote = "";
  let rebuildOnly = "";
  let rebuildPreview = null;
  let rebuildMsg = null;
  let fetchFilePreview = null;
  let fetchFileMsg = null;
  let fetchFileName = "";
  let fetchFileHost = "";
  let clones = null;
  let clonesErr = "";
  let launchCmd = "run";
  let launchOnly = "";
  let launchKeep = false;
  let launchReboot = false;
  let launchForce = false;
  let launchPreview = null;
  let launchMsg = null;
  let cleanPreview = null;
  let cleanMsg = null;
  let runsList = [];
  let runsErr = "";
  let pill = "idle";
  let running = null;
  let failed = null;
  let dark = theme() !== "light";

  function toggleTheme() {
    dark = !dark;
    setTheme(dark ? "dark" : "light");
  }

  // Change-tab forms.
  let addEdition = "", addHost = "mac", addArch = "arm64", addImage = "", addSums = "";
  let delLane = "", delEdition = "", delPurge = false;
  let preview = null;
  let planMsg = null;

  const tabs = () => TABS[stage] || [];
  let planN = "";

  async function loadStage() {
    if (stage === "plan") {
      planErr = "";
      try {
        const d = await get("/api/plan");
        if (d.error) { plan = null; planN = ""; planErr = d.error; }
        else { plan = d.plan; planN = plan.lanes.reduce((n, l) => n + l.editions.length, 0); }
      } catch (e) { plan = null; planErr = String(e.message || e); }
    }
    if (stage === "images" && tab === "pins") {
      imagesErr = "";
      try {
        const d = await get("/api/images");
        if (d.error) { images = null; imagesErr = d.error; }
        else images = d.images;
      } catch (e) { images = null; imagesErr = String(e.message || e); }
    }
    if (stage === "images" && tab === "fetch" && item.length === 2 && !images) {
      imagesErr = "";
      try {
        const d = await get("/api/images");
        if (d.error) { images = null; imagesErr = d.error; }
        else images = d.images;
      } catch (e) { images = null; imagesErr = String(e.message || e); }
    }
    if (stage === "images" && tab === "fetch" && item.length === 2) {
      fetchFileMsg = null;
      fetchFilePreview = await postAction("/api/images/fetch-file-preview", { edition: item[0], arch: item[1] });
      const fpin = (images || []).find((x) => x.edition === item[0] && x.arch === item[1]);
      fetchFileName = fpin && fpin.file ? fpin.file.split("/").pop() : "";
      fetchFileHost = fpin ? urlHost(fpin.image) : "";
    }
    if (stage === "templates") {
      templatesErr = "";
      templatesNote = "";
      try {
        const d = await get("/api/templates");
        if (d.error) { templates = null; templatesErr = d.error; }
        else { templates = d.templates; templatesNote = d.note || ""; }
      } catch (e) { templates = null; templatesErr = String(e.message || e); }
    }
    if (stage === "clones") {
      clonesErr = "";
      try {
        clones = await get("/api/clones");
        const n = clones.building.length + (clones.running ? 1 : 0);
        cloneN = n ? n + " live" : "idle";
      } catch (e) { clones = null; cloneN = ""; clonesErr = String(e.message || e); }
      if (tab === "runs") {
        runsErr = "";
        runsList = [];
        try {
          runsList = (await get("/api/runs")).runs;
        } catch (e) { runsErr = String(e.message || e); }
      }
    }
    if (stage === "bases") {
      invErr = "";
      try {
        const d = await get("/api/inventory" + (invOnly ? "?only=" + encodeURIComponent(invOnly) : ""));
        inv = d.inventory;
      } catch (e) { inv = []; invErr = String(e.message || e); }
      if (tab === "results") {
        seriesErr = "";
        series = [];
        try {
          const q = new URLSearchParams({ kind: "", host: item[0] || "", edition: item[1] || "" });
          series = (await get(`/api/series?${q}`)).series;
        } catch (e) { seriesErr = String(e.message || e); }
      }
      if (tab === "builds") {
        buildsErr = "";
        builds = [];
        shownBuilds = [];
        try {
          builds = (await get("/api/builds")).builds;
          // Plain state, not a filter function in the template: Svelte 5
          // does not refresh a function call inside {#each}.
          shownBuilds = item.length === 2
            ? builds.filter((b) => b.host === item[0] && b.edition === item[1])
            : builds;
        } catch (e) { buildsErr = String(e.message || e); }
      }
    }
  }

  function selectBase(lane, edition) {
    buildOnly = lane === "mac" ? edition : lane + "/" + edition;
    show("bases", "results", [lane, edition]);
  }

  async function doBuildPreview() {
    buildMsg = null;
    const r = await fetch(`/api/preview?command=build&only=${encodeURIComponent(buildOnly)}${buildForce ? "&force=1" : ""}${buildDebug ? "&debug=1" : ""}`);
    buildPreview = await r.json();
  }

  async function doBuildStart() {
    buildMsg = null;
    const r = await postAction("/api/start", { command: "build", only: buildOnly, force: buildForce, debug: buildDebug });
    buildMsg = r.started ? "started " + r.started : r.error;
    if (r.started) buildPreview = null;
  }

  function startRebuild(lane, edition, only) {
    rebuildOnly = only;
    rebuildPreview = null;
    rebuildMsg = null;
    show("templates", "templates", [lane, edition]);
    doRebuildPreview();
  }

  async function doRebuildPreview() {
    rebuildMsg = null;
    const r = await fetch(`/api/preview?command=build&only=${encodeURIComponent(rebuildOnly)}`);
    rebuildPreview = await r.json();
  }

  async function doRebuildStart() {
    rebuildMsg = null;
    const r = await postAction("/api/start", { command: "build", only: rebuildOnly });
    rebuildMsg = r.started ? "started " + r.started : r.error;
    if (r.started) rebuildPreview = null;
  }

  function templateDelete(lane, edition) {
    delLane = lane;
    delEdition = edition;
    delPurge = true;
    preview = null;
    planMsg = null;
    show("plan", "change");
  }

  let cloneN = "";

  async function doStop(force) {
    launchMsg = null;
    cleanMsg = null;
    const r = await postAction("/api/stop", force ? { force: true } : {});
    launchMsg = r.msg || r.error;
    loadStage();
  }

  async function doLaunchPreview() {
    launchMsg = null;
    const q = new URLSearchParams({ command: launchCmd, only: launchOnly });
    if (launchKeep) q.set("keep", "1");
    if (launchReboot) q.set("reboot", "1");
    if (launchForce) q.set("force", "1");
    const r = await fetch(`/api/preview?${q}`);
    launchPreview = await r.json();
  }

  async function doLaunchStart() {
    launchMsg = null;
    const r = await postAction("/api/start", { command: launchCmd, only: launchOnly, keep: launchKeep, reboot: launchReboot, force: launchForce });
    launchMsg = r.started ? "started " + r.started : r.error;
    if (r.started) launchPreview = null;
    loadStage();
  }

  async function doCleanPreview() {
    cleanMsg = null;
    cleanPreview = await postAction("/api/clean-preview", { action: "clean" });
  }

  async function doCleanStart() {
    cleanMsg = null;
    const r = await postAction("/api/clean-start", { action: "clean" });
    cleanMsg = r.started ? "started " + r.started : r.error;
    if (r.started) cleanPreview = null;
    loadStage();
  }

  async function doVerify(edition, arch) {
    imagesMsg = null;
    verifyRes = await postAction("/api/images/verify", { edition, arch });
  }

  async function doPurge(edition, arch) {
    imagesMsg = null;
    verifyRes = null;
    const r = await postAction("/api/images/purge", { edition, arch });
    imagesMsg = r.purged ? `purged ${r.purged} (${fmtSize(r.bytes)})` : r.error;
    loadStage();
  }

  async function doFetchPreview() {
    imagesMsg = null;
    fetchPreview = await postAction("/api/images/fetch-preview", { action: "fetch", host: fetchHost });
  }

  async function doFetchStart() {
    imagesMsg = null;
    const r = await postAction("/api/images/fetch-start", { action: "fetch", host: fetchHost });
    imagesMsg = r.started ? "started " + r.started : r.error;
    if (r.started) fetchPreview = null;
  }

  async function doFetchFileStart() {
    fetchFileMsg = null;
    const r = await postAction("/api/images/fetch-file-start", { edition: item[0], arch: item[1] });
    fetchFileMsg = r.started ? "started " + r.started : r.error;
    if (r.started) fetchFilePreview = null;
  }

  function goFetch(edition, arch) {
    // Carry the pin over: show what it's for and preselect a builder
    // host that actually uses it (hv1/pc hold builder caches; mac is
    // this machine, so it never needs a copy).
    const pin = (images || []).find((x) => x.edition === edition && x.arch === arch);
    const remote = ((pin && pin.usedBy) || []).find((h) => h === "hv1" || h === "pc");
    if (remote) fetchHost = remote;
    fetchPreview = null;
    imagesMsg = null;
    show("images", "fetch", [edition, arch]);
  }

  function applyRoute() {
    const r = routeFromHash();
    stage = r.stage;
    tab = r.tab;
    item = r.item;
    loadStage();
    snapTop();
  }

  function show(s, t, it = []) {
    location.hash = "#/" + [s, t, ...it].map(encodeURIComponent).join("/");
  }

  function snapTop() {
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }

  let lastRun = null;

  async function onFetchEnded() {
    // A fetch just landed or died: re-read what's on disk so the
    // section reports its outcome instead of going stale, then say
    // which it was.
    if (!(stage === "images" && tab === "fetch" && item.length === 2)) return;
    await loadStage();
    const done = (images || []).find((x) => x.edition === item[0] && x.arch === item[1]);
    fetchFileMsg = done && done.cached
      ? "Fetch finished — the file is in the cache."
      : "Fetch ended but the file is still missing.";
  }

  function mount() {
    ensureToken();
    if (!location.hash) location.hash = "#/plan/members";
    else applyRoute();
    window.addEventListener("hashchange", applyRoute);
    watchEvents((m) => {
      const wasFetch = lastRun && lastRun.startsWith("fetch ");
      running = m.run;
      failed = m.last && !m.last.ok && !m.last.stopped ? m.last : null;
      lastRun = m.run ? m.run.display : null;
      pill = m.run
        ? `${m.run.display} (since ${m.run.started.slice(11, 16)})`
        : `live · ${m.c} rows · ${m.t.slice(11, 19)}`;
      if (wasFetch && !m.run) onFetchEnded();
    });
  }
  mount();

  function startDelete(lane, edition) {
    delLane = lane;
    delEdition = edition;
    delPurge = false;
    preview = null;
    planMsg = null;
    show("plan", "change");
  }

  async function doPreview(fields) {
    planMsg = null;
    preview = await postAction("/api/plan-preview", fields);
  }

  async function doStart(fields) {
    planMsg = null;
    const r = await postAction("/api/plan-start", fields);
    if (r.started) {
      planMsg = "started " + r.started;
      preview = null;
      setTimeout(loadStage, 4000);
    } else {
      planMsg = r.error;
    }
  }

</script>

<header class="top"><span class="logo">wgh-admin</span><span class="sp"></span><span class:pill={true} class:live={pill !== "idle"}>{pill}</span><button class="theme-switch" class:on={dark} type="button" role="switch" aria-checked={dark} title="Switch color theme" aria-label="Switch color theme" on:click={toggleTheme}><span class="knob"></span></button></header>
<div class="main">
  <ul class="stages">
    {#each STAGES as s (s)}
      <li><a class:on={stage === s} href={"#/" + s + "/" + (TABS[s] || [])[0]}><span>{s[0].toUpperCase() + s.slice(1)}</span><span class="n">{s === "plan" ? planN : s === "images" && images ? images.length : s === "bases" && inv.length ? inv.length : s === "templates" && templates ? templates.length : s === "clones" ? cloneN : ""}</span></a></li>
    {/each}
  </ul>
  <div class="content">
    {#if failed}<p class="refused run-failed" role="alert"><strong>{failed.display}</strong> failed:<br />{failed.error || (failed.signal ? "ended by " + failed.signal : "exit code " + failed.code)}</p>{/if}
    {#if stage === "plan"}
      <h2>Plan</h2>
      <div class="tabbar">{#each tabs() as t (t)}<button class:on={tab === t} on:click={() => show("plan", t)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div>
      {#if tab === "members"}
        {#if planErr}<p class="refused">{planErr}</p>
        {:else if !plan}<p>Loading…</p>
        {:else}
          {#each plan.lanes as l (l.lane)}
            <h3>{l.lane} <span class="future">{l.os} · {l.arch} · {l.driver} · {l.editions.length} editions</span></h3>
            <table><thead><tr><th>Edition</th><th>Built</th><th>State</th><th></th></tr></thead>
            <tbody>{#each l.editions as e (e.edition)}<tr class:picked={item.length === 2 && item[0] === l.lane && item[1] === e.edition}><td>{e.edition}</td><td>{e.built ? "yes" : "no"}</td><td class:missing={!e.built}>{e.state}</td><td><button type="button" on:click={() => show("plan", "members", [l.lane, e.edition])}>select</button> <button type="button" on:click={() => startDelete(l.lane, e.edition)}>delete…</button></td></tr>{/each}</tbody></table>
          {/each}
          {#if plan.orphans.length}
            <h3>Orphans <span class="future">built, not in the plan</span></h3>
            <table><thead><tr><th>Lane</th><th>Edition</th><th>State</th></tr></thead>
            <tbody>{#each plan.orphans as o (o.lane + "/" + o.edition)}<tr><td>{o.lane}</td><td>{o.edition}</td><td>{o.state}</td></tr>{/each}</tbody></table>
          {/if}
          {#if item.length === 2}
            {@const l = (plan?.lanes || []).find((x) => x.lane === item[0])}
            {@const e = l?.editions.find((x) => x.edition === item[1])}
            {#if e}<p>Selected: <strong>{item[0]}/{e.edition}</strong> — built {e.built ? "yes" : "no"}, state {e.state}.</p>{/if}
          {/if}
        {/if}
      {:else if tab === "settings"}
        {#if planErr}<p class="refused">{planErr}</p>
        {:else if !plan}<p>Loading…</p>
        {:else}
          <h3>Gateway</h3>
          <table><tbody>{#each Object.entries(plan.settings.gateway) as [k, v] (k)}<tr><td>{k}</td><td>{v}</td></tr>{/each}</tbody></table>
          <h3>Packages</h3>
          <p>{plan.settings.packages || "—"}</p>
          {#if Object.keys(plan.settings.upgrade_from).length}
            <h3>Upgrade from</h3>
            <table><tbody>{#each Object.entries(plan.settings.upgrade_from) as [k, v] (k)}<tr><td>{k}</td><td>{v}</td></tr>{/each}</tbody></table>
          {/if}
          {#each plan.lanes as l (l.lane)}
            <h3>{l.lane} settings</h3>
            <table><tbody>{#each Object.entries(l.settings) as [k, v] (k)}<tr><td>{k}</td><td>{v}</td></tr>{/each}</tbody></table>
          {/each}
        {/if}
      {:else if tab === "change"}
        <h3>Add an edition to a lane</h3>
        <form class="filters" on:submit|preventDefault={() => doPreview({ action: "add", edition: addEdition, host: addHost, arch: addArch, image: addImage, sums: addSums })}>
          <label>Edition <input size="18" bind:value={addEdition} placeholder="debian-14-server" /></label>
          <label>Lane <select bind:value={addHost}><option>mac</option><option>hv1</option><option>pc</option></select></label>
          <label>Arch <select bind:value={addArch}><option>arm64</option><option>x86_64</option></select></label>
          <label>Image <input size="24" bind:value={addImage} placeholder="https://… or ~/Downloads/…" /></label>
          <label>Sums <input size="20" bind:value={addSums} placeholder="URL, sha256:HEX, or none" /></label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={() => doStart({ action: "add", edition: addEdition, host: addHost, arch: addArch, image: addImage, sums: addSums })}>Start</button>
        </form>
        <h3>Delete an edition from a lane</h3>
        <form class="filters" on:submit|preventDefault={() => doPreview({ action: "delete", edition: delEdition, host: delLane, arch: (((plan?.lanes || []).find((x) => x.lane === delLane) || {}).arch || "arm64"), purge: delPurge })}>
          <label>Edition <input size="18" bind:value={delEdition} /></label>
          <label>Lane <select bind:value={delLane}><option value="">—</option><option>mac</option><option>hv1</option><option>pc</option></select></label>
          <label><input type="checkbox" bind:checked={delPurge} /> -purge (remove the built base too)</label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={() => doStart({ action: "delete", edition: delEdition, host: delLane, arch: (((plan?.lanes || []).find((x) => x.lane === delLane) || {}).arch || "arm64"), purge: delPurge })}>Start</button>
        </form>
        {#if preview}{#if preview.error}<p class="refused">{preview.error}</p>{:else}<h3>Preview</h3><pre class="command">{preview.command}</pre>{/if}{/if}
        {#if planMsg}<p>{planMsg}</p>{/if}
        {#if running}<p>Running: <strong>{running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {/if}
    {:else if stage === "images"}
      <h2>Images</h2>
      <div class="tabbar">{#each tabs() as t (t)}<button class:on={tab === t} on:click={() => show("images", t)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div>
      {#if tab === "pins"}
        {#if imagesErr}<p class="refused">{imagesErr}</p>
        {:else if !images}<p>Loading…</p>
        {:else}
          <p>{images.filter((i) => i.cached).length} of {images.length} pins are on disk.</p>
          <table><thead><tr><th>Edition</th><th>Arch</th><th>Used by</th><th>Cached</th><th>Size</th><th></th></tr></thead>
          <tbody>{#each images as i (i.edition + "/" + i.arch)}<tr class:picked={item.length === 2 && item[0] === i.edition && item[1] === i.arch}><td>{i.edition}</td><td>{i.arch}</td><td>{i.usedBy.join(", ") || "—"}</td><td class:missing={!i.cached}>{i.cached ? "yes" : "no"}</td><td class="num">{i.cached ? fmtSize(i.size) : "—"}</td><td><button type="button" on:click={() => show("images", "pins", [i.edition, i.arch])}>select</button> <button type="button" on:click={() => doVerify(i.edition, i.arch)}>verify</button> {#if i.inCache && i.cached}<button type="button" on:click={() => doPurge(i.edition, i.arch)}>purge</button>{:else if !i.cached}<button type="button" title="Copy the builder cache here (fetches everything missing)" on:click={() => goFetch(i.edition, i.arch)}>fetch…</button>{/if}</td></tr>{/each}</tbody></table>
          {#if item.length === 2}
            {@const sel = (images || []).find((x) => x.edition === item[0] && x.arch === item[1])}
            {#if sel}<p>Selected: <strong>{sel.edition} {sel.arch}</strong> — {sel.image} · sums: {sel.sums} · {sel.inCache ? "cache file" : "hand-fetched file"}: {sel.file || "—"}</p>{/if}
          {/if}
          {#if verifyRes}{#if verifyRes.error}<p class="refused">{verifyRes.error}</p>{:else}<p>Verified <strong>{verifyRes.file}</strong> ({fmtSize(verifyRes.size)}): sha256 {verifyRes.sha256.slice(0, 16)}… — {#if verifyRes.match === null}{verifyRes.note}{:else if verifyRes.match}MATCH{:else}<span class="missing">MISMATCH</span>{/if}</p>{/if}{/if}
          {#if imagesMsg}<p>{imagesMsg}</p>{/if}
        {/if}
      {:else if tab === "fetch"}
        {#if item.length === 2}
          {@const fp = (images || []).find((x) => x.edition === item[0] && x.arch === item[1])}
          {#if fp}<h3>Fetch this image</h3>
          <p>For <strong>{fp.edition} {fp.arch}</strong>{fp.usedBy.length ? ` (used by ${fp.usedBy.join(", ")})` : ""} — just this file, straight into the cache.</p>{/if}
          {#if fetchFilePreview}
            {#if fetchFilePreview.error}
              {#if item.length === 2 && /already cached/.test(fetchFilePreview.error)}
                <p>{item[0]} {item[1]} is already in the cache — nothing to fetch. <button class="action" type="button" on:click={() => doVerify(item[0], item[1])}>Verify it</button></p>
                {#if verifyRes}{#if verifyRes.error}<p class="refused">{verifyRes.error}</p>{:else}<p>sha256 {verifyRes.sha256.slice(0, 16)}… — {#if verifyRes.match === null}{verifyRes.note}{:else if verifyRes.match}MATCH{:else}<span class="missing">MISMATCH</span>{/if}</p>{/if}{/if}
              {:else}<p class="refused">{fetchFilePreview.error}</p>{/if}
            {:else}
              <p>Download <strong>{fetchFileName}</strong> from {fetchFileHost} into the cache. Resumes partials.</p>
              <button class="action" type="button" on:click={doFetchFileStart}>Start download</button>
              <details><summary>Exact command</summary><pre class="command fetch-file">{fetchFilePreview.command}</pre></details>
            {/if}
          {/if}
          {#if fetchFileMsg}<p>{fetchFileMsg}</p>{/if}
        {/if}
        <h3>Or copy a builder host's whole media cache</h3>
        <form class="filters" on:submit|preventDefault={doFetchPreview}>
          <label>Host <select bind:value={fetchHost}><option>hv1</option><option>pc</option><option>mac</option></select></label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={doFetchStart}>Start</button>
        </form>
        {#if fetchPreview}
          {#if fetchPreview.error}<p class="refused">{fetchPreview.error}</p>
          {:else}<p>Ready: copy everything missing from the <strong>{fetchHost}</strong> builder cache.</p>
          <details><summary>Exact command</summary><pre class="command">{fetchPreview.command}</pre></details>{/if}
        {/if}
        {#if imagesMsg}<p>{imagesMsg}</p>{/if}
        {#if running}<p>Running: <strong>{running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {/if}
    {:else if stage === "bases"}
      <h2>Bases</h2>
      <div class="tabbar">{#each tabs() as t (t)}<button class:on={tab === t} on:click={() => show("bases", t, item)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div>
      {#if tab === "inventory"}
        {#if invErr}<p class="refused">{invErr}</p>
        {:else}
          <form class="filters" on:submit|preventDefault={loadStage}>
            <label>Filter: <input size="24" bind:value={invOnly} on:input={loadStage} placeholder="alma server" /></label>
          </form>
          <p>{inv.filter((r) => r.state === "ready").length} of {inv.length} base images are ready.</p>
          <table><thead><tr><th>Edition</th><th>Lane</th><th>OS</th><th>Arch</th><th>State</th><th>Made</th><th>Tested</th><th>Install</th><th>Size</th><th>PID</th><th></th></tr></thead>
          <tbody>{#each inv as r (r.lane + "/" + r.edition)}<tr class:picked={item.length === 2 && item[0] === r.lane && item[1] === r.edition}><td>{r.edition}</td><td>{r.lane}</td><td>{r.os}</td><td>{r.arch}</td><td class:missing={r.state === "missing"}>{r.state}</td><td>{r.made}</td><td>{r.tested}</td><td>{r.install}</td><td class="num">{r.size}</td><td class="num">{r.pid || "-"}</td><td><button type="button" on:click={() => selectBase(r.lane, r.edition)}>select</button></td></tr>{/each}</tbody></table>
        {/if}
      {:else if tab === "results"}
        <h3>{item.length === 2 ? `Results: ${item[0]}/${item[1]}` : "Results: everything"}</h3>
        {#if seriesErr}<p class="refused">{seriesErr}</p>
        {:else}
          <table><thead><tr><th>Kind</th><th>Test</th><th>Host</th><th>Edition</th><th>Rows</th><th>Pass</th><th>Fail</th><th>Last</th></tr></thead>
          <tbody>{#each series as s (s.kind + "/" + s.test + "/" + s.host + "/" + s.edition)}<tr><td>{s.kind}</td><td>{s.test}</td><td>{s.host}</td><td>{s.edition}</td><td class="num">{s.n}</td><td class="num">{s.passes}</td><td class="num">{s.fails}</td><td>{s.last_time}</td></tr>{/each}</tbody></table>
        {/if}
      {:else if tab === "builds"}
        <h3>{item.length === 2 ? `Builds: ${item[0]}/${item[1]}` : "Builds: latest"}</h3>
        {#if buildsErr}<p class="refused">{buildsErr}</p>
        {:else}
          <table><thead><tr><th>Host</th><th>Edition</th><th>Arch</th><th>Result</th><th>Made</th><th class="num">Secs</th><th>Time</th></tr></thead>
          <tbody>{#each shownBuilds as b (b.host + "/" + b.edition + "/" + b.time)}<tr><td>{b.host}</td><td>{b.edition}</td><td>{b.arch}</td><td>{b.result}</td><td>{b.made}</td><td class="num">{b.seconds}</td><td>{b.time}</td></tr>{/each}</tbody></table>
        {/if}
      {:else if tab === "build"}
        <h3>Build missing bases</h3>
        <form class="filters" on:submit|preventDefault={doBuildPreview}>
          <label>-only <input size="24" bind:value={buildOnly} placeholder="debian-13-*" /></label>
          <label><input type="checkbox" bind:checked={buildForce} /> -force</label>
          <label><input type="checkbox" bind:checked={buildDebug} /> -debug</label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={doBuildStart}>Start</button>
        </form>
        {#if buildPreview}{#if buildPreview.error}<p class="refused">{buildPreview.error}</p>{:else}<h3>Preview</h3><pre class="command">{buildPreview.command}</pre><pre>{(buildPreview.output || "").slice(0, 2000)}</pre>{/if}{/if}
        {#if buildMsg}<p>{buildMsg}</p>{/if}
        {#if running}<p>Running: <strong>{running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {/if}
    {:else if stage === "templates"}
      <h2>Templates</h2>
      <div class="tabbar">{#each tabs() as t (t)}<button class:on={tab === t} on:click={() => show("templates", t, item)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div>
      {#if templatesErr}<p class="refused">{templatesErr}</p>
      {:else if !templates}<p>Loading…</p>
      {:else}
        {#if templatesNote}<p class="future">{templatesNote}</p>{/if}
        <p>{templates.filter((r) => !r.needsBuild && r.state !== "missing").length} of {templates.length} clone sources are ready.</p>
        <table><thead><tr><th>Lane</th><th>Edition</th><th>Clone source</th><th>State</th><th>Needs build</th><th></th></tr></thead>
        <tbody>{#each templates as r (r.lane + "/" + r.edition)}<tr class:picked={item.length === 2 && item[0] === r.lane && item[1] === r.edition}><td>{r.lane}</td><td>{r.edition}</td><td>{r.kind === "base" ? "base itself" : "platform template"}</td><td class:missing={r.state === "missing"}>{r.state}</td><td class:missing={r.needsBuild}>{r.needsBuild ? "yes" : "no"}</td><td><button type="button" on:click={() => show("templates", "templates", [r.lane, r.edition])}>select</button> <button type="button" on:click={() => startRebuild(r.lane, r.edition, r.only)}>rebuild…</button> <button type="button" on:click={() => templateDelete(r.lane, r.edition)}>delete…</button></td></tr>{/each}</tbody></table>
        {#if item.length === 2}
          {@const sel = (templates || []).find((x) => x.lane === item[0] && x.edition === item[1])}
          {#if sel}<p>Selected: <strong>{sel.lane}/{sel.edition}</strong> — clones come from the {sel.kind === "base" ? "base itself" : "platform template"}, state {sel.state}{sel.needsBuild ? ", needs a rebuild" : ""}.</p>{/if}
        {/if}
        {#if rebuildPreview}{#if rebuildPreview.error}<p class="refused">{rebuildPreview.error}</p>{:else}<h3>Preview</h3><pre class="command">{rebuildPreview.command}</pre><button class="action" type="button" on:click={doRebuildStart}>Start {rebuildOnly}</button>{/if}{/if}
        {#if rebuildMsg}<p>{rebuildMsg}</p>{/if}
        {#if running}<p>Running: <strong>{running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {/if}
    {:else if stage === "clones"}
      <h2>Clones</h2>
      <div class="tabbar">{#each tabs() as t (t)}<button class:on={tab === t} on:click={() => show("clones", t, item)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div>
      {#if clonesErr}<p class="refused">{clonesErr}</p>
      {:else if !clones}<p>Loading…</p>
      {:else if tab === "machines"}
        {#if clones.running}
          <p>Running: <strong>{clones.running.display}</strong> — <button type="button" on:click={() => doStop(false)}>Stop</button> <button type="button" on:click={() => doStop(true)}>Stop now</button></p>
        {:else}<p>No lab command is running.</p>{/if}
        {#if clones.building.length}
          <table><thead><tr><th>Lane</th><th>Edition</th><th>PID</th></tr></thead>
          <tbody>{#each clones.building as b (b.lane + "/" + b.edition)}<tr><td>{b.lane}</td><td>{b.edition}</td><td class="num">{b.pid}</td></tr>{/each}</tbody></table>
        {:else}<p>No bases are building.</p>{/if}
        <h3>Destroy kept machines</h3>
        <form class="filters" on:submit|preventDefault={doCleanPreview}>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={doCleanStart}>Start</button>
        </form>
        {#if cleanPreview}{#if cleanPreview.error}<p class="refused">{cleanPreview.error}</p>{:else}<h3>Preview</h3><pre class="command">{cleanPreview.command}</pre><p class="future">{cleanPreview.note}</p>{/if}{/if}
        {#if cleanMsg}<p>{cleanMsg}</p>{/if}
        {#if launchMsg}<p>{launchMsg}</p>{/if}
      {:else if tab === "launch"}
        <h3>Launch a test run</h3>
        <form class="filters" on:submit|preventDefault={doLaunchPreview}>
          <label>Command <select bind:value={launchCmd}><option>run</option><option>check</option><option>connect</option><option>smoke</option><option>lifecycle</option></select></label>
          <label>-only <input size="24" bind:value={launchOnly} placeholder="debian-13-*" /></label>
          <label><input type="checkbox" bind:checked={launchKeep} /> -keep</label>
          <label><input type="checkbox" bind:checked={launchReboot} /> -reboot</label>
          <label><input type="checkbox" bind:checked={launchForce} /> -force</label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={doLaunchStart}>Start</button>
        </form>
        {#if launchPreview}{#if launchPreview.error}<p class="refused">{launchPreview.error}</p>{:else}<h3>Preview</h3><pre class="command">{launchPreview.command}</pre><pre>{(launchPreview.output || "").slice(0, 2000)}</pre>{/if}{/if}
        {#if launchMsg}<p>{launchMsg}</p>{/if}
        {#if clones.running}<p>Running: <strong>{clones.running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {:else if tab === "runs"}
        <h3>Recent runs</h3>
        {#if runsErr}<p class="refused">{runsErr}</p>
        {:else}
          <table><thead><tr><th>ID</th><th>Kind</th><th>Started</th><th>Command</th><th>Dir</th></tr></thead>
          <tbody>{#each runsList as r (r.id)}<tr><td class="num">{r.id}</td><td>{r.kind}</td><td>{r.started}</td><td>{r.command}</td><td>{r.dir}</td></tr>{/each}</tbody></table>
        {/if}
        {#if launchMsg}<p>{launchMsg}</p>{/if}
      {/if}
    {/if}
  </div>
</div>
