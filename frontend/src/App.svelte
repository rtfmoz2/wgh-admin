<script>


  // Same origin: the server hosts this bundle next to /api, so no
  // absolute URL and no CORS workaround (unlike the spike).
  const API = "";
  const TABS = ["results", "builds", "inventory", "run", "status"];

  // The tab lives in the URL hash so a refresh (and back/forward)
  // stays where the user was; a missing or unknown hash is Results.
  function tabFromHash() {
    const h = (location.hash || "").replace(/^#\/?/, "");
    return TABS.includes(h) ? h : "results";
  }
  let tab = tabFromHash();
  function show(t) {
    tab = t;
    if ((location.hash || "").replace(/^#\/?/, "") !== t) location.hash = t;
    loadTab();
    snapContentTop();
  }
  let kind = "", host = "", edition = "";
  let command = "run", only = "", keep = false, force = false, debug = false;
  let tree = [], series = [], seriesErr = null, builds = [], inv = [], runs = [], lab = null, preview = null;
  let pill = "idle";
  let invOnly = "";
  // Startup token for POSTs (fetched once; another site can't read it,
  // so it can't start or stop runs). Running command + last action
  // message for the Run tab.
  let token = "";
  let running = null;
  let runMsg = null;

  async function get(path) {
    const r = await fetch(API + path);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }
  async function loadResults() {
    seriesErr = null;
    try {
      const q = new URLSearchParams({ kind, host, edition });
      series = (await get(`/api/series?${q}`)).series;
    } catch (e) { seriesErr = String(e.message || e); }
  }
  async function loadTab() {
    if (tab === "results") await loadResults();
    if (tab === "builds") builds = (await get("/api/builds")).builds;
    if (tab === "inventory") inv = (await get("/api/inventory" + (invOnly ? "?only=" + encodeURIComponent(invOnly) : ""))).inventory;
    if (tab === "status") runs = (await get("/api/runs")).runs;
    if (tab === "run") lab = await get("/api/lab").catch((e) => ({ error: String(e.message || e) }));
  }
  async function mount() {
    token = await get("/api/token").then((d) => d.token).catch(() => "");
    tree = (await get("/api/tree").catch(() => ({ tree: [] }))).tree;
    await loadTab();
    window.addEventListener("hashchange", () => {
      const t = tabFromHash();
      if (t !== tab) { tab = t; loadTab(); snapContentTop(); }
    });
    // Live count over server-sent events (the server's /events ticks
    // the row count plus the running command; the page never
    // re-fetches tables for this).
    const es = new EventSource(API + "/events");
    es.onmessage = (e) => {
      const m = JSON.parse(e.data);
      running = m.run;
      pill = m.run
        ? `${m.run.display} (since ${m.run.started.slice(11, 16)})`
        : `live · ${m.c} rows · ${m.t.slice(11, 19)}`;
    };
  }
  mount();

  $: byHost = (() => {
    const g = {};
    for (const r of tree) {
      const h = r.host || "(local)";
      (g[h] = g[h] || []).push(r);
    }
    return Object.keys(g).sort().map((h) => [h, g[h]]);
  })();
  $: readyCount = inv.filter((r) => r.state === "ready").length;

  async function doPreview() {
    const p = new URLSearchParams({ command, only });
    if (keep) p.set("keep", "1");
    if (force) p.set("force", "1");
    if (debug) p.set("debug", "1");
    const r = await fetch(`${API}/api/preview?${p}`);
    preview = await r.json();
    runMsg = null;
  }
  async function postAction(path, fields) {
    const r = await fetch(API + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, ...fields }),
    });
    return r.json();
  }
  // Start runs the previewed command as the server's child; its output
  // goes to the lab log like any run's. A second start while one runs
  // is refused naming what's running (single writer).
  async function doStart() {
    runMsg = null;
    const r = await postAction("/api/start", { command, only, keep, force, debug });
    runMsg = r.started ? "started " + r.started : r.error;
  }
  async function doStop(force) {
    runMsg = null;
    const r = await postAction("/api/stop", force ? { force: true } : {});
    runMsg = r.msg || r.error;
  }
  // After a tree pick or tab switch the content may be scrolled
  // anywhere; bring it back to the top (each pane keeps its own scroll).
  function snapContentTop() {
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }
  function pick(h, ed) {
    kind = ""; host = h; edition = ed; show("results");
  }
  function refilter() { loadTab(); }
</script>

<header class="top"><span class="logo">wgh-admin</span><span class="sp"></span><span class:pill={true} class:live={pill !== "idle"}>{pill}</span></header>
<div class="tabbar"><span class="tablabel" title="The lane tree on the left">Library</span><div class="tabbuttons">{#each TABS as t (t)}<button class:on={tab === t} on:click={() => show(t)}>{t[0].toUpperCase() + t.slice(1)}</button>{/each}</div></div>
<div class="main">
  <aside class="tree">
    {#each byHost as [h, rows] (h)}
      <div class="host">{h}</div>
      <ul>{#each rows as r (r.host + "/" + r.edition)}<li><a on:click={() => pick(r.host, r.edition)}>{r.edition} ({r.n})</a></li>{/each}</ul>
    {/each}
  </aside>
  <div class="content">
    {#if tab === "results"}
      <h2>Results</h2>
      {#if seriesErr}<div class="refused">{seriesErr}</div>{/if}
      <form class="filters" on:submit|preventDefault={refilter}>
        <label>Kind <input size="6" bind:value={kind} on:input={refilter} /></label>
        <label>Host <input size="10" bind:value={host} on:input={refilter} /></label>
        <label>Edition <input size="16" bind:value={edition} on:input={refilter} /></label>
      </form>
      <table><thead><tr><th>Kind</th><th>Test</th><th>Host</th><th>Edition</th><th>Rows</th><th>Pass</th><th>Fail</th><th>Last</th></tr></thead>
      <tbody>{#each series as s (s.kind + "/" + s.test + "/" + s.host + "/" + s.edition)}<tr><td>{s.kind}</td><td>{s.test}</td><td>{s.host}</td><td>{s.edition}</td><td class="num">{s.n}</td><td class="num">{s.passes}</td><td class="num">{s.fails}</td><td>{s.last_time}</td></tr>{/each}</tbody></table>
    {:else if tab === "builds"}
      <h2>Builds</h2>
      <table><thead><tr><th>Host</th><th>Edition</th><th>Arch</th><th>Result</th><th>Made</th><th class="num">Secs</th><th>Time</th></tr></thead>
      <tbody>{#each builds as b (b.host + "/" + b.edition + "/" + b.time)}<tr><td>{b.host}</td><td>{b.edition}</td><td>{b.arch}</td><td>{b.result}</td><td>{b.made}</td><td class="num">{b.seconds}</td><td>{b.time}</td></tr>{/each}</tbody></table>
    {:else if tab === "inventory"}
      <h2>Inventory</h2>
      <form class="filters" on:submit|preventDefault={loadTab}>
        <label>Filter: <input size="24" bind:value={invOnly} on:input={loadTab} placeholder="alma server" /></label>
      </form>
      <p>{readyCount} of {inv.length} base images are ready.</p>
      <table><thead><tr><th>Edition</th><th>Lane</th><th>OS</th><th>Arch</th><th>State</th><th>Made</th><th>Tested</th><th>Install</th><th>Size</th><th>PID</th></tr></thead>
      <tbody>{#each inv as r (r.lane + "/" + r.edition)}<tr><td>{r.edition}</td><td>{r.lane}</td><td>{r.os}</td><td>{r.arch}</td><td>{r.state}</td><td>{r.made}</td><td>{r.tested}</td><td>{r.install}</td><td class="num">{r.size}</td><td class="num">{r.pid || "-"}</td></tr>{/each}</tbody></table>
    {:else if tab === "run"}
      <h2>Run</h2>
      <form class="filters" on:submit|preventDefault={doPreview}>
        <label>Command <select bind:value={command}>{#each ["build", "run", "check", "connect", "smoke", "lifecycle"] as c (c)}<option>{c}</option>{/each}</select></label>
        <label>-only <input size="24" bind:value={only} placeholder="debian-13-*" /></label>
        <label><input type="checkbox" bind:checked={keep} /> -keep</label>
        <label><input type="checkbox" bind:checked={force} /> -force</label>
        <button class="action" type="submit">Preview</button>
        <button class="action" type="button" on:click={doStart} disabled={!token} title={running ? "a run is already under way — the server will refuse" : "start this command"}>Start</button>
      </form>
      {#if running}<p>Running: <strong>{running.display}</strong> — <button type="button" on:click={() => doStop(false)}>Stop</button> <button type="button" on:click={() => doStop(true)}>Stop now</button></p>{/if}
      {#if runMsg}<p>{runMsg}</p>{/if}
      {#if preview}{#if preview.error}<h3>Refused</h3><pre>{preview.error}</pre>{:else}<h3>{preview.command}</h3><pre>{preview.output}</pre>{/if}{/if}
      <h2>Lab list</h2>
      {#if lab?.error}<p>{lab.error}</p>
      {:else if lab?.rows}
        <p>{lab.rows.filter((r) => r.state === "ready").length} of {lab.rows.length} base images are ready.</p>
        <table><thead><tr><th>Edition</th><th>OS</th><th>Arch</th><th>State</th><th>Made</th><th>Tested</th><th>Install</th><th>Size</th><th>PID</th></tr></thead>
        <tbody>{#each lab.rows as r (r.os + "/" + r.edition)}<tr><td>{r.edition}</td><td>{r.os}</td><td>{r.arch}</td><td>{r.state}</td><td>{r.made}</td><td>{r.tested}</td><td>{r.install}</td><td class="num">{r.size}</td><td class="num">{r.pid}</td></tr>{/each}</tbody></table>
      {:else}<p>Loading…</p>{/if}
    {:else if tab === "status"}
      <h2>Status: recent runs</h2>
      <table><thead><tr><th>ID</th><th>Kind</th><th>Started</th><th>Command</th><th>Dir</th></tr></thead>
      <tbody>{#each runs as r (r.id)}<tr><td class="num">{r.id}</td><td>{r.kind}</td><td>{r.started}</td><td>{r.command}</td><td>{r.dir}</td></tr>{/each}</tbody></table>
    {/if}
  </div>
</div>
