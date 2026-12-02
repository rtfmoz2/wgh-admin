package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// serve: wgh-lab serve [-listen ADDR]. A small web server on this Mac
// (Go's net/http, nothing else to install) with the Run, Status and
// Results tabs from docs/specs/admin-web-page.md. Everything it shows
// comes from what the lab already writes; the results database is
// opened read-only, and only the page's own allowlisted commands can
// start anything. Live updates go over /live; browser actions are
// plain POSTs carrying the token made at startup.

// serveRun is the one changing command serve started, if any.
type serveRun struct {
	display string
	cmd     *exec.Cmd
	started time.Time
	done    chan struct{}
}

// serve is one wgh-lab serve process's state.
type serve struct {
	plan     *Plan
	planFile string
	sources  string
	token    string
	mu       sync.Mutex
	running  *serveRun
	logOff   int64
	resKey   string
}

// serveCommand is wgh-lab serve: parse its flags and listen until
// interrupted. It returns the exit code.
func serveCommand(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), "Usage of serve: wgh-lab serve [-listen ADDR]\n  the lab's admin page (Run, Status, Results)\n")
	}
	listen := fs.String("listen", "127.0.0.1:8470", "listen on this address (local only by default)")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if fs.NArg() > 0 {
		fmt.Fprintf(os.Stderr, "wgh-lab serve takes no arguments: %s\n", strings.Join(fs.Args(), " "))
		return 2
	}
	token := make([]byte, 16)
	if _, err := rand.Read(token); err != nil {
		die(err)
	}
	s := &serve{
		planFile: planPath(),
		token:    hex.EncodeToString(token),
	}
	if sourcesFile != "" {
		s.sources = sourcesFile
	}
	plan, err := loadPlan(s.planFile)
	if err != nil {
		die(err)
	}
	s.plan = plan
	fmt.Printf("wgh-lab serve on http://%s/\n", *listen)
	if err := http.Serve(mustListen(*listen), s.mux()); err != nil {
		die(err)
	}
	return 0
}

// mux routes the pages, assets, actions and the live socket.
func (s *serve) mux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleRun)
	mux.HandleFunc("/selection", s.handleSelection)
	mux.HandleFunc("/status", s.handleStatus)
	mux.HandleFunc("/builds", s.handleBuilds)
	mux.HandleFunc("/results", s.handleResults)
	mux.HandleFunc("/report", s.handleReport)
	mux.HandleFunc("/style.css", serveStyle)
	mux.HandleFunc("/app.js", serveAppJS)
	mux.HandleFunc("/api/start", s.handleAPIStart)
	mux.HandleFunc("/api/stop", s.handleAPIStop)
	mux.HandleFunc("/api/state", s.handleAPIState)
	mux.HandleFunc("/live", s.handleLive)
	return mux
}

// mustListen binds addr (or dies saying so).
func mustListen(addr string) net.Listener {
	l, err := net.Listen("tcp", addr)
	if err != nil {
		die(fmt.Errorf("serve: listen %s: %w", addr, err))
	}
	return l
}

// serveForm is what the Run tab's form says.
type serveForm struct {
	command string
	only    string
	keep    bool
	reboot  bool
	force   bool
	debug   bool
	max     int
	timeout string
}

// serveBuildArgs turns the form into the child command line serve runs
// (the same flags the shell takes) and its -dry-run preview. Anything
// off the allowlist — an unknown command, a flag its command doesn't
// take, an edition not in the plan — is refused with why.
func serveBuildArgs(p *Plan, planFile, sources string, f serveForm) (child, preview []string, display string, err error) {
	var cmd []string
	suite := ""
	switch {
	case f.command == "build":
		cmd = []string{"bases"}
	case f.command == "run":
		cmd = []string{"run"}
	case p.Suites[f.command] != nil:
		cmd = []string{f.command}
		suite = f.command
	default:
		return nil, nil, "", fmt.Errorf("unknown command %q", f.command)
	}
	var flags []string
	flagErr := func(format string, a ...any) ([]string, []string, string, error) {
		return nil, nil, "", fmt.Errorf(format, a...)
	}
	if f.only != "" {
		for _, glob := range strings.Split(f.only, ",") {
			glob = strings.TrimSpace(glob)
			if glob == "" {
				return flagErr("an empty -only entry names nothing")
			}
			if !editionInPlan(p, glob) {
				return flagErr("%q is not in the plan (see the Status tab)", glob)
			}
		}
		flags = append(flags, "-only", f.only)
	}
	if f.command == "build" {
		if f.keep || f.reboot {
			return flagErr("build takes -force, -debug, -max and -timeout, not -keep or -reboot")
		}
		if f.debug {
			flags = append(flags, "-debug")
		}
		if f.max != 0 {
			if f.max <= 0 {
				return flagErr("-max runs at least one build at once")
			}
			flags = append(flags, "-max", strconv.Itoa(f.max))
		}
		if f.timeout != "" {
			if _, perr := time.ParseDuration(f.timeout); perr != nil {
				return flagErr("-timeout takes a duration like 3h: %v", perr)
			}
			flags = append(flags, "-timeout", f.timeout)
		}
		_ = suite
	} else {
		if f.debug || f.max != 0 || f.timeout != "" {
			return flagErr("%s takes -keep, -reboot and -force, not build flags", f.command)
		}
		if f.keep {
			flags = append(flags, "-keep")
		}
		if f.reboot {
			flags = append(flags, "-reboot")
		}
	}
	if f.force {
		flags = append(flags, "-force")
	}
	child = []string{"-plan", planFile}
	if sources != "" {
		child = append(child, "-sources", sources)
	}
	child = append(child, cmd...)
	child = append(child, flags...)
	preview = append(append([]string{}, child...), "-dry-run")
	display = "wgh-lab " + f.command
	for _, a := range flags {
		if strings.ContainsAny(a, " \t*?[]'\"$\\|&;<>(){}") {
			a = "'" + strings.ReplaceAll(a, "'", `'\''`) + "'"
		}
		display += " " + a
	}
	return child, preview, display, nil
}

// editionInPlan: some edition in the plan matches glob (a literal, a
// kind, or host-scoped like the shell's -only takes).
func editionInPlan(p *Plan, glob string) bool {
	for _, b := range allBases(p) {
		if matchAny([]string{glob}, b.edition) {
			return true
		}
	}
	return false
}

// serveFake, set by the serve-bg script command, makes children sleeps
// that log their args instead of real runs. Unit tests use
// WGH_LAB_FAKE_RUNNER=1 the same way.
var serveFakeMu sync.Mutex
var serveFakeLog, serveFakeSleep string

func fakeRunner() (log, secs string, ok bool) {
	serveFakeMu.Lock()
	defer serveFakeMu.Unlock()
	if serveFakeLog != "" {
		return serveFakeLog, serveFakeSleep, true
	}
	if os.Getenv("WGH_LAB_FAKE_RUNNER") == "1" {
		secs = os.Getenv("WGH_LAB_FAKE_SLEEP")
		if secs == "" {
			secs = "0"
		}
		return os.Getenv("WGH_LAB_FAKE_LOG"), secs, true
	}
	return "", "", false
}

// serveStartChild runs childArgs as wgh-lab itself, its output going to
// the lab log as any run's does.
var serveStartChild = func(childArgs []string) (*exec.Cmd, error) {
	if log, secs, ok := fakeRunner(); ok {
		if log != "" {
			f, err := os.OpenFile(log, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
			if err != nil {
				return nil, err
			}
			fmt.Fprintln(f, "started", strings.Join(childArgs, " "))
			f.Close()
		}
		cmd := exec.Command("sleep", secs)
		if err := cmd.Start(); err != nil {
			return nil, err
		}
		go cmd.Wait()
		return cmd, nil
	}
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	f, err := os.OpenFile(labLog(), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(exe, childArgs...)
	cmd.Stdout, cmd.Stderr = f, f
	if err := cmd.Start(); err != nil {
		f.Close()
		return nil, err
	}
	go func() {
		cmd.Wait()
		f.Close()
	}()
	return cmd, nil
}

// startRun records cmd as the running command: at most one change at a
// time. A second start names what's running.
func (s *serve) startRun(display string, cmd *exec.Cmd) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running != nil {
		select {
		case <-s.running.done:
			s.running = nil
		default:
			return fmt.Errorf("%s is running (since %s); wait for it or stop it first",
				s.running.display, s.running.started.Format("15:04"))
		}
	}
	r := &serveRun{display: display, cmd: cmd, started: time.Now(), done: make(chan struct{})}
	s.running = r
	go func() {
		cmd.Wait()
		close(r.done)
	}()
	return nil
}

// stopRun asks the running command to finish (graceful) or interrupts it
// (force), as wgh-lab stop and stop -force do.
func (s *serve) stopRun(force bool) string {
	s.mu.Lock()
	r := s.running
	s.mu.Unlock()
	if r == nil {
		return "no run is under way"
	}
	if force {
		stopped := stopRuns(nil)
		if r.cmd.Process != nil {
			r.cmd.Process.Signal(syscall.SIGINT)
		}
		// Wait for serve's own child to die, so the state is idle
		// when Stop returns; a real run dies on SIGINT as Ctrl-C does.
		select {
		case <-r.done:
		case <-time.After(10 * time.Second):
		}
		if len(stopped) == 0 {
			return "interrupted " + r.display
		}
		return "interrupted " + strings.Join(stopped, ", ")
	}
	asked := drainRuns(nil)
	if len(asked) == 0 {
		return "asked " + r.display + " to finish what it is running and start no more"
	}
	return "asked " + strings.Join(asked, ", ") + " to finish what is running and start no more"
}

// runningState is the header pill and /api/state.
func (s *serve) runningState() *serveRun {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running != nil {
		select {
		case <-s.running.done:
			s.running = nil
		default:
		}
	}
	return s.running
}

// checkToken: every action is a POST carrying serve's token, so another
// web page open in the browser can't start or stop runs.
func (s *serve) checkToken(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodPost {
		http.Error(w, "use POST", http.StatusMethodNotAllowed)
		return false
	}
	if r.FormValue("token") != s.token {
		http.Error(w, "bad token: reload the page and try again", http.StatusForbidden)
		return false
	}
	return true
}

// serveExecPreview runs the preview command; tests stub it (running the
// test binary as a command would run the tests).
var serveExecPreview = func(args []string) ([]byte, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return exec.Command(exe, args...).CombinedOutput()
}

// previewOutput runs the -dry-run preview (list what would run, start
// nothing) and returns its output.
func previewOutput(childPreview []string) string {
	out, err := serveExecPreview(childPreview)
	if err != nil {
		return strings.TrimSpace(string(out)) + "\n(preview failed)"
	}
	return strings.TrimSpace(string(out))
}

// heldHosts: the hosts a run on this preview would test that another
// wgh-lab already holds, with their holders.
func heldHosts(p *Plan, only, suite string) map[string]string {
	js, err := jobs(context.Background(), p, only, suite)
	if err != nil {
		return nil
	}
	held := map[string]string{}
	for _, h := range hostsToTest(js) {
		if holder := hostHolder(h); holder != "" {
			held[h] = holder
		}
	}
	return held
}

// recentRuns: the latest run dirs with a report, newest first.
func recentRuns(n int) []string {
	m, _ := filepath.Glob(filepath.Join(runsDir(), "*", "report.md"))
	sort.Sort(sort.Reverse(sort.StringSlice(m))) // newest first
	if len(m) > n {
		m = m[:n]
	}
	var dirs []string
	for _, f := range m {
		dirs = append(dirs, filepath.Base(filepath.Dir(f)))
	}
	return dirs
}

// resultsKey fingerprints the database for live updates.
func resultsKey() string {
	store, err := openResults(resultsPath(), true)
	if err != nil {
		return ""
	}
	defer store.Close()
	rows, err := store.summaries(time.Time{}, "", "", "", "", false)
	if err != nil {
		return ""
	}
	b, _ := json.Marshal(rows)
	return string(b)
}

// readLogTail: new lab.log lines since off (as tail -F follows it).
func readLogTail(off int64) (lines []string, newOff int64) {
	b, err := os.ReadFile(labLog())
	if err != nil {
		return nil, 0
	}
	if off > int64(len(b)) {
		off = 0 // rotated or truncated: from the top
	}
	var out []string
	for _, l := range strings.Split(string(b[off:]), "\n") {
		if l != "" {
			out = append(out, l)
		}
	}
	return out, int64(len(b))
}
