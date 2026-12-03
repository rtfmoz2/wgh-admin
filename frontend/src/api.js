// Shared client for the stages UI: same-origin JSON, the startup
// token, stage/tab/item routing in the URL hash, and the live pill.
export const STAGES = ["plan", "images", "bases", "templates", "clones"];

// Tabs per stage. Only plan exists so far; later stages extend this
// (the shell renders whatever the active stage declares).
export const TABS = {
  plan: ["members", "settings", "change"],
  images: ["pins", "fetch"],
  bases: ["inventory", "results", "builds", "build"],
  templates: ["templates"],
  clones: ["machines", "launch", "runs"],
};

export function urlHost(u) {
  try {
    return new URL(u).hostname;
  } catch {
    return u;
  }
}

export function fmtSize(bytes) {
  if (bytes == null || bytes < 0) return "—";
  if (bytes < 1024) return bytes + " B";
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let n = bytes / 1024;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) { n /= 1024; u++; }
  return (n >= 100 ? Math.round(n) : n.toFixed(1)) + " " + units[u];
}

export function routeFromHash() {
  const parts = (location.hash || "").replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const stage = STAGES.includes(parts[0]) ? parts[0] : "plan";
  const tabs = TABS[stage] || [];
  const tab = tabs.includes(parts[1]) ? parts[1] : tabs[0];
  return { stage, tab, item: parts.slice(2).filter(Boolean) };
}

export async function get(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

let token = "";
export async function ensureToken() {
  if (!token) token = await get("/api/token").then((d) => d.token).catch(() => "");
  return token;
}

export async function postAction(path, fields) {
  await ensureToken();
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token, ...fields }),
  });
  return r.json();
}

export function theme() {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function setTheme(t) {
  document.documentElement.dataset.theme = t;
  try {
    localStorage.setItem("wgh-admin-theme", t);
  } catch {
    /* private mode: theme lasts the session */
  }
}

export function watchEvents(onmsg) {
  const es = new EventSource("/events");
  es.onmessage = (e) => {
    try {
      onmsg(JSON.parse(e.data));
    } catch {
      /* keep the last good state */
    }
  };
  return es;
}
