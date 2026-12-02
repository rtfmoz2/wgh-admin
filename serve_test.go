package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Serve tests (docs/specs/admin-web-page.md): the form builds exactly
// the expected command lines, refuses anything else, start runs the
// command, stop stops it, a POST without the token is refused, a second
// change while one runs is refused, results match wgh-lab results, and
// the server can't write the database.

// testServePlan: Suites named like the shell's, one edition.
func testServePlan() *Plan {
	return &Plan{
		Bases:  []string{"debian-13-server"},
		Suites: map[string]*Suite{"check": {}, "connect": {}, "smoke": {}, "lifecycle": {}},
	}
}

// testServe: a serve on a scratch cache with the token "test-token".
func testServe(t *testing.T, p *Plan) *serve {
	t.Helper()
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	if p == nil {
		p = testServePlan()
	}
	return &serve{plan: p, planFile: "plan.yaml", token: "test-token"}
}

func TestServeBuildArgs(t *testing.T) {
	p := testServePlan()
	for _, tc := range []struct {
		name  string
		form  serveForm
		child []string
		show  string
		fail  string
	}{
		{
			name:  "run with only and keep",
			form:  serveForm{command: "run", only: "debian-13-*", keep: true},
			child: []string{"-plan", "plan.yaml", "run", "-only", "debian-13-*", "-keep"},
			show:  "wgh-lab run -only 'debian-13-*' -keep",
		},
		{
			name:  "suite command",
			form:  serveForm{command: "connect", force: true},
			child: []string{"-plan", "plan.yaml", "connect", "-force"},
			show:  "wgh-lab connect -force",
		},
		{
			name:  "build flags",
			form:  serveForm{command: "build", debug: true, max: 2, timeout: "3h"},
			child: []string{"-plan", "plan.yaml", "bases", "-debug", "-max", "2", "-timeout", "3h"},
			show:  "wgh-lab build -debug -max 2 -timeout 3h",
		},
		{name: "unknown command", form: serveForm{command: "rm -rf"}, fail: `unknown command`},
		{name: "suite not in plan", form: serveForm{command: "gateway"}, fail: `unknown command`},
		{name: "keep is not a build flag", form: serveForm{command: "build", keep: true}, fail: `not -keep`},
		{name: "debug is not a run flag", form: serveForm{command: "run", debug: true}, fail: `build flags`},
		{name: "edition not in plan", form: serveForm{command: "run", only: "nope-99"}, fail: `not in the plan`},
		{name: "empty only entry", form: serveForm{command: "run", only: "debian-13-server,"}, fail: `empty -only`},
		{name: "bad max", form: serveForm{command: "build", max: -1}, fail: `-max runs at least one`},
		{name: "bad timeout", form: serveForm{command: "build", timeout: "soon"}, fail: `-timeout takes a duration`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			child, prev, show, err := serveBuildArgs(p, "plan.yaml", "", tc.form)
			if tc.fail != "" {
				if err == nil || !strings.Contains(err.Error(), tc.fail) {
					t.Fatalf("want refusal containing %q, got %v", tc.fail, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if fmt.Sprint(child) != fmt.Sprint(tc.child) {
				t.Errorf("child = %q, want %q", child, tc.child)
			}
			if show != tc.show {
				t.Errorf("display = %q, want %q", show, tc.show)
			}
			if fmt.Sprint(append(append([]string{}, tc.child...), "-dry-run")) != fmt.Sprint(prev) {
				t.Errorf("preview = %q, want child plus -dry-run", prev)
			}
		})
	}
}

// servePost POSTs a form to a handler with the test token unless told
// otherwise.
func servePost(t *testing.T, s *serve, h http.HandlerFunc, path string, form url.Values, token string) (int, string) {
	t.Helper()
	if token == "" {
		token = s.token
	}
	form.Set("token", token)
	r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(form.Encode()))
	r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	rec := httptest.NewRecorder()
	h(rec, r)
	return rec.Code, rec.Body.String()
}

func TestServeTokenRefused(t *testing.T) {
	s := testServe(t, nil)
	for _, tc := range []struct {
		name string
		h    http.HandlerFunc
		path string
	}{
		{"start", s.handleAPIStart, "/api/start"},
		{"stop", s.handleAPIStop, "/api/stop"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			code, body := servePost(t, s, tc.h, tc.path, url.Values{"command": {"run"}}, "wrong")
			if code != http.StatusForbidden {
				t.Errorf("code = %d, want 403", code)
			}
			if !strings.Contains(body, "bad token") {
				t.Errorf("body = %q, want the token refusal", body)
			}
		})
	}
}

func TestServeStartStop(t *testing.T) {
	t.Setenv("WGH_LAB_FAKE_RUNNER", "1")
	log := filepath.Join(t.TempDir(), "fake.log")
	t.Setenv("WGH_LAB_FAKE_LOG", log)
	t.Setenv("WGH_LAB_FAKE_SLEEP", "30")
	s := testServe(t, nil)

	code, _ := servePost(t, s, s.handleAPIStart, "/api/start", url.Values{"command": {"run"}}, "")
	if code != http.StatusSeeOther {
		t.Fatalf("start code = %d, want 303", code)
	}
	if r := s.runningState(); r == nil || !strings.HasPrefix(r.display, "wgh-lab run") {
		t.Fatalf("running = %+v, want the run", r)
	}
	if b, err := os.ReadFile(log); err != nil || !strings.Contains(string(b), "started -plan plan.yaml run") {
		t.Fatalf("fake log = %q, %v; want the child command", b, err)
	}

	code, body := servePost(t, s, s.handleAPIStart, "/api/start", url.Values{"command": {"check"}}, "")
	if code != http.StatusConflict {
		t.Fatalf("second start code = %d, want 409", code)
	}
	if !strings.Contains(body, "is running") {
		t.Errorf("second start body = %q, want it naming what's running", body)
	}

	code, _ = servePost(t, s, s.handleAPIStop, "/api/stop", url.Values{"force": {"1"}}, "")
	if code != http.StatusSeeOther {
		t.Fatalf("stop code = %d, want 303", code)
	}
	for i := 0; i < 100 && s.runningState() != nil; i++ {
		time.Sleep(50 * time.Millisecond)
	}
	if s.runningState() != nil {
		t.Fatal("stop left the command running")
	}
}

func TestServeResultsMatch(t *testing.T) {
	s := testServe(t, nil)
	mkdb := filepath.Join("testdata", "resultsdb", "v2.sql")
	if err := makeFixtureDB(resultsPath(), mkdb); err != nil {
		t.Fatal(err)
	}
	store, err := openResults(resultsPath(), true)
	if err != nil {
		t.Fatal(err)
	}
	want, err := store.summaries(time.Time{}, "", "", "", "", false)
	store.Close()
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodGet, "/results", nil)
	rec := httptest.NewRecorder()
	s.handleResults(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d", rec.Code)
	}
	for _, row := range want {
		if !strings.Contains(rec.Body.String(), row.Test) {
			t.Errorf("page lacks series %q", row.Test)
		}
	}
	r = httptest.NewRequest(http.MethodGet, "/results?candidates=1", nil)
	rec = httptest.NewRecorder()
	s.handleResults(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("candidates code = %d", rec.Code)
	}
	// 105 passes, no fail: a candidate (the fixtures have none).
	var recs []resultRec
	for i := 0; i < 105; i++ {
		recs = append(recs, resultRec{Time: time.Now(), Test: "3.2.3", Host: "mac", Edition: "debian-13-server", Result: "pass"})
	}
	seedResults(t, recs)
	store2, err := openResults(resultsPath(), true)
	if err != nil {
		t.Fatal(err)
	}
	cands, err := store2.summaries(time.Time{}, "", "", "", "", true)
	store2.Close()
	if err != nil {
		t.Fatal(err)
	}
	if len(cands) == 0 {
		t.Fatal("seeding failed; the candidates view would be untested")
	}
	r = httptest.NewRequest(http.MethodGet, "/results?candidates=1", nil)
	rec = httptest.NewRecorder()
	s.handleResults(rec, r)
	for _, row := range cands {
		if !strings.Contains(rec.Body.String(), row.Test) {
			t.Errorf("candidates page lacks %q", row.Test)
		}
	}
	for _, non := range []string{"TestFixtureOne", "alma-9-cloud"} {
		if strings.Contains(rec.Body.String(), non) {
			t.Errorf("candidates page lists non-candidate %q", non)
		}
	}
	// Builds have their own table, never mixed into the test series.
	r = httptest.NewRequest(http.MethodGet, "/results", nil)
	rec = httptest.NewRecorder()
	s.handleResults(rec, r)
	if !strings.Contains(rec.Body.String(), "<h3>Test series</h3>") ||
		!strings.Contains(rec.Body.String(), "<h3>Builds</h3>") {
		t.Errorf("results page doesn't split tests and builds:\n%s", rec.Body.String())
	}
	r = httptest.NewRequest(http.MethodGet, "/results?kind=build", nil)
	rec = httptest.NewRecorder()
	s.handleResults(rec, r)
	if !strings.Contains(rec.Body.String(), "<h3>Builds</h3>") ||
		strings.Contains(rec.Body.String(), "<h3>Test series</h3>") {
		t.Errorf("kind=build shows test series:\n%s", rec.Body.String())
	}
	r = httptest.NewRequest(http.MethodGet, "/results?kind=lab", nil)
	rec = httptest.NewRecorder()
	s.handleResults(rec, r)
	if !strings.Contains(rec.Body.String(), "<h3>Test series</h3>") ||
		strings.Contains(rec.Body.String(), "<h3>Builds</h3>") {
		t.Errorf("kind=lab shows builds:\n%s", rec.Body.String())
	}
}

func TestServeReadOnly(t *testing.T) {
	testServe(t, nil)
	mkdb := filepath.Join("testdata", "resultsdb", "v2.sql")
	if err := makeFixtureDB(resultsPath(), mkdb); err != nil {
		t.Fatal(err)
	}
	store, err := openResults(resultsPath(), true)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	if _, err := store.db.Exec(`INSERT INTO results(run, time, kind, test) VALUES('x', '2026-01-01', 'lab', 'x')`); err == nil {
		t.Error("write through the read-only open worked; the page must not change results")
	}
}

func TestServePagesRender(t *testing.T) {
	s := testServe(t, nil)
	mkdb := filepath.Join("testdata", "resultsdb", "v2.sql")
	if err := makeFixtureDB(resultsPath(), mkdb); err != nil {
		t.Fatal(err)
	}
	if r := httptest.NewRequest(http.MethodGet, "/", nil); true {
		rec := httptest.NewRecorder()
		s.handleRun(rec, r)
		if !strings.Contains(rec.Body.String(), `name="viewport"`) {
			t.Errorf("pages lack the viewport meta; the layout can't respond")
		}
		// The tab bar spans the page above the tree.
		if a, b := strings.Index(rec.Body.String(), "tabbar"), strings.Index(rec.Body.String(), "<aside"); a < 0 || b < 0 || a > b {
			t.Errorf("tab bar is not full-width above the tree")
		}
	}
	for _, path := range []string{"/", "/selection", "/status", "/builds", "/results", "/style.css", "/app.js", "/api/state"} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		switch {
		case path == "/":
			s.handleRun(rec, r)
		case path == "/selection":
			s.handleSelection(rec, r)
		case path == "/status":
			s.handleStatus(rec, r)
		case path == "/builds":
			s.handleBuilds(rec, r)
		case path == "/results":
			s.handleResults(rec, r)
		case path == "/style.css":
			serveStyle(rec, r)
		case path == "/app.js":
			serveAppJS(rec, r)
		case path == "/api/state":
			s.handleAPIState(rec, r)
		}
		if rec.Code != http.StatusOK {
			t.Errorf("GET %s code = %d", path, rec.Code)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/report?dir=..", nil)
	rec := httptest.NewRecorder()
	s.handleReport(rec, r)
	if rec.Code != http.StatusBadRequest {
		t.Errorf("report traversal code = %d, want 400", rec.Code)
	}
}

func TestServeTreeGroups(t *testing.T) {
	s := testServe(t, &Plan{
		Bases:  []string{"debian-13-server", "debian-13-desktop"},
		Suites: map[string]*Suite{"connect": {}},
	})
	// The whole list ships preloaded; drilling down opens in the
	// browser, so unselected groups render collapsed (hidden). Rows
	// follow the WAI-ARIA tree pattern: one tab stop, chevrons carry
	// the expand state, leaves have none.
	collapsed := s.treeHTML("", "")
	if !strings.Contains(collapsed, `role="tree"`) {
		t.Errorf("tree lacks the tree role:\n%s", collapsed)
	}
	if !strings.Contains(collapsed, `<span class="lbl">mac</span>`) {
		t.Errorf("tree lacks the host row:\n%s", collapsed)
	}
	// Host rows toggle in memory; only edition rows navigate.
	if strings.Contains(collapsed, `/status?sel=`) {
		t.Errorf("tree navigates off host rows:\n%s", collapsed)
	}
	if !strings.Contains(collapsed, "debian-13-server</a>") {
		t.Errorf("tree doesn't preload editions:\n%s", collapsed)
	}
	if !strings.Contains(collapsed, `<ul role="group" class="kids" hidden>`) {
		t.Errorf("tree doesn't collapse unselected hosts:\n%s", collapsed)
	}
	if !strings.Contains(collapsed, `aria-expanded="false"`) {
		t.Errorf("tree doesn't expose the collapsed state:\n%s", collapsed)
	}
	if strings.Count(collapsed, `tabindex="0"`) != 1 {
		t.Errorf("tree doesn't have one tab stop:\n%s", collapsed)
	}
	open := s.treeHTML("mac", "")
	if strings.Contains(open, `<ul role="group" class="kids" hidden>`) {
		t.Errorf("tree hides the selected host's editions:\n%s", open)
	}
	if !strings.Contains(open, `<button class="twisty"`) || !strings.Contains(open, `class="chev open"`) {
		t.Errorf("tree lacks the chevron:\n%s", open)
	}
	if strings.Contains(open, `aria-selected="true"><span class="spacer"></span>`) {
		t.Errorf("tree marks an edition selected with none chosen:\n%s", open)
	}
	ed := s.treeHTML("", "debian-13-server")
	if !strings.Contains(ed, `aria-selected="true"><span class="spacer"></span><a href="/results?edition=debian-13-server`) {
		t.Errorf("tree doesn't highlight the selected edition:\n%s", ed)
	}
}

func TestServeSelection(t *testing.T) {
	s := testServe(t, &Plan{
		Bases:  []string{"debian-13-server"},
		Suites: map[string]*Suite{"connect": {}},
	})
	get := func(target string) string {
		r := httptest.NewRequest(http.MethodGet, target, nil)
		rec := httptest.NewRecorder()
		s.handleSelection(rec, r)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s code = %d", target, rec.Code)
		}
		return rec.Body.String()
	}
	if body := get("/selection"); !strings.Contains(body, "Nothing selected") {
		t.Errorf("empty selection doesn't say to pick:\n%s", body)
	}
	if body := get("/selection?sel=host:mac"); !strings.Contains(body, "debian-13-server") {
		t.Errorf("host selection lacks its editions:\n%s", body)
	}
	if body := get("/selection?edition=debian-13-server&host=mac"); !strings.Contains(body, "Results for this edition") {
		t.Errorf("edition selection lacks detail:\n%s", body)
	}
	if body := get("/selection?edition=no-such-edition"); !strings.Contains(body, "is not in the plan") {
		t.Errorf("unknown edition not refused:\n%s", body)
	}
}

func TestServeStatusPlatforms(t *testing.T) {
	s := testServe(t, &Plan{Hosts: map[string]*Host{"mac": {}}})
	r := httptest.NewRequest(http.MethodGet, "/status", nil)
	rec := httptest.NewRecorder()
	s.handleStatus(rec, r)
	if rec.Code != http.StatusOK {
		t.Fatalf("code = %d", rec.Code)
	}
	body := rec.Body.String()
	if !strings.Contains(body, "<h3>Platforms</h3>") {
		t.Errorf("status has no platforms section:\n%s", body)
	}
	if !strings.Contains(body, ">idle<") {
		t.Errorf("idle platform not marked idle:\n%s", body)
	}
	if strings.Contains(body, "checking hosts") {
		t.Errorf("status still waits on host checks:\n%s", body)
	}
}

func TestServeLogTail(t *testing.T) {
	testServe(t, nil)
	if err := os.MkdirAll(filepath.Dir(labLog()), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(labLog(), []byte("1 one\n2 two\n3 three\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lines, off := readLogTail(0)
	if len(lines) != 3 || off == 0 {
		t.Fatalf("tail = %q, %d", lines, off)
	}
	if err := os.WriteFile(labLog(), []byte("1 one\n2 two\n3 three\n4 four\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lines, off = readLogTail(off)
	if len(lines) != 1 || lines[0] != "4 four" {
		t.Fatalf("follow = %q", lines)
	}
	if err := os.WriteFile(labLog(), []byte("fresh\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	lines, _ = readLogTail(off) // rotated or truncated: from the top
	if len(lines) != 1 || lines[0] != "fresh" {
		t.Fatalf("rotation = %q", lines)
	}
}
