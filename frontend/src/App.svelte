<script>
  import { STAGES, TABS, routeFromHash, get, postAction, ensureToken, watchEvents, fmtSize } from "./api.js";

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
  let pill = "idle";
  let running = null;

  // Change-tab forms.
  let addEdition = "", addHost = "mac", addArch = "arm64", addImage = "", addSums = "";
  let delLane = "", delEdition = "", delPurge = false;
  let preview = null;
  let planMsg = null;

  const tabs = () => TABS[stage] || [];
  const planCount = () => plan ? plan.lanes.reduce((n, l) => n + l.editions.length, 0) : "";

  async function loadStage() {
    if (stage === "plan") {
      planErr = "";
      try {
        const d = await get("/api/plan");
        if (d.error) { plan = null; planErr = d.error; }
        else plan = d.plan;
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
  }

  function pickedImage(edition, arch) {
    return item.length === 2 && item[0] === edition && item[1] === arch;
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

  function mount() {
    ensureToken();
    if (!location.hash) location.hash = "#/plan/members";
    else applyRoute();
    window.addEventListener("hashchange", applyRoute);
    watchEvents((m) => {
      running = m.run;
      pill = m.run
        ? `${m.run.display} (since ${m.run.started.slice(11, 16)})`
        : `live · ${m.c} rows · ${m.t.slice(11, 19)}`;
    });
  }
  mount();

  function picked(lane, edition) {
    return item.length === 2 && item[0] === lane && item[1] === edition;
  }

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

  function laneByName(name) {
    return (plan?.lanes || []).find((l) => l.lane === name);
  }
</script>

<header class="top"><span class="logo">wgh-admin</span><span class="sp"></span><span class:pill={true} class:live={pill !== "idle"}>{pill}</span></header>
<div class="main">
  <ul class="stages">
    {#each STAGES as s (s)}
      <li><a class:on={stage === s} on:click={() => show(s, (TABS[s] || [])[0])}><span>{s[0].toUpperCase() + s.slice(1)}</span><span class="n">{s === "plan" ? planCount() : s === "images" && images ? images.length : ""}</span></a></li>
    {/each}
  </ul>
  <div class="content">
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
            <tbody>{#each l.editions as e (e.edition)}<tr class:picked={picked(l.lane, e.edition)}><td>{e.edition}</td><td>{e.built ? "yes" : "no"}</td><td class:missing={!e.built}>{e.state}</td><td><button type="button" on:click={() => show("plan", "members", [l.lane, e.edition])}>select</button> <button type="button" on:click={() => startDelete(l.lane, e.edition)}>delete…</button></td></tr>{/each}</tbody></table>
          {/each}
          {#if plan.orphans.length}
            <h3>Orphans <span class="future">built, not in the plan</span></h3>
            <table><thead><tr><th>Lane</th><th>Edition</th><th>State</th></tr></thead>
            <tbody>{#each plan.orphans as o (o.lane + "/" + o.edition)}<tr><td>{o.lane}</td><td>{o.edition}</td><td>{o.state}</td></tr>{/each}</tbody></table>
          {/if}
          {#if item.length === 2}
            {@const l = laneByName(item[0])}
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
        <form class="filters" on:submit|preventDefault={() => doPreview({ action: "delete", edition: delEdition, host: delLane, arch: (laneByName(delLane) || {}).arch || "arm64", purge: delPurge })}>
          <label>Edition <input size="18" bind:value={delEdition} /></label>
          <label>Lane <select bind:value={delLane}><option value="">—</option><option>mac</option><option>hv1</option><option>pc</option></select></label>
          <label><input type="checkbox" bind:checked={delPurge} /> -purge (remove the built base too)</label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={() => doStart({ action: "delete", edition: delEdition, host: delLane, arch: (laneByName(delLane) || {}).arch || "arm64", purge: delPurge })}>Start</button>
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
          <tbody>{#each images as i (i.edition + "/" + i.arch)}<tr class:picked={pickedImage(i.edition, i.arch)}><td>{i.edition}</td><td>{i.arch}</td><td>{i.usedBy.join(", ") || "—"}</td><td class:missing={!i.cached}>{i.cached ? "yes" : "no"}</td><td class="num">{i.cached ? fmtSize(i.size) : "—"}</td><td><button type="button" on:click={() => show("images", "pins", [i.edition, i.arch])}>select</button> <button type="button" on:click={() => doVerify(i.edition, i.arch)}>verify</button> {#if i.inCache && i.cached}<button type="button" on:click={() => doPurge(i.edition, i.arch)}>purge</button>{/if}</td></tr>{/each}</tbody></table>
          {#if item.length === 2}
            {@const sel = (images || []).find((x) => x.edition === item[0] && x.arch === item[1])}
            {#if sel}<p>Selected: <strong>{sel.edition} {sel.arch}</strong> — {sel.image} · sums: {sel.sums} · {sel.inCache ? "cache file" : "hand-fetched file"}: {sel.file || "—"}</p>{/if}
          {/if}
          {#if verifyRes}{#if verifyRes.error}<p class="refused">{verifyRes.error}</p>{:else}<p>Verified <strong>{verifyRes.file}</strong> ({fmtSize(verifyRes.size)}): sha256 {verifyRes.sha256.slice(0, 16)}… — {#if verifyRes.match === null}{verifyRes.note}{:else if verifyRes.match}MATCH{:else}<span class="missing">MISMATCH</span>{/if}</p>{/if}{/if}
          {#if imagesMsg}<p>{imagesMsg}</p>{/if}
        {/if}
      {:else if tab === "fetch"}
        <h3>Copy a builder host's media cache here</h3>
        <form class="filters" on:submit|preventDefault={doFetchPreview}>
          <label>Host <select bind:value={fetchHost}><option>hv1</option><option>pc</option><option>mac</option></select></label>
          <button class="action" type="submit">Preview</button>
          <button class="action" type="button" on:click={doFetchStart}>Start</button>
        </form>
        {#if fetchPreview}{#if fetchPreview.error}<p class="refused">{fetchPreview.error}</p>{:else}<h3>Preview</h3><pre class="command">{fetchPreview.command}</pre>{/if}{/if}
        {#if imagesMsg}<p>{imagesMsg}</p>{/if}
        {#if running}<p>Running: <strong>{running.display}</strong> — a second start will be refused until it ends.</p>{/if}
      {/if}
    {:else}
      <h2>{stage[0].toUpperCase() + stage.slice(1)}</h2>
      <p class="future">Not built yet — this stage arrives in its own unit.</p>
    {/if}
  </div>
</div>
