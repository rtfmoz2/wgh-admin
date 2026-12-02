package main

import (
	"fmt"
	"html/template"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// serveviews: the pages serve renders. Server-side HTML first (readable
// with JS off); app.js adds sorting and the live socket. The look
// follows the Proxmox dark theme: panel #262626 on #1a1a1a, blue
// #0060a4 for selection and primary actions, warn and crit reserved
// for held and failed.

// esc quotes text for HTML.
func esc(s string) string { return template.HTMLEscapeString(s) }

// treeHTML: lab and its hosts, each host's editions nested under it and
// collapsed until that host is selected. Edition dots reuse baseState
// (local disk reads, no network); hosts show held (amber) or nothing
// (liveness is the Status tab's job, like the shell's status).
func (s *serve) treeHTML(selHost, selEd string) string {
	byHost := map[string][]baseJob{}
	var order []string
	for _, be := range allBases(s.plan) {
		h := macHostName(s.plan)
		if be.host != nil {
			h = be.host.Name
		}
		if _, ok := byHost[h]; !ok {
			order = append(order, h)
		}
		byHost[h] = append(byHost[h], be)
	}
	if selHost == "" && selEd != "" {
		for h, bes := range byHost {
			for _, be := range bes {
				if be.edition == selEd {
					selHost = h
				}
			}
		}
	}
	for _, h := range s.plan.hostNames() {
		found := false
		for _, o := range order {
			if o == h {
				found = true
			}
		}
		if !found {
			order = append(order, h)
		}
	}
	edRow := func(h string, be baseJob) string {
		aria := ""
		if be.edition == selEd {
			aria = ` aria-selected="true"`
		}
		return fmt.Sprintf(`<li role="treeitem"%s><span class="spacer"></span><a href="/results?edition=%s&amp;host=%s" tabindex="-1">%s</a></li>`,
			aria, esc(be.edition), esc(h), esc(be.edition))
	}
	// The whole list ships in the page: every host's editions are
	// rendered, collapsed until opened, so drilling down never waits
	// on the server. The chevron opens in browser memory; the name
	// loads the host. Rows follow the WAI-ARIA tree pattern: one tab
	// stop, arrows move, Right opens, Left closes, Enter selects.
	var b strings.Builder
	b.WriteString(`<ul role="tree" aria-label="Lab">`)
	// With no selection the first row takes the tree's one tab stop.
	needTab := selHost == ""
	for _, h := range order {
		open := h == selHost
		exp, hide := "false", " hidden"
		if open {
			exp, hide = "true", ""
		}
		aria := fmt.Sprintf(` aria-expanded="%s"`, exp)
		tab := ` tabindex="-1"`
		if h == selHost {
			aria += ` aria-selected="true"`
			tab = ` tabindex="0"`
			needTab = false
		} else if needTab {
			tab = ` tabindex="0"`
			needTab = false
		}
		fmt.Fprintf(&b, `<li role="treeitem"%s%s><button class="twisty" tabindex="-1" aria-label="%s editions">%s</button><span class="lbl">%s</span>`,
			aria, tab, esc(expLabel(open, h)), chev(open), esc(h))
		fmt.Fprintf(&b, `<ul role="group" class="kids"%s>`, hide)
		for _, be := range byHost[h] {
			b.WriteString(edRow(h, be))
		}
		b.WriteString("</ul></li>")
	}
	b.WriteString("</ul>")
	return b.String()
}

// expLabel names a chevron's action for its aria-label.
func expLabel(open bool, h string) string {
	if open {
		return "Collapse " + h
	}
	return "Expand " + h
}

// chev is the disclosure chevron; CSS rotates it open. No transition,
// so it stays instant under prefers-reduced-motion.
func chev(open bool) string {
	if open {
		return `<svg class="chev open" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3l3 3 3-3"/></svg>`
	}
	return `<svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3l3 3 3-3"/></svg>`
}

// treeSel: the tree's selection from the request: ?sel=host:NAME, or
// the Results filters ?host= / ?edition=.
func treeSel(r *http.Request) (host, ed string) {
	if strings.HasPrefix(r.URL.Query().Get("sel"), "host:") {
		host = strings.TrimPrefix(r.URL.Query().Get("sel"), "host:")
	}
	if h := r.URL.Query().Get("host"); h != "" {
		host = h
	}
	ed = r.URL.Query().Get("edition")
	return host, ed
}

// chrome wraps a page: header, tree, tab bar, pill.
func (s *serve) chrome(tab string, r *http.Request, pill string, body string) string {
	pillCls := "pill"
	if pill != "idle" {
		pillCls = "pill run"
	}
	tabs := []struct{ path, name string }{{"/selection", "Selection"}, {"/", "Run"}, {"/status", "Status"}, {"/builds", "Builds"}, {"/results", "Results"}}
	var bar strings.Builder
	for _, t := range tabs {
		var cls []string
		if t.name == tab {
			cls = append(cls, "on")
		}
		if t.name == "Selection" {
			cls = append(cls, "sep")
		}
		attr := ""
		if len(cls) > 0 {
			attr = ` class="` + strings.Join(cls, " ") + `"`
		}
		fmt.Fprintf(&bar, `<a href="%s"%s>%s</a>`, t.path, attr, t.name)
	}
	selHost, selEd := treeSel(r)
	return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>wgh-lab serve</title>` +
		`<link rel="stylesheet" href="/style.css"></head><body>` +
		`<header class="top"><span class="logo">wgh-lab <span>serve</span></span><span class="sp"></span>` +
		`<span class="` + pillCls + `" id="running">` + esc(pill) + `</span></header>` +
		`<div class="tabbar" role="navigation">` + bar.String() + `</div>` +
		`<div class="main"><aside class="tree">` + s.treeHTML(selHost, selEd) + `</aside>` +
		`<div class="content"><div class="pane">` + body + `</div></div></div>` +
		`<script src="/app.js"></script></body></html>`
}

// pillText: the header pill and /api/state share it.
func (s *serve) pillText() string {
	if r := s.runningState(); r != nil {
		return r.display + " (since " + r.started.Format("15:04") + ")"
	}
	return "idle"
}

// serveFormFrom reads the Run form (GET query or POST body).
func serveFormFrom(r *http.Request) serveForm {
	r.ParseForm()
	max := 0
	if v := r.FormValue("max"); v != "" {
		max, _ = strconv.Atoi(v)
	}
	return serveForm{
		command: r.FormValue("command"),
		only:    r.FormValue("only"),
		keep:    r.FormValue("keep") != "",
		reboot:  r.FormValue("reboot") != "",
		force:   r.FormValue("force") != "",
		debug:   r.FormValue("debug") != "",
		max:     max,
		timeout: r.FormValue("timeout"),
	}
}

// handleRun: the Run tab. GET shows the form (plus a preview when the
// query names a command); the form's Start button POSTs to /api/start.
func (s *serve) handleRun(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	s.runPage(w, r, serveFormFrom(r), http.StatusOK, r.URL.Query().Get("msg"))
}

// runFormHTML: command radios, target ticks, flags. Ticks become -only.
func runFormHTML(token string, f serveForm) string {
	cmds := []string{"build", "run", "check", "connect", "smoke", "lifecycle"}
	var b strings.Builder
	b.WriteString(`<form method="GET" action="/"><fieldset class="cmds"><legend>Command</legend>`)
	for _, c := range cmds {
		checked := ""
		if (f.command == "" && c == "run") || f.command == c {
			checked = " checked"
		}
		fmt.Fprintf(&b, `<label><input type="radio" name="command" value="%s"%s> %s</label>`, c, checked, c)
	}
	b.WriteString(`</fieldset><fieldset><legend>What to run on</legend>`)
	fmt.Fprintf(&b, `<label>-only <input type="text" name="only" size="40" value="%s" placeholder="debian-13-*,alma-9-cloud"></label>`, esc(f.only))
	b.WriteString(` <small>editions, kinds and hosts, comma-separated, as the shell takes</small>`)
	b.WriteString(`</fieldset><fieldset><legend>Flags</legend>`)
	for _, fl := range []struct{ name, text string }{
		{"keep", "-keep <small>don't destroy the machines</small>"},
		{"reboot", "-reboot"},
		{"force", "-force <small>run every machine, even ones whose suites passed</small>"},
		{"debug", "-debug <small>build only</small>"},
	} {
		checked := ""
		switch fl.name {
		case "keep":
			if f.keep {
				checked = " checked"
			}
		case "reboot":
			if f.reboot {
				checked = " checked"
			}
		case "force":
			if f.force {
				checked = " checked"
			}
		case "debug":
			if f.debug {
				checked = " checked"
			}
		}
		fmt.Fprintf(&b, `<label><input type="checkbox" name="%s"%s> %s</label>`, fl.name, checked, fl.text)
	}
	b.WriteString(`<label>-max <input type="text" name="max" size="3" placeholder="3"></label>`)
	b.WriteString(`<label>-timeout <input type="text" name="timeout" size="6" placeholder="3h"></label>`)
	fmt.Fprintf(&b, `</fieldset><input type="hidden" name="token" value="%s">`, esc(token))
	b.WriteString(`<p><button class="primary" type="submit">Preview</button> `)
	b.WriteString(`<button type="submit" formaction="/api/start" formmethod="POST">Start</button></p></form>`)
	return b.String()
}

// previewHTML: the exact command and its -dry-run output (or why it's
// refused). Starting is the form's own Start button, which POSTs the
// same fields to /api/start with the token.
func previewHTML(display, preview, refused, token string) string {
	if display == "" && refused == "" {
		return ""
	}
	var b strings.Builder
	b.WriteString("<h3>Will run</h3>")
	if refused != "" {
		fmt.Fprintf(&b, `<div class="refused"><strong>Refused</strong> — %s</div>`, esc(refused))
		return b.String()
	}
	fmt.Fprintf(&b, `<pre class="preview"><span class="cmd">%s</span>`+"\n"+`%s</pre>`, esc(display), esc(preview))
	b.WriteString(`<form method="POST" action="/api/stop" style="display:inline">`)
	fmt.Fprintf(&b, `<input type="hidden" name="token" value="%s">`, esc(token))
	b.WriteString(`<button type="submit">Stop</button> <button type="submit" name="force" value="1">Stop now</button></form>`)
	return b.String()
}

// building is one base image with a live build behind it.
type building struct {
	edition, host string
	pid           int
}

// buildingNow: the bases with a live build (a PID in their lock), the
// only builds actually doing something. Empty means idle.
func buildingNow(p *Plan) []building {
	var out []building
	for _, be := range allBases(p) {
		st := baseState(be.edition, be.arch())
		if st.pid <= 0 {
			continue
		}
		host := macHostName(p)
		if be.host != nil {
			host = be.host.Name
		}
		out = append(out, building{edition: be.edition, host: host, pid: st.pid})
	}
	return out
}

// handleBuilds: every base image — ready, missing or failed, when made
// and its size — from the same list the shell prints.
func (s *serve) handleBuilds(w http.ResponseWriter, r *http.Request) {
	var lb strings.Builder
	list(s.plan, &lb)
	body := "<h3>Base images</h3><pre class=\"preview\">" + esc(lb.String()) + "</pre>"
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, s.chrome("Builds", r, s.pillText(), body))
}

// handleStatus: hosts, what is building, and the running command. The
// page renders at once from local reads; host liveness fills in behind
// it from /api/hosts, so a down host can't stall the page.
func (s *serve) handleStatus(w http.ResponseWriter, r *http.Request) {
	var sb strings.Builder
	for _, h := range s.plan.hostNames() {
		if holder := hostHolder(h); holder != "" {
			fmt.Fprintf(&sb, "%-8s held by %s\n", h, holder)
		}
	}
	byHost := map[string][]building{}
	for _, b := range buildingNow(s.plan) {
		byHost[b.host] = append(byHost[b.host], b)
	}
	var body strings.Builder
	body.WriteString("<h3>Platforms</h3>")
	body.WriteString(`<table class="grid"><tr><th>Platform</th><th>Building</th></tr>`)
	for _, h := range s.plan.hostNames() {
		state := "idle"
		if bs := byHost[h]; len(bs) > 0 {
			var parts []string
			for _, b := range bs {
				parts = append(parts, fmt.Sprintf("%s, pid %d", b.edition, b.pid))
			}
			state = strings.Join(parts, ", ")
		}
		fmt.Fprintf(&body, `<tr><td>%s</td><td>%s</td></tr>`, esc(h), esc(state))
	}
	body.WriteString(`</table>`)
	runs := recentRuns(5)
	if len(runs) > 0 {
		body.WriteString("<h3>Recent runs</h3><ul class=\"runs\">")
		for _, d := range runs {
			fmt.Fprintf(&body, `<li><a href="/report?dir=%s">%s</a></li>`, esc(d), esc(d))
		}
		body.WriteString("</ul>")
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, s.chrome("Status", r, s.pillText(), body.String()))
}

// baseHost names the host a base belongs to (this Mac's when it has none).
func baseHost(p *Plan, be baseJob) string {
	if be.host != nil {
		return be.host.Name
	}
	return macHostName(p)
}

// handleSelection: what the tree has selected. A host shows its
// editions with their states; an edition shows its own detail; with
// nothing selected it says to pick from the tree.
func (s *serve) handleSelection(w http.ResponseWriter, r *http.Request) {
	host, ed := treeSel(r)
	var body strings.Builder
	if ed != "" {
		var found *baseJob
		for _, be := range allBases(s.plan) {
			if be.edition == ed && (host == "" || baseHost(s.plan, be) == host) {
				be := be
				found = &be
				break
			}
		}
		if found == nil {
			body.WriteString(`<div class="refused"><strong>Refused</strong> — ` + esc(ed) + ` is not in the plan</div>`)
		} else {
			st := baseState(found.edition, found.arch())
			h := baseHost(s.plan, *found)
			body.WriteString(`<h3>` + esc(ed) + `</h3>`)
			body.WriteString(`<table class="grid"><tr><th>Edition</th><th>Host</th><th>State</th><th>Made</th><th class="num">Size</th></tr>`)
			fmt.Fprintf(&body, `<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td class="num">%s</td></tr>`,
				esc(ed), esc(h), esc(st.state), esc(orDash(st.made)), esc(orDash(st.size)))
			body.WriteString(`</table>`)
			fmt.Fprintf(&body, `<p><a href="/results?edition=%s&amp;host=%s">Results for this edition</a></p>`,
				esc(ed), esc(h))
		}
	} else if host != "" {
		body.WriteString(`<h3>` + esc(host) + `</h3>`)
		body.WriteString(`<table class="grid"><tr><th>Edition</th><th>State</th><th>Made</th><th class="num">Size</th></tr>`)
		n := 0
		for _, be := range allBases(s.plan) {
			if baseHost(s.plan, be) != host {
				continue
			}
			st := baseState(be.edition, be.arch())
			fmt.Fprintf(&body, `<tr><td>%s</td><td>%s</td><td>%s</td><td class="num">%s</td></tr>`,
				esc(be.edition), esc(st.state), esc(orDash(st.made)), esc(orDash(st.size)))
			n++
		}
		if n == 0 {
			body.WriteString(`<p>no editions on this host</p>`)
		} else {
			body.WriteString(`</table>`)
		}
	} else {
		body.WriteString("<p>Nothing selected — pick a host or an edition in the tree.</p>")
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, s.chrome("Selection", r, s.pillText(), body.String()))
}

// resultsFilter is what the Results tab narrows by.
type resultsFilter struct {
	since, id, host, edition, kind string
	candidates                     bool
}

func resultsFilterFrom(r *http.Request) resultsFilter {
	q := r.URL.Query()
	return resultsFilter{
		since: q.Get("since"), id: q.Get("id"), host: q.Get("host"),
		edition: q.Get("edition"), kind: q.Get("kind"),
		candidates: q.Get("candidates") != "",
	}
}

// seriesTable renders test or build series with the same columns as
// wgh-lab results, sortable client-side.
func seriesTable(id string, rows []seriesSummary) string {
	var b strings.Builder
	fmt.Fprintf(&b, `<table class="grid" id="%s"><tr><th><button>ID</button></th><th>Test</th><th>Host</th><th>Edition</th><th class="num"><button>Passes</button></th><th class="num">Fails</th><th class="num">Streak</th><th>Last fail</th></tr>`, id)
	for _, row := range rows {
		lf := row.LastFail
		if lf == "" {
			lf = "—"
		}
		fmt.Fprintf(&b, `<tr><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td class="num">%d</td><td class="num">%d</td><td class="num">%d</td><td>%s</td></tr>`,
			esc(row.Test), esc(orDash(row.Name)), esc(orDash(row.Host)), esc(orDash(row.Edition)),
			row.Passes, row.Fails, row.Streak, esc(lf))
	}
	b.WriteString(`</table><p>` + strconv.Itoa(len(rows)) + ` series</p>`)
	return b.String()
}

// handleResults: test series and builds from the results database
// (read-only, one package serves the shell and the page), plus the
// 100-passes view. Builds live in their own table, so they get their
// own table on the page — never mixed into the test series.
func (s *serve) handleResults(w http.ResponseWriter, r *http.Request) {
	f := resultsFilterFrom(r)
	var since time.Time
	if f.since != "" {
		t, err := time.ParseInLocation("2006-01-02", f.since, time.Local)
		if err != nil {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			fmt.Fprint(w, s.chrome("Results", r, s.pillText(),
				`<div class="refused"><strong>Refused</strong> — -since takes a date like 2006-01-02</div>`))
			return
		}
		since = t
	}
	var body strings.Builder
	if _, err := os.Stat(resultsPath()); os.IsNotExist(err) {
		body.WriteString("<p>no results yet (no database)</p>")
	} else {
		store, err := openResults(resultsPath(), true)
		if err != nil {
			body.WriteString(`<div class="refused"><strong>Refused</strong> — ` + esc(err.Error()) + `</div>`)
		} else {
			defer store.Close()
			rows, err := store.summaries(since, f.id, f.host, f.edition, f.kind, f.candidates)
			if err != nil {
				body.WriteString(`<div class="refused"><strong>Refused</strong> — ` + esc(err.Error()) + `</div>`)
			} else {
				var tests, builds []seriesSummary
				for _, row := range rows {
					if row.Kind == "build" {
						builds = append(builds, row)
					} else {
						tests = append(tests, row)
					}
				}
				body.WriteString(resultsToolbarHTML(f))
				if f.kind != "build" {
					body.WriteString("<h3>Test series</h3>")
					body.WriteString(seriesTable("series", tests))
				}
				if f.kind == "" || f.kind == "build" {
					if len(builds) > 0 {
						body.WriteString("<h3>Builds</h3>")
						body.WriteString(seriesTable("builds", builds))
					} else if f.kind == "build" {
						body.WriteString("<p>no builds match</p>")
					}
				}
			}
		}
	}
	runs := recentRuns(5)
	if len(runs) > 0 {
		body.WriteString("<h3>Recent runs</h3><ul class=\"runs\">")
		for _, d := range runs {
			fmt.Fprintf(&body, `<li><a href="/report?dir=%s">%s</a> <span class="meta">report.md</span></li>`, esc(d), esc(d))
		}
		body.WriteString("</ul>")
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, s.chrome("Results", r, s.pillText(), body.String()))
}

// resultsToolbarHTML: the All/candidates toggle and the filters.
func resultsToolbarHTML(f resultsFilter) string {
	var b strings.Builder
	b.WriteString(`<form method="GET" action="/results"><div class="toolbar">`)
	allCls, candCls := "", ""
	if f.candidates {
		candCls = ` class="on"`
	} else {
		allCls = ` class="on"`
	}
	fmt.Fprintf(&b, `<button type="submit" name="candidates" value=""%s>All series</button>`, allCls)
	fmt.Fprintf(&b, `<button type="submit" name="candidates" value="1"%s>100 passes, no failure</button>`, candCls)
	fmt.Fprintf(&b, `<label>Host <input type="text" name="host" size="8" value="%s"></label>`, esc(f.host))
	fmt.Fprintf(&b, `<label>Edition <input type="text" name="edition" size="16" value="%s"></label>`, esc(f.edition))
	fmt.Fprintf(&b, `<label>Kind <input type="text" name="kind" size="6" value="%s"></label>`, esc(f.kind))
	fmt.Fprintf(&b, `<label>ID <input type="search" name="id" size="10" value="%s" placeholder="3.2.3*"></label>`, esc(f.id))
	fmt.Fprintf(&b, `<label>Since <input type="text" name="since" size="10" value="%s" placeholder="2006-01-02"></label>`, esc(f.since))
	b.WriteString(`<button class="primary" type="submit">Filter</button></div></form>`)
	return b.String()
}

// handleReport: one run's report.md.
func (s *serve) handleReport(w http.ResponseWriter, r *http.Request) {
	dir := r.URL.Query().Get("dir")
	if dir == "" || dir != filepath.Base(dir) || strings.HasPrefix(dir, ".") {
		http.Error(w, "which run? /report?dir=RUN-DIR", http.StatusBadRequest)
		return
	}
	b, err := os.ReadFile(filepath.Join(runsDir(), dir, "report.md"))
	if err != nil {
		http.Error(w, "no report for "+dir, http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprint(w, s.chrome("Status", r, s.pillText(),
		"<h3>"+esc(dir)+"</h3><pre class=\"preview\">"+esc(string(b))+"</pre>"))
}
