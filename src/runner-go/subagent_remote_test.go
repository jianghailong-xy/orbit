//go:build linux || darwin

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

// The target's half of a cross-workspace SubAgent (docs/subagent-design.md §10.2, §10.3), against a stub control
// plane and a scripted `claude`: the claim, the temporary detached worktree outside the workspace's workDir, the
// relayed events, the discarded-changes line, the worktree's removal, a stop, and a restart's INTERRUPTED report.

// remoteChildScript is the child engine: it records where it ran, its prompt and its SubAgent environment, writes one file through a Write
// call and one through the shell, waits for $REMOTE_MARKS/finish when REMOTE_WAIT is set, and ends.
const remoteChildScript = `#!/bin/sh
read -r frame
printf '%s' "$frame" > "$REMOTE_MARKS/frame"
pwd > "$REMOTE_MARKS/cwd"
printf '%s\n' "$@" > "$REMOTE_MARKS/argv"
printf '%s %s' "$ORBIT_SUBAGENT_RUN_ID" "$ORBIT_SUBAGENT_REMOTE_MODE" > "$REMOTE_MARKS/env"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_w","name":"Write","input":{"file_path":"src/new.swift","content":"x"}}]}}'
mkdir -p src && printf 'x' > src/new.swift
printf 'changed\n' >> README.md
printf '%s\n' '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"toolu_w","content":"written"}]}}'
touch "$REMOTE_MARKS/started"
if [ -n "$REMOTE_WAIT" ]; then
  trap 'exit 130' INT
  while [ ! -f "$REMOTE_MARKS/finish" ]; do sleep 0.05; done
fi
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"swift build passed","total_cost_usd":0.02}'
`

// remoteStub is the control plane's side: it hands out one claim and records what the runner sends.
type remoteStub struct {
	*httptest.Server
	mu         sync.Mutex
	claim      map[string]interface{}
	claims     int
	fallbacks  []map[string]interface{}
	onFallback func(decoded map[string]interface{}) (int, map[string]interface{})
	events     []map[string]interface{}
	ends       []map[string]interface{}
	ended      chan map[string]interface{}
	pathLog    []string
}

func newRemoteStub(t *testing.T, workDir string) *remoteStub {
	t.Helper()
	stub := &remoteStub{ended: make(chan map[string]interface{}, 4)}
	stub.claim = map[string]interface{}{
		"runId": "run-1", "sessionId": "11111111-1111-1111-1111-111111111111", "toolUseId": "toolu_delegate",
		"workspaceId": "ws-mac", "workDir": workDir, "type": "general", "definitionSource": "builtin",
		"background": false, "prompt": "run swift build and change one file",
		"exec": map[string]interface{}{"provider": "claude", "model": "claude-sonnet-5-5", "permissionMode": "acceptEdits"},
	}
	stub.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var decoded map[string]interface{}
		_ = json.Unmarshal(body, &decoded)
		stub.mu.Lock()
		stub.pathLog = append(stub.pathLog, r.Method+" "+r.URL.Path)
		stub.mu.Unlock()
		switch {
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/claim"):
			stub.mu.Lock()
			stub.claims++
			stub.mu.Unlock()
			_ = json.NewEncoder(w).Encode(stub.claim)
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/events"):
			events, _ := decoded["events"].([]interface{})
			stub.mu.Lock()
			for _, e := range events {
				stub.events = append(stub.events, e.(map[string]interface{}))
			}
			stub.mu.Unlock()
			w.WriteHeader(http.StatusAccepted)
			_, _ = w.Write([]byte(`{"ok":true}`))
		case r.Method == "POST" && strings.HasSuffix(r.URL.Path, "/fallback"):
			stub.mu.Lock()
			stub.fallbacks = append(stub.fallbacks, decoded)
			handler := stub.onFallback
			stub.mu.Unlock()
			if handler == nil {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			status, reply := handler(decoded)
			w.WriteHeader(status)
			_ = json.NewEncoder(w).Encode(reply)
		case r.Method == "PATCH" && strings.HasPrefix(r.URL.Path, "/api/runner/subagent-runs/"):
			decoded["path"] = strings.TrimPrefix(r.URL.Path, "/api")
			stub.mu.Lock()
			stub.ends = append(stub.ends, decoded)
			stub.mu.Unlock()
			stub.ended <- decoded
			_, _ = w.Write([]byte(`{"applied":true}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(stub.Close)
	return stub
}

func (s *remoteStub) awaitEnd(t *testing.T) map[string]interface{} {
	t.Helper()
	select {
	case end := <-s.ended:
		return end
	case <-time.After(30 * time.Second):
		t.Fatal("the runner never reported the remote SubAgent's end")
		return nil
	}
}

type remoteRig struct {
	workDir, marks string
	stub           *remoteStub
	t              *Transport
}

// newRemoteRig is a workspace checkout with one commit and a clean tree, the scripted child on PATH, and a private
// ORBIT_HOME, where the temporary worktree goes.
func newRemoteRig(t *testing.T) *remoteRig {
	t.Helper()
	remoteSubagents = &remoteSubagentHost{runs: map[string]*remoteSubagentTask{}, ending: map[string]bool{}, trees: map[string]bool{}}
	t.Setenv("ORBIT_HOME", t.TempDir())
	workDir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", workDir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	run("init", "-q")
	writeTestFile(t, filepath.Join(workDir, "README.md"), "hello\n")
	run("add", "README.md")
	run("commit", "-q", "-m", "first")
	bin, marks := t.TempDir(), t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(remoteChildScript), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("REMOTE_MARKS", marks)
	stub := newRemoteStub(t, workDir)
	waitRemoteSubagentsOnCleanup(t)
	previous := remoteRelayInterval
	remoteRelayInterval = 20 * time.Millisecond
	t.Cleanup(func() { remoteRelayInterval = previous })
	return &remoteRig{workDir: workDir, marks: marks, stub: stub, t: NewTransport(stub.URL, "runner-token")}
}

// waitRemoteSubagentsOnCleanup cancels any remote SubAgent this process is hosting when the test ends and waits for
// its goroutine to finish, before the test's server and directories close.
func waitRemoteSubagentsOnCleanup(t *testing.T) {
	t.Helper()
	t.Cleanup(func() {
		remoteSubagents.mu.Lock()
		var tasks []*remoteSubagentTask
		for _, task := range remoteSubagents.runs {
			task.cancel()
			tasks = append(tasks, task)
		}
		remoteSubagents.mu.Unlock()
		deadline := time.After(30 * time.Second)
		for _, task := range tasks {
			select {
			case <-task.done:
			case <-deadline:
				t.Errorf("remote SubAgent %s kept running after its context was cancelled", task.runID)
				return
			}
		}
	})
}

func gitLines(t *testing.T, dir string, args ...string) []string {
	t.Helper()
	out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	var lines []string
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line != "" {
			lines = append(lines, line)
		}
	}
	return lines
}

func (r *remoteRig) marked(name string) bool {
	_, err := os.Stat(filepath.Join(r.marks, name))
	return err == nil
}

// The whole run: a worktree outside workDir at its HEAD, the child in it, its events relayed in order, its changes
// named and discarded, the worktree gone, its record kept ended for a resume, and the workspace's checkout as it was.
func TestRemoteSubagentRunsInATemporaryWorktreeAndRemovesIt(t *testing.T) {
	r := newRemoteRig(t)
	t.Setenv("REMOTE_WAIT", "1")
	head := gitLines(t, r.workDir, "rev-parse", "HEAD")[0]

	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	waitUntil(t, func() bool { return r.marked("started") }, "the child engine never started")

	// While it runs: a second worktree, detached at the workspace's HEAD, outside its workDir.
	cwdRaw, _ := os.ReadFile(filepath.Join(r.marks, "cwd"))
	cwd := strings.TrimSpace(string(cwdRaw))
	tree, _ := filepath.EvalSymlinks(filepath.Join(remoteSubagentDir("run-1"), "tree"))
	if resolved, _ := filepath.EvalSymlinks(cwd); resolved != tree {
		t.Fatalf("the child ran in %s, want the run's worktree %s", cwd, tree)
	}
	work, _ := filepath.EvalSymlinks(r.workDir)
	if strings.HasPrefix(tree, work+string(filepath.Separator)) {
		t.Fatalf("the worktree %s is inside the workspace's workDir %s", tree, work)
	}
	list := gitLines(t, r.workDir, "worktree", "list", "--porcelain")
	if !strings.Contains(strings.Join(list, "\n"), "detached") || len(gitLines(t, r.workDir, "worktree", "list")) != 2 {
		t.Fatalf("while it runs, the workspace has worktrees %v; want its own and one detached", list)
	}
	if got := gitLines(t, tree, "rev-parse", "HEAD")[0]; got != head {
		t.Fatalf("the worktree is at %s, want the workspace's HEAD %s", got, head)
	}
	if status := gitLines(t, r.workDir, "status", "--porcelain"); len(status) != 0 {
		t.Fatalf("the child's edits reached the workspace's checkout: %v", status)
	}
	frame, _ := os.ReadFile(filepath.Join(r.marks, "frame"))
	if !strings.Contains(string(frame), "run swift build and change one file") {
		t.Fatalf("the child was not given the brief: %s", frame)
	}
	argv, _ := os.ReadFile(filepath.Join(r.marks, "argv"))
	if !strings.Contains(string(argv), "You are a SubAgent") || !strings.Contains(string(argv), "acceptEdits") {
		t.Fatalf("the child was not started in child mode with the preamble and its mode:\n%s", argv)
	}
	// Its Plan gate reads the mode it was claimed in: this machine hosts no socket for the parent session.
	if env, _ := os.ReadFile(filepath.Join(r.marks, "env")); string(env) != "run-1 acceptEdits" {
		t.Fatalf("the child's SubAgent environment is %q, want its run and the mode it was claimed in", env)
	}

	if err := os.WriteFile(filepath.Join(r.marks, "finish"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	end := r.stub.awaitEnd(t)
	if end["path"] != "/runner/subagent-runs/run-1" || end["status"] != subagentStatusDone {
		t.Fatalf("the end was reported as %v", end)
	}
	result, _ := end["resultSummary"].(string)
	if !strings.HasPrefix(result, "swift build passed") ||
		!strings.HasSuffix(result, "Discarded changes: 2 files (README.md, src/new.swift)") {
		t.Fatalf("the result is %q", result)
	}
	if files, _ := end["changedFiles"].([]interface{}); len(files) != 0 {
		t.Fatalf("a remote run brought files back: %v", files)
	}

	// The events, numbered from 1 in order, the ones the parent's stream carries.
	r.stub.mu.Lock()
	events := append([]map[string]interface{}(nil), r.stub.events...)
	r.stub.mu.Unlock()
	if len(events) == 0 {
		t.Fatal("no events were relayed")
	}
	sawWrite := false
	for i, e := range events {
		if int(e["seq"].(float64)) != i+1 {
			t.Fatalf("event %d has seq %v", i, e["seq"])
		}
		if e["type"] == evToolUse {
			sawWrite = true
		}
	}
	if !sawWrite {
		t.Fatalf("the Write call was not relayed: %v", events)
	}

	// Afterwards: no worktree but the workspace's own, the conversation's record kept, a clean checkout.
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended },
		"the run's record was not kept as ended")
	if rec, _ := readRemoteSubagentRecord("run-1"); rec.Engine != providerClaude || rec.EngineSession == "" {
		t.Fatalf("the kept record names no conversation: %+v", rec)
	}
	if _, err := os.Stat(filepath.Join(remoteSubagentDir("run-1"), "tree")); !os.IsNotExist(err) {
		t.Fatalf("the run's worktree was left behind: %v", err)
	}
	if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
		t.Fatalf("worktrees left behind: %v", list)
	}
	if status := gitLines(t, r.workDir, "status", "--porcelain"); len(status) != 0 {
		t.Fatalf("the workspace's checkout changed: %v", status)
	}
}

// A workDir that is not a git repository is refused, and nothing is made in it.
func TestRemoteSubagentRefusesAWorkDirThatIsNotGit(t *testing.T) {
	r := newRemoteRig(t)
	plain := t.TempDir()
	r.stub.claim["workDir"] = plain
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	result, _ := end["resultSummary"].(string)
	if end["status"] != subagentStatusFailed || !strings.Contains(result, "SUBAGENT_WORKSPACE_NOT_GIT") {
		t.Fatalf("the end was %v", end)
	}
	if entries, _ := os.ReadDir(plain); len(entries) != 0 {
		t.Fatalf("something was written in the workDir: %v", entries)
	}
	if r.marked("started") {
		t.Fatal("the child ran")
	}
}

// A claim in place (a read-only run on a workDir that is not a git repository): the child runs in the workDir itself,
// read-only even though its claim's type is "general", no worktree is made, and the workDir is left where it is.
func TestRemoteSubagentInPlaceRunsReadOnlyInTheWorkDir(t *testing.T) {
	r := newRemoteRig(t)
	plain := t.TempDir()
	writeTestFile(t, filepath.Join(plain, "my.cnf"), "[client]\n")
	r.stub.claim["workDir"] = plain
	r.stub.claim["inPlace"] = true
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	result, _ := end["resultSummary"].(string)
	if end["status"] != subagentStatusDone || result != "swift build passed" {
		t.Fatalf("the end was %v", end)
	}
	cwdRaw, _ := os.ReadFile(filepath.Join(r.marks, "cwd"))
	got, _ := filepath.EvalSymlinks(strings.TrimSpace(string(cwdRaw)))
	if want, _ := filepath.EvalSymlinks(plain); got != want {
		t.Fatalf("the child ran in %s, want the workDir %s", got, want)
	}
	argv, _ := os.ReadFile(filepath.Join(r.marks, "argv"))
	for _, tool := range subagentReadonlyDisallowed {
		if !strings.Contains(string(argv), tool) {
			t.Fatalf("the child was not denied %s:\n%s", tool, argv)
		}
	}
	if _, err := os.Stat(filepath.Join(plain, "my.cnf")); err != nil {
		t.Fatalf("the workDir lost its files: %v", err)
	}
	if _, err := os.Stat(filepath.Join(plain, ".git")); !os.IsNotExist(err) {
		t.Fatalf("a git repository was made in the workDir: %v", err)
	}
	if _, err := os.Stat(filepath.Join(remoteSubagentDir("run-1"), "tree")); !os.IsNotExist(err) {
		t.Fatalf("a worktree was made: %v", err)
	}
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended },
		"the run's record was not kept as ended")
	if rec, _ := readRemoteSubagentRecord("run-1"); !rec.InPlace || rec.Tree != "" {
		t.Fatalf("the record does not say it ran in place: %+v", rec)
	}
	// A restart's recovery and the GC never touch a workDir a run in place worked in.
	recoverRemoteSubagents(r.t)
	gcRemoteSubagentConversations(time.Now().Add(remoteSubagentKeep+time.Hour), worktreeGCPressure{})
	if _, err := os.Stat(filepath.Join(plain, "my.cnf")); err != nil {
		t.Fatalf("the workDir was removed by the cleanup: %v", err)
	}
}

// A stop from the server (the parent stopped or ended) ends the child within the grace: STOPPED, worktree removed.
func TestRemoteSubagentStopsWhenTheServerSaysSo(t *testing.T) {
	r := newRemoteRig(t)
	t.Setenv("REMOTE_WAIT", "1")
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	waitUntil(t, func() bool { return r.marked("started") }, "the child engine never started")
	remoteSubagents.onHeartbeat(r.t, nil, []string{"run-1"}, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusStopped {
		t.Fatalf("the end was %v", end)
	}
	if result, _ := end["resultSummary"].(string); !strings.Contains(result, "Discarded changes: 2 files") {
		t.Fatalf("a stopped run does not say what it discarded: %q", result)
	}
	if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
		t.Fatalf("worktrees left behind: %v", list)
	}
}

// The runner stopping ends a hosted run INTERRUPTED; a run the previous process left unreported is reported
// INTERRUPTED by the next start, which removes its worktree.
func TestRemoteSubagentInterruptedOnRunnerStopAndRestart(t *testing.T) {
	t.Run("stop", func(t *testing.T) {
		r := newRemoteRig(t)
		t.Setenv("REMOTE_WAIT", "1")
		remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
		waitUntil(t, func() bool { return r.marked("started") }, "the child engine never started")
		remoteSubagents.stopAll(subagentStopRunnerStopped)
		end := r.stub.awaitEnd(t)
		if end["status"] != subagentStatusInterrupted {
			t.Fatalf("the end was %v", end)
		}
		if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
			t.Fatalf("worktrees left behind: %v", list)
		}
	})
	t.Run("restart", func(t *testing.T) {
		r := newRemoteRig(t)
		// What a process that died mid-run leaves: the record and the worktree.
		tree := filepath.Join(remoteSubagentDir("run-9"), "tree")
		if err := addRemoteSubagentTree("run-9", r.workDir, tree, "HEAD"); err != nil {
			t.Fatal(err)
		}
		_ = writeJSONFile(filepath.Join(remoteSubagentDir("run-9"), "run.json"), remoteSubagentRecord{RunID: "run-9", WorkDir: r.workDir, Tree: tree})
		if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 2 {
			t.Fatalf("the left-behind worktree was not made: %v", list)
		}
		recoverRemoteSubagents(r.t)
		end := r.stub.awaitEnd(t)
		if end["path"] != "/runner/subagent-runs/run-9" || end["status"] != subagentStatusInterrupted {
			t.Fatalf("the end was %v", end)
		}
		if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
			t.Fatalf("worktrees left behind: %v", list)
		}
		if _, err := os.Stat(remoteSubagentDir("run-9")); !os.IsNotExist(err) {
			t.Fatal("the record was left behind")
		}
	})
}

// A stop for a run this process never claimed (its parent ended first) is reported STOPPED, once.
func TestRemoteSubagentStopOfAnUnclaimedRun(t *testing.T) {
	r := newRemoteRig(t)
	remoteSubagents.onHeartbeat(r.t, []string{"run-5"}, []string{"run-5"}, false)
	remoteSubagents.onHeartbeat(r.t, nil, []string{"run-5"}, false)
	end := r.stub.awaitEnd(t)
	if end["path"] != "/runner/subagent-runs/run-5" || end["status"] != subagentStatusStopped {
		t.Fatalf("the end was %v", end)
	}
	time.Sleep(200 * time.Millisecond)
	r.stub.mu.Lock()
	defer r.stub.mu.Unlock()
	if r.stub.claims != 0 || len(r.stub.ends) != 1 {
		t.Fatalf("claims %d, ends %d: want none and one", r.stub.claims, len(r.stub.ends))
	}
}

func TestDiscardedChangesLine(t *testing.T) {
	if got := discardedChangesLine(nil); got != "" {
		t.Fatalf("nothing changed: %q", got)
	}
	if got := discardedChangesLine([]string{"a.go"}); got != "Discarded changes: 1 file (a.go)" {
		t.Fatalf("one: %q", got)
	}
	if got := discardedChangesLine([]string{"a.go", "b/c.swift"}); got != "Discarded changes: 2 files (a.go, b/c.swift)" {
		t.Fatalf("two: %q", got)
	}
	many := make([]string, 23)
	for i := range many {
		many[i] = "f" + string(rune('a'+i))
	}
	if got := discardedChangesLine(many); !strings.HasPrefix(got, "Discarded changes: 23 files (fa, fb,") || !strings.HasSuffix(got, ", and 3 more)") {
		t.Fatalf("many: %q", got)
	}
}

func TestParsePorcelainZPaths(t *testing.T) {
	out := " M README.md\x00?? src/new.swift\x00R  to.go\x00from.go\x00 D gone.txt\x00"
	got := parsePorcelainZPaths(out)
	want := []string{"README.md", "gone.txt", "src/new.swift", "to.go"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// The runner reports its operating system on every request and in the link's Hello; the control plane stores it as
// the os:<GOOS> capability that `needs: ["os:darwin"]` matches (withRunnerOs).
func TestRunnerReportsItsOperatingSystem(t *testing.T) {
	if got := linkHello("p").GetOs(); got != runtime.GOOS {
		t.Fatalf("the link's Hello says os %q, want %q", got, runtime.GOOS)
	}
	seen := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case seen <- r.Header.Get(runnerOSHeader):
		default:
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer server.Close()
	_ = NewTransport(server.URL, "tok").do(nil, "GET", "/runner/ping", nil, nil, 5*time.Second)
	if got := <-seen; got != runtime.GOOS {
		t.Fatalf("the %s header is %q, want %q", runnerOSHeader, got, runtime.GOOS)
	}
}

// The parent's half: a delegate call with workspace is sent with its prompt, answered as a remote run, starts no
// child here, writes the relayed events into the session's stream, and returns the run's text when the server says
// it ended. Nothing is reported from here: the target reports the end. A stop of the session asks the server.
func TestRemoteSubagentParentFollowsTheRelayedEvents(t *testing.T) {
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool, oneTurn()...)
	s.awaitParked("turn-1")
	r := installSubagentChild(t, s)
	s.mu.Lock()
	s.subagentRemote = "orbit-macos"
	s.remoteEvents = []map[string]interface{}{{"seq": 1, "type": evToolUse, "payload": map[string]interface{}{
		"id": "run-1:toolu_b", "name": "Bash", "input": map[string]interface{}{"command": "swift build"},
		"parentToolUseId": "toolu_delegate", "subagentRunId": "run-1",
	}}}
	s.mu.Unlock()

	report := r.call("subagent_start", map[string]interface{}{
		"toolUseId": "toolu_delegate", "description": "build OrbitKit", "prompt": "run swift build in src/ios/OrbitKit",
		"workspace": "orbit-macos",
	})
	s.stopRemoteSubagentsOnCleanup(t)
	if report.Status != subagentStatusRunning || report.Workspace != "orbit-macos" || report.Model != "gpt-6.1-sol" {
		t.Fatalf("the remote SubAgent started as %+v", report)
	}
	s.mu.Lock()
	opened := s.remoteOpens[0]
	s.mu.Unlock()
	if opened["workspace"] != "orbit-macos" || opened["prompt"] != "run swift build in src/ios/OrbitKit" {
		t.Fatalf("the delegate call was opened with %v", opened)
	}
	r.awaitEvents("the relayed Bash call", 1, func(e RunEvent) bool {
		return e.Type == evToolUse && e.Payload["id"] == "run-1:toolu_b" && e.Payload["parentToolUseId"] == "toolu_delegate"
	})

	s.mu.Lock()
	s.remoteStatus, s.remoteResult = subagentStatusDone, "Build passed.\n\nDiscarded changes: 1 file (Sources/OrbitKit/X.swift)"
	s.mu.Unlock()
	var ended subagentReport
	waitUntil(t, func() bool {
		ended = r.call("subagent_wait", map[string]interface{}{"runId": report.RunID, "waitMs": float64(500)})
		return ended.Status != subagentStatusRunning
	}, "the remote SubAgent never ended")
	if ended.Status != subagentStatusDone || ended.Model != "gpt-6.1-sol" ||
		!strings.HasSuffix(ended.Result, "Discarded changes: 1 file (Sources/OrbitKit/X.swift)") {
		t.Fatalf("the remote SubAgent ended as %+v", ended)
	}
	if len(r.reports()) != 0 {
		t.Fatalf("the parent's runner reported a remote run's end: %v", r.reports())
	}
	if _, err := os.Stat(filepath.Join(r.marks, "started")); err == nil {
		t.Fatal("a child engine ran on the parent's machine")
	}

	// Resuming it opens a run the server sends back to where it ran, with the new prompt and no placement.
	resumed := r.call("subagent_start", map[string]interface{}{
		"toolUseId": "toolu_delegate_2", "description": "test OrbitKit", "prompt": "now run swift test", "resume": report.RunID,
	})
	if resumed.Status != subagentStatusRunning || resumed.Workspace != "orbit-macos" {
		t.Fatalf("the resume started as %+v", resumed)
	}
	s.mu.Lock()
	reopened := s.remoteOpens[1]
	s.mu.Unlock()
	if reopened["resumeOf"] != report.RunID || reopened["prompt"] != "now run swift test" || reopened["workspace"] != nil {
		t.Fatalf("the resume was opened with %v", reopened)
	}
}

// A session's stop asks the server to stop a remote SubAgent, whose target stops the child.
func TestRemoteSubagentParentStopAsksTheServer(t *testing.T) {
	pool := newSessionPoolWithClock(1, newFakePoolClock())
	s := superviseClaudeSession(t, pool, oneTurn()...)
	s.awaitParked("turn-1")
	r := installSubagentChild(t, s)
	s.mu.Lock()
	s.subagentRemote = "orbit-macos"
	s.mu.Unlock()
	report := r.call("subagent_start", map[string]interface{}{
		"toolUseId": "toolu_delegate", "description": "build", "prompt": "build", "needs": []interface{}{"os:darwin"},
		"background": true,
	})
	s.stopRemoteSubagentsOnCleanup(t)
	s.mu.Lock()
	opened := s.remoteOpens[0]
	s.mu.Unlock()
	if needs, _ := opened["needs"].([]interface{}); len(needs) != 1 || needs[0] != "os:darwin" {
		t.Fatalf("needs was sent as %v", opened["needs"])
	}
	previous := subagentStopGrace
	subagentStopGrace = 200 * time.Millisecond
	t.Cleanup(func() { subagentStopGrace = previous })
	go func() {
		time.Sleep(100 * time.Millisecond)
		s.mu.Lock()
		s.remoteStatus, s.remoteResult = subagentStatusStopped, "The SubAgent was stopped by its parent session."
		s.mu.Unlock()
	}()
	s.live.cancel() // the session ends
	waitUntil(t, func() bool { s.mu.Lock(); defer s.mu.Unlock(); return s.remoteStops > 0 },
		"the server was not asked to stop the remote SubAgent")
	r.awaitEvents("the remote SubAgent's terminal background_task", 1, func(e RunEvent) bool {
		return e.Type == evBackgroundTask && e.Payload["subagentRunId"] == report.RunID && e.Payload["status"] == bgStatusKilled
	})
	if len(r.reports()) != 0 {
		t.Fatalf("the parent's runner reported a remote run's end: %v", r.reports())
	}
}

// A resume: the claim names the ended run, and the child continues its conversation in a new worktree at the same
// path, told that the old one was discarded. The record it leaves points at the same conversation, so a resume of it
// continues it too; a run this runner keeps nothing of fails with why.
func TestRemoteSubagentResumeContinuesTheConversationInTheSameTree(t *testing.T) {
	r := newRemoteRig(t)
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	r.stub.awaitEnd(t)
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended }, "run-1 was not kept")
	first, _ := readRemoteSubagentRecord("run-1")

	r.stub.mu.Lock()
	r.stub.claim["runId"], r.stub.claim["resumeOf"], r.stub.claim["prompt"] = "run-2", "run-1", "now run the tests"
	r.stub.mu.Unlock()
	remoteSubagents.onHeartbeat(r.t, []string{"run-2"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["path"] != "/runner/subagent-runs/run-2" || end["status"] != subagentStatusDone {
		t.Fatalf("the resume ended as %v", end)
	}
	argv, _ := os.ReadFile(filepath.Join(r.marks, "argv"))
	if !strings.Contains(string(argv), "--resume\n"+first.EngineSession+"\n") {
		t.Fatalf("the child did not continue conversation %s:\n%s", first.EngineSession, argv)
	}
	cwdRaw, _ := os.ReadFile(filepath.Join(r.marks, "cwd"))
	if strings.TrimSpace(string(cwdRaw)) != first.Tree {
		t.Fatalf("the resume ran in %s, want the conversation's tree %s", strings.TrimSpace(string(cwdRaw)), first.Tree)
	}
	frame, _ := os.ReadFile(filepath.Join(r.marks, "frame"))
	if !strings.Contains(string(frame), "The worktree you worked in before was discarded") || !strings.Contains(string(frame), "now run the tests") {
		t.Fatalf("the resume's prompt is %s", frame)
	}
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-2"); return rec.Ended }, "run-2 was not kept")
	second, _ := readRemoteSubagentRecord("run-2")
	if second.Tree != first.Tree || second.EngineSession != first.EngineSession || second.StateDir != first.StateDir {
		t.Fatalf("run-2's record %+v does not continue run-1's %+v", second, first)
	}
	if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
		t.Fatalf("worktrees left behind: %v", list)
	}

	r.stub.mu.Lock()
	r.stub.claim["runId"], r.stub.claim["resumeOf"] = "run-3", "run-unknown"
	r.stub.mu.Unlock()
	remoteSubagents.onHeartbeat(r.t, []string{"run-3"}, nil, false)
	end = r.stub.awaitEnd(t)
	if result, _ := end["resultSummary"].(string); end["status"] != subagentStatusFailed || !strings.Contains(result, "no longer has the conversation") {
		t.Fatalf("a resume of a run kept nowhere ended as %v", end)
	}
}

// An ended run's conversation goes once remoteSubagentKeep has passed since its last run, and not while a later
// run of the same conversation is still kept; a run still going is never touched.
func TestGCRemoteSubagentConversationsKeepsWhatAResumeUses(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	write := func(rec remoteSubagentRecord, age time.Duration) {
		dir := remoteSubagentDir(rec.RunID)
		if err := os.MkdirAll(filepath.Join(dir, "scratch"), 0o700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(dir, "run.json")
		if err := writeJSONFile(path, rec); err != nil {
			t.Fatal(err)
		}
		old := time.Now().Add(-age)
		if err := os.Chtimes(path, old, old); err != nil {
			t.Fatal(err)
		}
	}
	state := func(id string) string { return filepath.Join(remoteSubagentDir(id), "scratch") }
	exists := func(id string) bool { _, err := os.Stat(remoteSubagentDir(id)); return err == nil }
	const old = remoteSubagentKeep + time.Hour
	write(remoteSubagentRecord{RunID: "a", EngineSession: "c1", StateDir: state("a"), Ended: true}, old)
	write(remoteSubagentRecord{RunID: "b", EngineSession: "c1", StateDir: state("a"), Ended: true}, time.Hour)
	write(remoteSubagentRecord{RunID: "c", EngineSession: "c2", StateDir: state("c"), Ended: true}, old)
	write(remoteSubagentRecord{RunID: "d", EngineSession: "c3", StateDir: state("d")}, old)

	gcRemoteSubagentConversations(time.Now(), worktreeGCPressure{})
	if !exists("a") || !exists("b") {
		t.Fatal("a conversation a kept run continues was removed")
	}
	if exists("c") {
		t.Fatal("an expired conversation was kept")
	}
	if !exists("d") {
		t.Fatal("a run that has not ended was removed")
	}
	gcRemoteSubagentConversations(time.Now().Add(remoteSubagentKeep), worktreeGCPressure{})
	if exists("a") || exists("b") {
		t.Fatal("a conversation past its keep was not removed")
	}
}

// A child that fails on a spent quota ends FAILED with what account health reads (§10.3): its words, how its adapter
// classified the failure (a usage limit), and its admission; a child that succeeds sends none of them.
func TestRemoteSubagentFailedEndCarriesTheFailureClassification(t *testing.T) {
	r := newRemoteRig(t)
	bin := t.TempDir()
	script := `#!/bin/sh
read -r frame
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":true,"result":"You'"'"'ve hit your session limit · resets 5pm"}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusFailed {
		t.Fatalf("the end was reported as %v", end)
	}
	if failure, _ := end["failure"].(map[string]interface{}); failure["kind"] != string(failureUsageLimit) {
		t.Fatalf("the failure was reported as %v, want a usage limit", end["failure"])
	}
	if text, _ := end["error"].(string); !strings.Contains(text, "hit your session limit") {
		t.Fatalf("the error was reported as %q", text)
	}
	if _, ok := end["admission"]; !ok {
		t.Fatalf("no admission was reported: %v", end)
	}
}

// When a remote SubAgent child fails with "Not logged in · Please run /login" (even with is_error: false), the target
// runner re-probes auth (noteEngineSignedOut), asks POST /runner/subagent-runs/:runId/fallback with a structured
// CREDENTIAL_REFUSED failure, and runs the next candidate to DONE.
func TestRemoteSubagentMovesToNextCandidateAfterNotLoggedIn(t *testing.T) {
	r := newRemoteRig(t)
	var signedOutCalls int
	var signedOutMu sync.Mutex
	seen := func() {
		signedOutMu.Lock()
		signedOutCalls++
		signedOutMu.Unlock()
	}
	previous := engineSignedOutSeen.Load()
	engineSignedOutSeen.Store(&seen)
	t.Cleanup(func() { engineSignedOutSeen.Store(previous) })

	r.stub.mu.Lock()
	r.stub.onFallback = func(decoded map[string]interface{}) (int, map[string]interface{}) {
		return http.StatusOK, map[string]interface{}{
			"runId":   "run-1",
			"attempt": 2,
			"reason":  "Moved to deepseek-flash on deepseek after claude-sonnet-5-5's login failed",
			"exec": map[string]interface{}{
				"provider":       "claude",
				"model":          "deepseek-flash",
				"permissionMode": "acceptEdits",
				"env":            map[string]string{"ANTHROPIC_API_KEY": "sk-fallback"},
			},
		}
	}
	r.stub.mu.Unlock()

	bin := t.TempDir()
	script := `#!/bin/sh
read -r frame
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
if [ -z "$ANTHROPIC_API_KEY" ]; then
  printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"Not logged in · Please run /login"}'
  exit 0
fi
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"fallback build passed","total_cost_usd":0.01}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusDone {
		t.Fatalf("status = %v, want DONE (end = %v)", end["status"], end)
	}
	if got, _ := end["resultSummary"].(string); got != "fallback build passed" {
		t.Fatalf("resultSummary = %q, want fallback build passed", got)
	}
	r.stub.mu.Lock()
	fallbacks := append([]map[string]interface{}(nil), r.stub.fallbacks...)
	r.stub.mu.Unlock()
	if len(fallbacks) != 1 {
		t.Fatalf("fallback calls = %d, want 1", len(fallbacks))
	}
	if failure, _ := fallbacks[0]["failure"].(map[string]interface{}); failure["kind"] != string(failureCredentialRefused) {
		t.Fatalf("fallback failure = %v, want CREDENTIAL_REFUSED", fallbacks[0]["failure"])
	}
	signedOutMu.Lock()
	calls := signedOutCalls
	signedOutMu.Unlock()
	if calls != 1 {
		t.Fatalf("noteEngineSignedOut calls = %d, want 1", calls)
	}
}

// Even when no fallback candidate is available (or on an older server returning 404), a "Not logged in" reply with
// subtype: "success" / is_error: false ends FAILED with CREDENTIAL_REFUSED rather than DONE.
func TestRemoteSubagentNotLoggedInWithSuccessStatusStillFails(t *testing.T) {
	r := newRemoteRig(t)
	bin := t.TempDir()
	script := `#!/bin/sh
read -r frame
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"Not logged in · Please run /login"}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusFailed {
		t.Fatalf("status = %v, want FAILED (end = %v)", end["status"], end)
	}
	if failure, _ := end["failure"].(map[string]interface{}); failure["kind"] != string(failureCredentialRefused) {
		t.Fatalf("failure = %v, want CREDENTIAL_REFUSED", end["failure"])
	}
}

func TestRemoteSubagentDoneEndCarriesNoFailure(t *testing.T) {
	r := newRemoteRig(t)
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusDone {
		t.Fatalf("the end was reported as %v", end)
	}
	for _, key := range []string{"error", "failure", "admission"} {
		if _, ok := end[key]; ok {
			t.Fatalf("a DONE end carries %s: %v", key, end)
		}
	}
}

// On finish, a remote SubAgent drops stray sibling dirs, non-engine-state scratch dirs, Antigravity brain/*/scratch
// build output, leftover OAuth token copies, and nested/locked git worktrees while preserving every engine's
// resume state and never following symlinks outside the run directory.
func TestRemoteSubagentFinishPrunesScratchStrayDirsAndNestedWorktrees(t *testing.T) {
	r := newRemoteRig(t)
	sharedBin := t.TempDir()
	sharedEncoder := writeTestFile(t, filepath.Join(sharedBin, "webm_encoder"), "bin")

	bin := t.TempDir()
	script := `#!/bin/sh
set -e
read -r frame
run_dir="$(dirname "$PWD")"
scratch="$run_dir/scratch"
git -C "$REMOTE_WORK_DIR" worktree add -q --lock --detach "$run_dir/verify-wt" HEAD
mkdir -p "$scratch/gates/ro"
printf 'x' > "$scratch/gates/ro/file"
chmod 0444 "$scratch/gates/ro/file"
chmod 0555 "$scratch/gates/ro"
agy="$scratch/antigravity/antigravity-cli"
mkdir -p "$agy/brain/conv-1/scratch/ios-dd/Build" "$agy/brain/conv-1/.system_generated/logs" "$agy/conversations"
printf 'obj' > "$agy/brain/conv-1/scratch/ios-dd/Build/foo.o"
git -C "$REMOTE_WORK_DIR" worktree add -q --detach "$agy/brain/conv-1/scratch/head" HEAD
printf 'db' > "$agy/conversations/conv-1.db"
printf 'log' > "$agy/brain/conv-1/.system_generated/logs/transcript.jsonl"
printf 'plan' > "$agy/brain/conv-1/plan.md"
printf 'secret' > "$agy/antigravity-oauth-token"
ln -s "$REMOTE_SHARED_BIN" "$agy/bin"
mkdir -p "$scratch/codex-home" "$scratch/cursor/data" "$scratch/dsh-home"
printf '{}' > "$scratch/meta.json"
printf 'sq' > "$scratch/codex-home/state.sqlite"
printf 'db' > "$scratch/cursor/data/db"
printf '{}' > "$scratch/dsh-home/orbit-owner.json"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"done"}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("REMOTE_WORK_DIR", r.workDir)
	t.Setenv("REMOTE_SHARED_BIN", sharedBin)

	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusDone {
		t.Fatalf("run-1 ended as %v", end)
	}
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended }, "run-1 was not kept ended")

	dir := remoteSubagentDir("run-1")
	scratch := filepath.Join(dir, "scratch")
	agy := filepath.Join(scratch, "antigravity", "antigravity-cli")
	exists := func(p string) bool { _, err := os.Lstat(p); return err == nil }

	for _, gone := range []string{
		filepath.Join(dir, "tree"),
		filepath.Join(dir, "verify-wt"),
		filepath.Join(scratch, "gates"),
		filepath.Join(agy, "brain", "conv-1", "scratch"),
		filepath.Join(agy, "antigravity-oauth-token"),
	} {
		if exists(gone) {
			t.Errorf("expected %s to be pruned on finish", gone)
		}
	}
	for _, kept := range []string{
		filepath.Join(dir, "run.json"),
		filepath.Join(agy, "conversations", "conv-1.db"),
		filepath.Join(agy, "brain", "conv-1", ".system_generated", "logs", "transcript.jsonl"),
		filepath.Join(agy, "brain", "conv-1", "plan.md"),
		filepath.Join(scratch, "meta.json"),
		filepath.Join(scratch, "codex-home", "state.sqlite"),
		filepath.Join(scratch, "cursor", "data", "db"),
		filepath.Join(scratch, "dsh-home", "orbit-owner.json"),
		sharedEncoder,
	} {
		if !exists(kept) {
			t.Errorf("expected %s to remain after finish prune", kept)
		}
	}
	if list := gitLines(t, r.workDir, "worktree", "list"); len(list) != 1 {
		t.Fatalf("worktrees left registered after finish: %v", list)
	}
}

// A resumed run (run-2 resuming run-1) executes in run-1/tree with stateDir=run-1/scratch; on finish it prunes
// stray siblings and Antigravity brain/*/scratch under run-1/ as well as run-2/scratch itself.
func TestRemoteSubagentResumeFinishPrunesOpeningRunsStateDirAndSiblings(t *testing.T) {
	r := newRemoteRig(t)
	remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
	r.stub.awaitEnd(t)
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended }, "run-1 was not kept ended")

	run1Dir := remoteSubagentDir("run-1")
	run1Agy := filepath.Join(run1Dir, "scratch", "antigravity", "antigravity-cli")
	writeTestFile(t, filepath.Join(run1Agy, "conversations", "conv-1.db"), "db")

	bin := t.TempDir()
	script := `#!/bin/sh
set -e
read -r frame
owner_dir="$(dirname "$PWD")"
mkdir -p "$owner_dir/verify-wt" "$owner_dir/scratch/antigravity/antigravity-cli/brain/conv-1/scratch/dd"
printf 'wt' > "$owner_dir/verify-wt/a.txt"
printf 'dd' > "$owner_dir/scratch/antigravity/antigravity-cli/brain/conv-1/scratch/dd/out.o"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"child"}'
printf '%s\n' '{"type":"result","subtype":"success","is_error":false,"result":"resumed done"}'
`
	if err := os.WriteFile(filepath.Join(bin, "claude"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))

	r.stub.mu.Lock()
	r.stub.claim["runId"], r.stub.claim["resumeOf"], r.stub.claim["prompt"] = "run-2", "run-1", "verify again"
	r.stub.mu.Unlock()
	remoteSubagents.onHeartbeat(r.t, []string{"run-2"}, nil, false)
	end := r.stub.awaitEnd(t)
	if end["status"] != subagentStatusDone {
		t.Fatalf("run-2 ended as %v", end)
	}
	waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-2"); return rec.Ended }, "run-2 was not kept ended")

	exists := func(p string) bool { _, err := os.Lstat(p); return err == nil }
	for _, gone := range []string{
		filepath.Join(run1Dir, "verify-wt"),
		filepath.Join(run1Agy, "brain", "conv-1", "scratch"),
		filepath.Join(remoteSubagentDir("run-2"), "scratch"),
	} {
		if exists(gone) {
			t.Errorf("expected %s to be pruned on resumed run finish", gone)
		}
	}
	for _, kept := range []string{
		filepath.Join(run1Agy, "conversations", "conv-1.db"),
		filepath.Join(remoteSubagentDir("run-2"), "run.json"),
	} {
		if !exists(kept) {
			t.Errorf("expected %s to remain after resumed run finish", kept)
		}
	}
}

// Symlinks at any intermediate segment under antigravity-cli/brain must never be followed into outside directories.
func TestPruneAntigravityBrainScratchRefusesIntermediateSymlinks(t *testing.T) {
	outside := t.TempDir()
	keep := writeTestFile(t, filepath.Join(outside, "scratch", "keep.txt"), "do not touch")

	// Case 1: brain/<conv-id> is a symlink to outside.
	scratch1 := t.TempDir()
	brain1 := filepath.Join(scratch1, "antigravity", "antigravity-cli", "brain")
	if err := os.MkdirAll(brain1, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(brain1, "evil")); err != nil {
		t.Fatal(err)
	}
	if pruneAntigravityBrainScratch(scratch1, nil) {
		t.Fatal("pruneAntigravityBrainScratch reported removal across a symlinked conversation dir")
	}
	if _, err := os.Stat(keep); err != nil {
		t.Fatalf("file outside scratch was removed via symlinked conv dir: %v", err)
	}

	// Case 2: antigravity-cli itself is a symlink to outside.
	outside2 := t.TempDir()
	keep2 := writeTestFile(t, filepath.Join(outside2, "brain", "c1", "scratch", "keep.txt"), "do not touch")
	scratch2 := t.TempDir()
	agy2 := filepath.Join(scratch2, "antigravity")
	if err := os.MkdirAll(agy2, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside2, filepath.Join(agy2, "antigravity-cli")); err != nil {
		t.Fatal(err)
	}
	if pruneAntigravityBrainScratch(scratch2, nil) {
		t.Fatal("pruneAntigravityBrainScratch reported removal across a symlinked antigravity-cli dir")
	}
	if _, err := os.Stat(keep2); err != nil {
		t.Fatalf("file outside scratch was removed via symlinked antigravity-cli: %v", err)
	}
}

func writeRemoteSubagentFixture(t *testing.T, rec remoteSubagentRecord, age time.Duration) string {
	t.Helper()
	dir := remoteSubagentDir(rec.RunID)
	if err := os.MkdirAll(filepath.Join(dir, "scratch"), 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "run.json")
	if err := writeJSONFile(path, rec); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-age)
	if err := os.Chtimes(path, at, at); err != nil {
		t.Fatal(err)
	}
	return dir
}

func budgetPressureUnderFloor(limitBytes, floorBytes, shortfallBytes int64) (*checkoutStorage, worktreeGCPressure) {
	measuredAt := time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano)
	usage := limitBytes - floorBytes + shortfallBytes
	storage := budgetStorage(&StorageBudget{
		LimitBytes: limitBytes, UsageBytes: usage, MeasuredAt: measuredAt, FloorBytes: floorBytes,
	})
	var reread func() worktreeGCPressure
	reread = func() worktreeGCPressure {
		p := storage.judge(roomyStatfs())
		p.reread = reread
		return p
	}
	return storage, reread()
}

// Under a storage budget below its floor, GC evicts whole conversation groups in oldest lastActive order
// (taking max mtime across a resume chain so a resumed conversation is newer than an unresumed one) and stops
// once pressure.again() is back above the floor.
func TestGCRemoteSubagentConversationsEvictsByGroupUnderPressureAndStopsAtFloor(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	state := func(id string) string { return filepath.Join(remoteSubagentDir(id), "scratch") }
	exists := func(id string) bool { _, err := os.Stat(remoteSubagentDir(id)); return err == nil }

	// Group A: run-1 (-4h, 4 MiB) resumed by run-2 (-1h) -> lastActive = -1h (newest).
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-1", EngineSession: "cA", StateDir: state("run-1"), Ended: true}, 4*time.Hour)
	writeSparse(t, filepath.Join(state("run-1"), "codex-home", "state.db"), 4*oneMiB)
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-2", EngineSession: "cA", StateDir: state("run-1"), Ended: true}, 1*time.Hour)
	// Group B: run-3 (-3h, 6 MiB) -> oldest group.
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-3", EngineSession: "cB", StateDir: state("run-3"), Ended: true}, 3*time.Hour)
	writeSparse(t, filepath.Join(state("run-3"), "codex-home", "state.db"), 6*oneMiB)
	// Group C: run-4 (-2h, 6 MiB) -> middle group.
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-4", EngineSession: "cC", StateDir: state("run-4"), Ended: true}, 2*time.Hour)
	writeSparse(t, filepath.Join(state("run-4"), "codex-home", "state.db"), 6*oneMiB)

	// 5 MiB below floor: evicting Group B (6 MiB) lifts back above floor, leaving Group C and Group A intact.
	storage, pressure := budgetPressureUnderFloor(100*oneMiB, 20*oneMiB, 5*oneMiB)
	gcRemoteSubagentConversations(time.Now(), pressure)
	if exists("run-3") {
		t.Fatal("oldest group run-3 was not evicted under pressure")
	}
	if !exists("run-4") || !exists("run-1") || !exists("run-2") {
		t.Fatalf("evicted past the floor: run-4=%v run-1=%v run-2=%v", exists("run-4"), exists("run-1"), exists("run-2"))
	}

	// Lower headroom by another 10 MiB (total shortfall now 15 MiB; 6 MiB already removed -> 9 MiB short):
	// Group C (6 MiB) is not enough, so Group A (run-2 and run-1) must be evicted together in one pass.
	storage.budget.Store(&StorageBudget{
		LimitBytes: 100 * oneMiB, UsageBytes: 95 * oneMiB,
		MeasuredAt: time.Now().Add(-time.Minute).UTC().Format(time.RFC3339Nano), FloorBytes: 20 * oneMiB,
	})
	gcRemoteSubagentConversations(time.Now(), pressure.again())
	if exists("run-4") || exists("run-2") || exists("run-1") {
		t.Fatalf("expected remaining groups to be evicted together: run-4=%v run-2=%v run-1=%v", exists("run-4"), exists("run-2"), exists("run-1"))
	}
}

// Because worktreeGCPressure is passed by value, gcRemoteSubagentConversations must re-read pressure via
// pressure.again() so space already freed by gcWorktrees on the same checkoutStorage prevents unnecessary eviction.
func TestGCRemoteSubagentConversationsSkipsStalePressureAfterPriorSweepFreedEnough(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	state := filepath.Join(remoteSubagentDir("run-1"), "scratch")
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-1", EngineSession: "c1", StateDir: state, Ended: true}, time.Hour)
	writeSparse(t, filepath.Join(state, "codex-home", "state.db"), 4*oneMiB)

	storage, stalePressure := budgetPressureUnderFloor(100*oneMiB, 20*oneMiB, 4*oneMiB)
	if !stalePressure.belowFloor() {
		t.Fatal("precondition: stalePressure must start below floor")
	}
	// Simulate gcWorktrees freeing 6 MiB on the shared storage after stalePressure was captured by value.
	removeCounted(t, storage, 6*oneMiB)

	gcRemoteSubagentConversations(time.Now(), stalePressure)
	if _, err := os.Stat(remoteSubagentDir("run-1")); err != nil {
		t.Fatalf("run-1 was evicted on a stale pressure reading after gcWorktrees freed enough: %v", err)
	}
}

// A live resumed run (takeTree held on run-1/tree, even before run-2/run.json exists on disk) must shield
// run-1's directory, tree, and brain/*/scratch from both idle pruning and pressure eviction.
func TestGCRemoteSubagentConversationsProtectsLiveResumedGroupFromPruneAndEviction(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	run1Dir := remoteSubagentDir("run-1")
	run1Tree := filepath.Join(run1Dir, "tree")
	run1State := filepath.Join(run1Dir, "scratch")
	writeRemoteSubagentFixture(t, remoteSubagentRecord{
		RunID: "run-1", Tree: run1Tree, StateDir: run1State, EngineSession: "c1", Ended: true,
	}, 2*time.Hour)
	treeFile := writeTestFile(t, filepath.Join(run1Tree, "README.md"), "live tree")
	scratchFile := writeTestFile(t, filepath.Join(run1State, "antigravity", "antigravity-cli", "brain", "c1", "scratch", "live.txt"), "live scratch")

	if !remoteSubagents.takeTree(run1Tree) {
		t.Fatal("failed to reserve run-1 tree")
	}
	defer remoteSubagents.releaseTree(run1Tree)

	gcRemoteSubagentConversations(time.Now(), diskUnderTheFloor())
	for _, kept := range []string{run1Dir, treeFile, scratchFile} {
		if _, err := os.Stat(kept); err != nil {
			t.Fatalf("live resumed group path %s was touched by GC: %v", kept, err)
		}
	}
}

// Idle pruning runs before pressure eviction: stripping 8 MiB of pre-upgrade Antigravity brain/*/scratch lifts the
// storage budget back above its floor so the 1 MiB conversation DB and run.json survive.
func TestGCRemoteSubagentConversationsHealsPreUpgradeScratchBeforeEvictingConversations(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	state := filepath.Join(remoteSubagentDir("run-1"), "scratch")
	writeRemoteSubagentFixture(t, remoteSubagentRecord{RunID: "run-1", EngineSession: "c1", StateDir: state, Ended: true}, 30*time.Minute)
	agy := filepath.Join(state, "antigravity", "antigravity-cli")
	writeSparse(t, filepath.Join(agy, "brain", "c1", "scratch", "dd", "big.o"), 8*oneMiB)
	convDB := filepath.Join(agy, "conversations", "c1.db")
	writeSparse(t, convDB, 1*oneMiB)

	_, pressure := budgetPressureUnderFloor(100*oneMiB, 20*oneMiB, 5*oneMiB)
	gcRemoteSubagentConversations(time.Now(), pressure)

	if _, err := os.Stat(filepath.Join(agy, "brain", "c1", "scratch")); !os.IsNotExist(err) {
		t.Fatal("pre-upgrade brain/*/scratch was not pruned during idle GC")
	}
	if _, err := os.Stat(convDB); err != nil {
		t.Fatalf("conversation DB was evicted even though pruning brain/*/scratch freed enough: %v", err)
	}
	if _, err := os.Stat(filepath.Join(remoteSubagentDir("run-1"), "run.json")); err != nil {
		t.Fatalf("run.json was evicted even though pruning brain/*/scratch freed enough: %v", err)
	}
}

// On a roomy disk (no floor pressure), idle ended groups are capped at maxRetainedRemoteSubagents, oldest evicted first.
func TestGCRemoteSubagentConversationsCapsIdleGroupsAtMaxRetained(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	total := maxRetainedRemoteSubagents + 5
	for i := 0; i < total; i++ {
		id := fmt.Sprintf("run-%03d", i)
		// i=0 is oldest, i=total-1 is newest; all within 2 hours (well under 7d TTL).
		age := time.Duration(total-i) * time.Minute
		writeRemoteSubagentFixture(t, remoteSubagentRecord{
			RunID: id, EngineSession: "c-" + id, StateDir: filepath.Join(remoteSubagentDir(id), "scratch"), Ended: true,
		}, age)
	}

	gcRemoteSubagentConversations(time.Now(), worktreeGCPressure{})

	for i := 0; i < total; i++ {
		id := fmt.Sprintf("run-%03d", i)
		_, err := os.Stat(remoteSubagentDir(id))
		exists := err == nil
		wantExists := i >= 5
		if exists != wantExists {
			t.Fatalf("%s exists=%v, want %v", id, exists, wantExists)
		}
	}
}

// addRemoteSubagentTree populates via copy-on-write clones when the filesystem supports them, discards uncommitted
// edits in the template workDir, leaves sessionCheckoutRoom untouched, and falls back cleanly on midway clone failure.
func TestRemoteSubagentTreeClonesWhenFilesystemSupportsIt(t *testing.T) {
	r := newRemoteRig(t)
	writeTestFile(t, filepath.Join(r.workDir, "a.txt"), "alpha\n")
	writeTestFile(t, filepath.Join(r.workDir, "b.txt"), "beta\n")
	for _, args := range [][]string{{"add", "a.txt", "b.txt"}, {"commit", "-q", "-m", "add files"}} {
		cmd := exec.Command("git", append([]string{"-C", r.workDir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@example.com")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	// Dirty the template workDir; the cloned detached tree must reflect HEAD cleanly.
	writeTestFile(t, filepath.Join(r.workDir, "a.txt"), "dirty local edit\n")

	storage := budgetStorage(budgetMeasured(10*oneGiB, time.Now().Add(-time.Minute)))
	sessionCheckoutRoom.Store(&checkoutRoom{storage: storage})
	defer sessionCheckoutRoom.Store(nil)

	rec := useFakeClones(t)
	tree1 := filepath.Join(remoteSubagentDir("clone-1"), "tree")
	if err := addRemoteSubagentTree("clone-1", r.workDir, tree1, "HEAD"); err != nil {
		t.Fatalf("addRemoteSubagentTree: %v", err)
	}
	defer removeRemoteSubagentTree(r.workDir, tree1)

	if len(rec.made) == 0 {
		t.Fatal("expected addRemoteSubagentTree to clone tracked files")
	}
	if got, _ := os.ReadFile(filepath.Join(tree1, "a.txt")); string(got) != "alpha\n" {
		t.Fatalf("cloned tree leaked dirty workDir edit: got %q, want %q", got, "alpha\n")
	}
	if status := gitLines(t, tree1, "status", "--porcelain"); len(status) != 0 {
		t.Fatalf("cloned tree is not clean: %v", status)
	}
	if got, _ := os.ReadFile(filepath.Join(r.workDir, "a.txt")); string(got) != "dirty local edit\n" {
		t.Fatalf("workDir dirty edit was altered: got %q", got)
	}
	if added := storage.addedSince(time.Now().Add(-time.Hour)); added != 0 {
		t.Fatalf("addRemoteSubagentTree must not credit sessionCheckoutRoom, got added=%d", added)
	}

	// Midway clone failure must fall back cleanly to a plain detached checkout.
	rec.mu.Lock()
	rec.failure = func(made int) error {
		if made >= 1 {
			return errors.New("simulated midway clone failure")
		}
		return nil
	}
	rec.made = map[string]*os.File{}
	rec.mu.Unlock()

	tree2 := filepath.Join(remoteSubagentDir("clone-2"), "tree")
	if err := addRemoteSubagentTree("clone-2", r.workDir, tree2, "HEAD"); err != nil {
		t.Fatalf("addRemoteSubagentTree fallback failed: %v", err)
	}
	defer removeRemoteSubagentTree(r.workDir, tree2)
	if got, _ := os.ReadFile(filepath.Join(tree2, "b.txt")); string(got) != "beta\n" {
		t.Fatalf("fallback tree b.txt = %q, want %q", got, "beta\n")
	}
	if status := gitLines(t, tree2, "status", "--porcelain"); len(status) != 0 {
		t.Fatalf("fallback tree is not clean: %v", status)
	}
}

func TestRemoteSubagentMachineSync(t *testing.T) {
	for _, scenario := range []string{"write", "readonly", "lease", "resume", "wrong-base"} {
		t.Run(scenario, func(t *testing.T) {
			r := newRemoteRig(t)
			t.Setenv("REMOTE_WAIT", "1")
			remote := t.TempDir()
			mustGit(t, remote, "init", "--bare")
			parent := initRepo(t)
			mustGit(t, parent, "remote", "add", "origin", remote)
			mustGit(t, r.workDir, "remote", "add", "origin", remote)
			prepare := func(id string) (string, string) {
				ref := "refs/orbit/sync/" + publicID(r.stub.claim["sessionId"].(string)) + "/" + id
				base := mustGit(t, parent, "rev-parse", "HEAD")
				mustGit(t, parent, "push", "origin", "HEAD:"+ref)
				r.stub.claim["syncRef"], r.stub.claim["syncBaseSha"], r.stub.claim["targetWorkspaceMachineId"] = ref, base, "machine-2"
				r.stub.claim["runId"] = id
				return ref, base
			}
			ref, base := prepare("run-1")
			if scenario == "wrong-base" {
				r.stub.claim["syncBaseSha"] = mustGit(t, r.workDir, "rev-parse", "HEAD")
			}
			if scenario == "readonly" {
				r.stub.claim["readonly"] = true
			}
			remoteSubagents.onHeartbeat(r.t, []string{"run-1"}, nil, false)
			if scenario == "wrong-base" {
				end := r.stub.awaitEnd(t)
				if end["status"] != subagentStatusFailed || r.marked("started") {
					t.Fatalf("unexpected end: %v", end)
				}
				return
			}
			waitUntil(t, func() bool { return r.marked("started") }, "child did not start")
			tree := filepath.Join(remoteSubagentDir("run-1"), "tree")
			if got := mustGit(t, tree, "rev-parse", "HEAD"); got != base {
				t.Fatalf("child HEAD %s, want %s", got, base)
			}
			switch scenario {
			case "write":
				writeTestFile(t, filepath.Join(tree, ".env"), "private")
				writeTestFile(t, filepath.Join(tree, "*"), "literal")
				big := filepath.Join(tree, "large.bin")
				writeTestFile(t, big, "")
				if err := os.Truncate(big, 51<<20); err != nil {
					t.Fatal(err)
				}
			case "lease":
				commitFile(t, parent, "other", "moved", "move ref")
				mustGit(t, parent, "push", "origin", "HEAD:"+ref)
			}
			writeTestFile(t, filepath.Join(r.marks, "finish"), "")
			end := r.stub.awaitEnd(t)
			tip := mustGit(t, remote, "rev-parse", ref)
			if scenario == "lease" {
				if end["status"] != subagentStatusFailed || end["syncResultSha"] != nil || tip != mustGit(t, parent, "rev-parse", "HEAD") {
					t.Fatalf("lease conflict: %v, ref %s", end, tip)
				}
				return
			}
			if end["status"] != subagentStatusDone {
				t.Fatalf("end: %v", end)
			}
			if scenario == "readonly" {
				if tip != base || end["syncResultSha"] != nil || !strings.Contains(end["resultSummary"].(string), "Discarded changes:") {
					t.Fatalf("read-only end: %v, ref %s", end, tip)
				}
				return
			}
			if tip == base || tip != end["syncResultSha"] || mustGit(t, remote, "show", tip+":src/new.swift") != "x" {
				t.Fatalf("write-back: %v, ref %s", end, tip)
			}
			if scenario == "write" {
				summary := end["resultSummary"].(string)
				if !strings.Contains(summary, "Withheld paths:") || !strings.Contains(summary, ".env") || !strings.Contains(summary, "large.bin") {
					t.Fatal(summary)
				}
				if files := mustGit(t, remote, "ls-tree", "-r", "--name-only", tip); strings.Contains(files, ".env") || strings.Contains(files, "large.bin") || !strings.Contains(files, "*") {
					t.Fatal(files)
				}
				return
			}
			waitUntil(t, func() bool { rec, _ := readRemoteSubagentRecord("run-1"); return rec.Ended }, "first conversation not retained")
			commitFile(t, parent, "fresh", "fresh", "new checkpoint")
			_, fresh := prepare("run-2")
			r.stub.claim["resumeOf"] = "run-1"
			for _, name := range []string{"started", "finish"} {
				if err := os.Remove(filepath.Join(r.marks, name)); err != nil {
					t.Fatal(err)
				}
			}
			remoteSubagents.onHeartbeat(r.t, []string{"run-2"}, nil, false)
			waitUntil(t, func() bool { return r.marked("started") }, "resume did not start")
			if got := mustGit(t, tree, "rev-parse", "HEAD"); got != fresh {
				t.Fatalf("resume HEAD %s, want %s at %s", got, fresh, tree)
			}
			writeTestFile(t, filepath.Join(r.marks, "finish"), "")
			if end := r.stub.awaitEnd(t); end["status"] != subagentStatusDone {
				t.Fatal(end)
			}
		})
	}
}
