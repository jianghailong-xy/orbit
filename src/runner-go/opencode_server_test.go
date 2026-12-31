package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type fakeOpenCodeServerRecord struct {
	PID                  int      `json:"pid"`
	URL                  string   `json:"url"`
	PWD                  string   `json:"pwd"`
	XDGConfigHome        string   `json:"xdgConfigHome"`
	ConfigContent        string   `json:"configContent"`
	DisableProjectConfig string   `json:"disableProjectConfig"`
	SessionID            string   `json:"sessionId"`
	Username             string   `json:"username"`
	Password             string   `json:"password"`
	OpenCodePassword     string   `json:"openCodePassword"`
	Args                 []string `json:"args"`
}

type fakeOpenCodeRunRecord struct {
	Mode             string   `json:"mode"`
	AttachURL        string   `json:"attachUrl"`
	Agent            string   `json:"agent"`
	Session          string   `json:"session"`
	Args             []string `json:"args"`
	PWD              string   `json:"pwd"`
	XDGConfigHome    string   `json:"xdgConfigHome"`
	Prompt           string   `json:"prompt"`
	Password         string   `json:"password"`
	OpenCodePassword string   `json:"openCodePassword"`
}

// TestOpenCode2FakeHelper acts as a realistic fake OpenCode 2 binary when invoked
// by writeFakeOpenCode2Bin with ORBIT_TEST_OPENCODE2_HELPER=1.
func TestOpenCode2FakeHelper(t *testing.T) {
	if os.Getenv("ORBIT_TEST_OPENCODE2_HELPER") != "1" {
		return
	}
	var args []string
	for i, a := range os.Args {
		if a == "--" {
			args = os.Args[i+1:]
			break
		}
	}
	os.Exit(runFakeOpenCode2Helper(args))
}

func runFakeOpenCode2Helper(args []string) int {
	if len(args) == 0 {
		fmt.Fprintln(os.Stderr, "missing opencode subcommand")
		return 2
	}
	if args[0] == "--version" {
		fmt.Println("opencode v2.4.4")
		return 0
	}
	stateDir := os.Getenv("FAKE_STATE_DIR")
	switch args[0] {
	case "serve":
		return runFakeOpenCode2Serve(args[1:], stateDir)
	case "run":
		return runFakeOpenCode2Run(args[1:], stateDir)
	default:
		fmt.Fprintf(os.Stderr, "unexpected subcommand: %s\n", args[0])
		return 2
	}
}

func runFakeOpenCode2Serve(args []string, stateDir string) int {
	pid := os.Getpid()
	if stateDir != "" {
		_ = appendLine(filepath.Join(stateDir, "serve-pids.log"), fmt.Sprintf("%d", pid))
	}
	switch os.Getenv("FAKE_SERVE_MODE") {
	case "fail":
		fmt.Fprintln(os.Stderr, "serve boot failure")
		return 1
	case "hang":
		select {}
	}

	if fuse := os.Getenv("FAKE_SERVE_ESCAPED_FUSE"); fuse != "" {
		spawnFakeEscapedDescendant(fuse, os.Getenv("FAKE_SERVE_ESCAPED_LEAK"))
	}

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen failed: %v\n", err)
		return 1
	}
	defer ln.Close()

	listenURL := "http://" + ln.Addr().String()
	wantUser := os.Getenv("OPENCODE_SERVER_USERNAME")
	if wantUser == "" {
		wantUser = openCodeServerUsername
	}
	// OpenCode 2.5+ resolves OPENCODE_PASSWORD before OPENCODE_SERVER_PASSWORD.
	wantPass := os.Getenv("OPENCODE_PASSWORD")
	if wantPass == "" {
		wantPass = os.Getenv("OPENCODE_SERVER_PASSWORD")
	}
	pwd, _ := os.Getwd()

	rec := fakeOpenCodeServerRecord{
		PID:                  pid,
		URL:                  listenURL,
		PWD:                  pwd,
		XDGConfigHome:        os.Getenv("XDG_CONFIG_HOME"),
		ConfigContent:        os.Getenv("OPENCODE_CONFIG_CONTENT"),
		DisableProjectConfig: os.Getenv("OPENCODE_DISABLE_PROJECT_CONFIG"),
		SessionID:            os.Getenv("ORBIT_SESSION_ID"),
		Username:             wantUser,
		Password:             os.Getenv("OPENCODE_SERVER_PASSWORD"),
		OpenCodePassword:     os.Getenv("OPENCODE_PASSWORD"),
		Args:                 args,
	}
	if stateDir != "" {
		if raw, err := json.Marshal(rec); err == nil {
			tmp := filepath.Join(stateDir, fmt.Sprintf("serve-%d.json.tmp", pid))
			dst := filepath.Join(stateDir, fmt.Sprintf("serve-%d.json", pid))
			if os.WriteFile(tmp, raw, 0o600) == nil {
				_ = os.Rename(tmp, dst)
			}
		}
	}

	var turnCount atomic.Int32
	mux := http.NewServeMux()
	var infoCount atomic.Int32
	mux.HandleFunc("/api/info", func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != wantUser || pass != wantPass {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		count := infoCount.Add(1)
		if stateDir != "" {
			_ = appendLine(filepath.Join(stateDir, "info.log"), fmt.Sprint(count))
		}
		switch os.Getenv("FAKE_SERVE_MODE") {
		case "info_delayed":
			if count < 3 {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
		case "info_404":
			w.WriteHeader(http.StatusNotFound)
			return
		case "info_500":
			w.WriteHeader(http.StatusInternalServerError)
			return
		case "info_401":
			w.WriteHeader(http.StatusUnauthorized)
			return
		case "info_403":
			w.WriteHeader(http.StatusForbidden)
			return
		case "info_hang":
			<-r.Context().Done()
			return
		}
		w.WriteHeader(http.StatusOK)
	})
	mux.HandleFunc("/turn", func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != wantUser || pass != wantPass {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte("unauthorized"))
			return
		}
		var req struct {
			Prompt string `json:"prompt"`
			Agent  string `json:"agent"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		count := turnCount.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{
			"serverPid":     pid,
			"url":           listenURL,
			"turnCount":     count,
			"pwd":           pwd,
			"xdgConfigHome": rec.XDGConfigHome,
			"sessionId":     rec.SessionID,
			"agent":         req.Agent,
			"prompt":        req.Prompt,
		})
	})

	serveFakeOpenCodeBackground(mux)

	var sessionCount atomic.Int32
	mux.HandleFunc("/api/session", func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != wantUser || pass != wantPass {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if os.Getenv("FAKE_SESSION_CREATE_MODE") == "hang" {
			<-r.Context().Done()
			return
		}
		var req struct {
			Title string `json:"title"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		id := fmt.Sprintf("ses_created_%d_%d", pid, sessionCount.Add(1))
		if stateDir != "" {
			raw, _ := json.Marshal(map[string]string{"id": id, "title": req.Title})
			_ = appendLine(filepath.Join(stateDir, "sessions.jsonl"), string(raw))
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"data": map[string]string{"id": id, "title": req.Title}})
	})

	srv := &http.Server{Handler: mux}
	go func() {
		_ = srv.Serve(ln)
	}()

	fmt.Printf("server listening on %s\n", listenURL)
	_ = os.Stdout.Sync()
	select {}
}

func runFakeOpenCode2Run(args []string, stateDir string) int {
	var attachURL, agentName, sessionID string
	standalone := false
	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--standalone":
			standalone = true
		case arg == "--attach" || strings.HasPrefix(arg, "--attach="):
			fmt.Fprintln(os.Stderr, "ERROR\n  Unrecognized flag: --attach in command opencode run")
			return 1
		case strings.HasPrefix(arg, "--server="):
			attachURL = strings.TrimPrefix(arg, "--server=")
		case arg == "--server" && i+1 < len(args):
			i++
			attachURL = args[i]
		case strings.HasPrefix(arg, "--agent="):
			agentName = strings.TrimPrefix(arg, "--agent=")
		case strings.HasPrefix(arg, "--session="):
			sessionID = strings.TrimPrefix(arg, "--session=")
		}
	}
	promptBytes, _ := io.ReadAll(os.Stdin)
	prompt := strings.TrimSpace(string(promptBytes))
	pwd, _ := os.Getwd()

	mode := "unknown"
	if attachURL != "" && standalone {
		fmt.Fprintln(os.Stderr, "--server and --standalone cannot be combined")
		return 2
	}
	if attachURL != "" {
		mode = "attach"
	} else if standalone {
		mode = "standalone"
	}

	if stateDir != "" {
		rec := fakeOpenCodeRunRecord{
			Mode:             mode,
			AttachURL:        attachURL,
			Agent:            agentName,
			Session:          sessionID,
			Args:             args,
			PWD:              pwd,
			XDGConfigHome:    os.Getenv("XDG_CONFIG_HOME"),
			Prompt:           prompt,
			Password:         os.Getenv("OPENCODE_SERVER_PASSWORD"),
			OpenCodePassword: os.Getenv("OPENCODE_PASSWORD"),
		}
		if raw, err := json.Marshal(rec); err == nil {
			_ = appendLine(filepath.Join(stateDir, "runs.jsonl"), string(raw))
		}
	}

	if mode == "attach" {
		switch os.Getenv("FAKE_ATTACH_MODE") {
		case "fail":
			fmt.Fprintln(os.Stderr, "attach rejected by server")
			return 1
		case "json_attach_error", "json_attach_error_exit_zero":
			fmt.Fprintln(os.Stderr, "attach diagnostic")
			fmt.Printf(`{"type":"error","sessionID":"","error":{"type":"unknown","message":"Could not reach server at %s: The operation timed out."}}`+"\n", attachURL)
			if os.Getenv("FAKE_ATTACH_MODE") == "json_attach_error_exit_zero" {
				return 0
			}
			return 1
		case "empty_session_model_error":
			fmt.Println(`{"type":"error","sessionID":"","error":{"type":"unknown","message":"Model not found"}}`)
			return 1
		case "model_error":
			fmt.Println(`{"type":"error","sessionID":"ses_auth_err","error":{"name":"ProviderAuthError","data":{"message":"invalid api key"}}}`)
			return 1
		case "silent", "stderr_only", "quota_hang":
			return runFakeOpenCodeHang(os.Getenv("FAKE_ATTACH_MODE"), stateDir, sessionID)
		case "background":
			return runFakeOpenCodeBackground(attachURL, sessionID, prompt)
		}
		payload, _ := json.Marshal(map[string]string{
			"prompt": prompt,
			"agent":  agentName,
		})
		req, err := http.NewRequest(http.MethodPost, attachURL+"/turn", bytes.NewReader(payload))
		if err != nil {
			fmt.Fprintf(os.Stderr, "attach request build failed: %v\n", err)
			return 1
		}
		user := os.Getenv("OPENCODE_SERVER_USERNAME")
		if user == "" {
			user = openCodeServerUsername
		}
		pass := os.Getenv("OPENCODE_PASSWORD")
		if pass == "" {
			pass = os.Getenv("OPENCODE_SERVER_PASSWORD")
		}
		req.SetBasicAuth(user, pass)
		req.Header.Set("Content-Type", "application/json")
		resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
		if err != nil {
			fmt.Fprintf(os.Stderr, "attach connect failed: %v\n", err)
			return 1
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			body, _ := io.ReadAll(resp.Body)
			fmt.Fprintf(os.Stderr, "attach HTTP %d: %s\n", resp.StatusCode, strings.TrimSpace(string(body)))
			return 1
		}
		var reply struct {
			ServerPID int    `json:"serverPid"`
			URL       string `json:"url"`
			TurnCount int    `json:"turnCount"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&reply); err != nil {
			fmt.Fprintf(os.Stderr, "attach decode failed: %v\n", err)
			return 1
		}
		rtSession := sessionID
		if rtSession == "" {
			rtSession = fmt.Sprintf("ses_srv_%d", reply.ServerPID)
		}
		text := fmt.Sprintf("attach:pid=%d:count=%d:url=%s:prompt=%s", reply.ServerPID, reply.TurnCount, reply.URL, prompt)
		emitFakeOpenCodeTurnJSON(rtSession, text)
		return 0
	}

	if mode == "standalone" {
		rtSession := sessionID
		if rtSession == "" {
			rtSession = "ses_standalone"
		}
		emitFakeOpenCodeTurnJSON(rtSession, "standalone:prompt="+prompt)
		return 0
	}

	fmt.Fprintln(os.Stderr, "missing --server or --standalone")
	return 2
}

func emitFakeOpenCodeTurnJSON(sessionID, text string) {
	ev1, _ := json.Marshal(map[string]interface{}{
		"type":      "step_start",
		"sessionID": sessionID,
		"part":      map[string]interface{}{"type": "step-start"},
	})
	ev2, _ := json.Marshal(map[string]interface{}{
		"type":      "text",
		"sessionID": sessionID,
		"part":      map[string]interface{}{"type": "text", "text": text},
	})
	ev3, _ := json.Marshal(map[string]interface{}{
		"type":      "step_finish",
		"sessionID": sessionID,
		"part": map[string]interface{}{
			"type":   "step-finish",
			"cost":   0,
			"tokens": map[string]interface{}{"total": 4, "input": 2, "output": 2, "reasoning": 0, "cache": map[string]interface{}{"read": 0, "write": 0}},
		},
	})
	fmt.Println(string(ev1))
	fmt.Println(string(ev2))
	fmt.Println(string(ev3))
}

func appendLine(path, line string) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = fmt.Fprintln(f, line)
	return err
}

func writeFakeOpenCode2Bin(t *testing.T, binDir string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	script := fmt.Sprintf("ORBIT_TEST_OPENCODE2_HELPER=1 exec %s -test.run=^TestOpenCode2FakeHelper$ -- \"$@\"", shellQuote(exe))
	return writeFakeBin(t, binDir, providerOpenCode, script)
}

func readFakeServePIDs(t *testing.T, stateDir string) []int {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(stateDir, "serve-pids.log"))
	if err != nil {
		return nil
	}
	var pids []int
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var pid int
		if _, err := fmt.Sscanf(line, "%d", &pid); err == nil && pid > 0 {
			pids = append(pids, pid)
		}
	}
	return pids
}

func readFakeServerRecord(t *testing.T, stateDir string, pid int) fakeOpenCodeServerRecord {
	t.Helper()
	path := filepath.Join(stateDir, fmt.Sprintf("serve-%d.json", pid))
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read server record %s: %v", path, err)
	}
	var rec fakeOpenCodeServerRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatalf("decode server record %s: %v", path, err)
	}
	return rec
}

func readFakeRunRecords(t *testing.T, stateDir string) []fakeOpenCodeRunRecord {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(stateDir, "runs.jsonl"))
	if err != nil {
		return nil
	}
	var out []fakeOpenCodeRunRecord
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var rec fakeOpenCodeRunRecord
		if err := json.Unmarshal([]byte(line), &rec); err != nil {
			t.Fatalf("decode run record %q: %v", line, err)
		}
		out = append(out, rec)
	}
	return out
}

func waitForPIDDead(t *testing.T, pid int, desc string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if !processAlive(pid) {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("%s (pid %d) was not reaped within 5s", desc, pid)
}

func startScriptedInboxServer(t *testing.T, sessionID string) (*httptest.Server, chan RunInboxResponse) {
	t.Helper()
	ch := make(chan RunInboxResponse, 32)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/runner/sessions/"+sessionID+"/inbox" {
			http.NotFound(w, r)
			return
		}
		select {
		case resp := <-ch:
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(resp)
		case <-r.Context().Done():
			return
		}
	}))
	t.Cleanup(srv.Close)
	return srv, ch
}

func TestOpenCode2CommandArgsWithAttach(t *testing.T) {
	job := &ClaimedSession{
		Title: "Warm turn",
		Agent: AgentExecConfig{Model: "opencode/flash", Effort: "high", PermissionMode: "auto"},
	}
	args := openCodeCommandArgsWithAttach(job, "/repo", []string{"/tmp/a.png"}, "orbit-abc", 2, "http://127.0.0.1:43210")
	if args[0] != "run" || !hasArgValue(args, "--server", "http://127.0.0.1:43210") {
		t.Fatalf("attached args = %v", args)
	}
	if hasOption(args, "--attach") || hasOption(args, "--standalone") {
		t.Fatalf("attached args must not include --attach or --standalone: %v", args)
	}
	if !hasArgValue(args, "--format", "json") || !hasArg(args, "--thinking") || !hasArgValue(args, "--agent", "orbit-abc") || !hasArg(args, "--dangerously-skip-permissions") || !hasArgValue(args, "--file", "/tmp/a.png") {
		t.Fatalf("attached args missing expected options: %v", args)
	}

	// OpenCode 1 ignores attachURL and keeps --pure and --dir.
	v1Args := openCodeCommandArgsWithAttach(job, "/repo", nil, "orbit-abc", 1, "http://127.0.0.1:43210")
	if !hasArg(v1Args, "--pure") || !hasArgValue(v1Args, "--dir", "/repo") || hasOption(v1Args, "--server") || hasOption(v1Args, "--attach") {
		t.Fatalf("OpenCode 1 args = %v", v1Args)
	}
}

func TestOpenCodeLoopbackURLValidation(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want string
	}{
		{"server listening on http://127.0.0.1:46295", "http://127.0.0.1:46295"},
		{"http://127.0.0.1:8080/ready", "http://127.0.0.1:8080"},
		{"server listening on http://127.0.0.1:0", ""},
		{"server listening on http://127.0.0.1:99999", ""},
		{"server listening on http://0.0.0.0:4096", ""},
		{"server listening on http://10.0.0.2:4096", ""},
		{"no url here", ""},
	} {
		if got := openCodeLoopbackURL(tc.in); got != tc.want {
			t.Errorf("openCodeLoopbackURL(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestOpenCode2MultiTurnReusesPerSessionLoopbackServer(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir := t.TempDir()
	scratchDir := t.TempDir()
	stateDir := t.TempDir()

	api, inbox := startScriptedInboxServer(t, "sess-reuse")
	completed := make(chan TurnCompleteRequest, 8)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-reuse",
		Title:     "Multi-turn test",
		Agent: AgentExecConfig{
			PermissionMode: "dontAsk",
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDir,
				"OPENCODE_CONFIG_CONTENT": `{"theme":"reuse-theme"}`,
			},
		},
	}

	done := make(chan struct{})
	var status string
	var ended bool
	go func() {
		defer close(done)
		status, ended, _ = runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error {
				completed <- req
				return nil
			},
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "first"}
	c1 := <-completed
	inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "second"}
	c2 := <-completed
	inbox <- RunInboxResponse{TurnID: "t3", Kind: "message", Content: "third"}
	c3 := <-completed

	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("opencode serve invocations = %d (%v), want 1 reused across 3 turns", len(pids), pids)
	}
	serverPID := pids[0]
	if !processAlive(serverPID) {
		t.Fatalf("expected warm server pid %d to still be alive before session end", serverPID)
	}
	srvRec := readFakeServerRecord(t, stateDir, serverPID)
	if srvRec.PWD != execDir {
		t.Errorf("server pwd = %q, want %q", srvRec.PWD, execDir)
	}
	if srvRec.XDGConfigHome != openCodeConfigDir(scratchDir) {
		t.Errorf("server XDG_CONFIG_HOME = %q, want %q", srvRec.XDGConfigHome, openCodeConfigDir(scratchDir))
	}
	if srvRec.DisableProjectConfig != "1" {
		t.Errorf("server OPENCODE_DISABLE_PROJECT_CONFIG = %q, want 1", srvRec.DisableProjectConfig)
	}
	if srvRec.SessionID != "sess-reuse" {
		t.Errorf("server ORBIT_SESSION_ID = %q, want sess-reuse", srvRec.SessionID)
	}
	if srvRec.Password == "" || srvRec.OpenCodePassword != srvRec.Password || srvRec.Username != openCodeServerUsername {
		t.Errorf("server auth = (%q, %q, %q), want matching non-empty OPENCODE_PASSWORD and OPENCODE_SERVER_PASSWORD for %q", srvRec.Username, srvRec.Password, srvRec.OpenCodePassword, openCodeServerUsername)
	}
	if !strings.Contains(srvRec.ConfigContent, `"theme":"reuse-theme"`) || !strings.Contains(srvRec.ConfigContent, `"share":"disabled"`) {
		t.Errorf("server OPENCODE_CONFIG_CONTENT missing expected config: %s", srvRec.ConfigContent)
	}

	for i, c := range []TurnCompleteRequest{c1, c2, c3} {
		if c.Status != stSucceeded {
			t.Fatalf("turn %d status = %q, want succeeded (%#v)", i+1, c.Status, c)
		}
		wantPrefix := fmt.Sprintf("attach:pid=%d:count=%d:url=%s:", serverPID, i+1, srvRec.URL)
		if !strings.HasPrefix(c.Result, wantPrefix) {
			t.Fatalf("turn %d result = %q, want prefix %q", i+1, c.Result, wantPrefix)
		}
	}

	runs := readFakeRunRecords(t, stateDir)
	if len(runs) != 3 {
		t.Fatalf("run invocations = %d, want 3", len(runs))
	}
	for i, r := range runs {
		if r.Mode != "attach" || r.AttachURL != srvRec.URL {
			t.Errorf("turn %d run = %#v, want attach to %s", i+1, r, srvRec.URL)
		}
		if r.Agent == "" || r.Agent != runs[0].Agent {
			t.Errorf("turn %d agent = %q, want reused server agent %q", i+1, r.Agent, runs[0].Agent)
		}
		if r.Password != srvRec.Password || r.OpenCodePassword != srvRec.Password {
			t.Errorf("turn %d attach passwords (%q, %q) did not match server password", i+1, r.Password, r.OpenCodePassword)
		}
	}
	// Turn 1's session is created through the private server before `run`, so every turn passes --session.
	wantSession := fmt.Sprintf("ses_created_%d_1", serverPID)
	for i, r := range runs {
		if r.Session != wantSession {
			t.Errorf("turn %d --session = %q, want %q", i+1, r.Session, wantSession)
		}
	}
	if c1.RuntimeSessionID != wantSession {
		t.Errorf("turn 1 runtimeSessionId = %q, want %q", c1.RuntimeSessionID, wantSession)
	}
	if raw, _ := os.ReadFile(filepath.Join(stateDir, "sessions.jsonl")); !strings.Contains(string(raw), `"title":"Multi-turn test"`) || strings.Count(string(raw), "\n") != 1 {
		t.Errorf("sessions created = %q, want one titled \"Multi-turn test\"", raw)
	}

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done
	if status != stSucceeded || !ended {
		t.Fatalf("session result = (%q, %v), want (succeeded, true)", status, ended)
	}
	waitForPIDDead(t, serverPID, "session private opencode serve")
}

func TestOpenCode2ConcurrentSessionsNeverShareServer(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDirA, scratchDirA, stateDirA := t.TempDir(), t.TempDir(), t.TempDir()
	execDirB, scratchDirB, stateDirB := t.TempDir(), t.TempDir(), t.TempDir()

	apiA, inboxA := startScriptedInboxServer(t, "sess-a")
	apiB, inboxB := startScriptedInboxServer(t, "sess-b")
	doneTurnA := make(chan TurnCompleteRequest, 8)
	doneTurnB := make(chan TurnCompleteRequest, 8)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	jobA := &ClaimedSession{
		SessionID: "sess-a",
		Agent: AgentExecConfig{
			PermissionMode: "dontAsk",
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDirA,
				"OPENCODE_CONFIG_CONTENT": `{"theme":"session-a-theme"}`,
			},
		},
	}
	jobB := &ClaimedSession{
		SessionID: "sess-b",
		Agent: AgentExecConfig{
			PermissionMode: "auto",
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDirB,
				"OPENCODE_CONFIG_CONTENT": `{"theme":"session-b-theme"}`,
			},
		},
	}

	doneSessA := make(chan struct{})
	doneSessB := make(chan struct{})
	go func() {
		defer close(doneSessA)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(apiA.URL, "token-a"),
			jobA, "", execDirA, scratchDirA,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { doneTurnA <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()
	go func() {
		defer close(doneSessB)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(apiB.URL, "token-b"),
			jobB, "", execDirB, scratchDirB,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { doneTurnB <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	// Dispatch turn 1 to both sessions concurrently.
	inboxA <- RunInboxResponse{TurnID: "a1", Kind: "message", Content: "alpha-1"}
	inboxB <- RunInboxResponse{TurnID: "b1", Kind: "message", Content: "beta-1"}
	a1 := <-doneTurnA
	b1 := <-doneTurnB

	pidsA := readFakeServePIDs(t, stateDirA)
	pidsB := readFakeServePIDs(t, stateDirB)
	if len(pidsA) != 1 || len(pidsB) != 1 {
		t.Fatalf("serve pids: A=%v B=%v, want 1 each", pidsA, pidsB)
	}
	pidA, pidB := pidsA[0], pidsB[0]
	if pidA == pidB {
		t.Fatalf("concurrent sessions shared server pid %d", pidA)
	}
	if !processAlive(pidA) || !processAlive(pidB) {
		t.Fatalf("expected both servers live concurrently: alive(A=%d)=%v alive(B=%d)=%v", pidA, processAlive(pidA), pidB, processAlive(pidB))
	}

	recA := readFakeServerRecord(t, stateDirA, pidA)
	recB := readFakeServerRecord(t, stateDirB, pidB)
	if recA.URL == recB.URL {
		t.Fatalf("concurrent sessions shared loopback URL %s", recA.URL)
	}
	if recA.Password == recB.Password {
		t.Fatalf("concurrent sessions shared server password")
	}
	if recA.PWD != execDirA || recB.PWD != execDirB {
		t.Fatalf("execDirs mismatched: A=%q (want %q), B=%q (want %q)", recA.PWD, execDirA, recB.PWD, execDirB)
	}
	if recA.XDGConfigHome != openCodeConfigDir(scratchDirA) || recB.XDGConfigHome != openCodeConfigDir(scratchDirB) {
		t.Fatalf("XDG_CONFIG_HOME mismatched: A=%q, B=%q", recA.XDGConfigHome, recB.XDGConfigHome)
	}
	if !strings.Contains(recA.ConfigContent, `"theme":"session-a-theme"`) || strings.Contains(recA.ConfigContent, "session-b-theme") {
		t.Fatalf("session A config leaked or wrong: %s", recA.ConfigContent)
	}
	if !strings.Contains(recB.ConfigContent, `"theme":"session-b-theme"`) || strings.Contains(recB.ConfigContent, "session-a-theme") {
		t.Fatalf("session B config leaked or wrong: %s", recB.ConfigContent)
	}
	if !strings.Contains(recA.ConfigContent, `"lsp":false`) || !strings.Contains(recA.ConfigContent, `"*":"deny"`) {
		t.Fatalf("session A dontAsk config missing guarded rules: %s", recA.ConfigContent)
	}
	if !strings.Contains(recB.ConfigContent, `"*":"allow"`) {
		t.Fatalf("session B auto config missing allow rule: %s", recB.ConfigContent)
	}
	if recA.DisableProjectConfig != "1" || recB.DisableProjectConfig != "1" {
		t.Fatalf("OPENCODE_DISABLE_PROJECT_CONFIG: A=%q B=%q, want 1", recA.DisableProjectConfig, recB.DisableProjectConfig)
	}

	// End session A first and prove session A's server is reaped while session B's stays warm for turn 2.
	inboxA <- RunInboxResponse{TurnID: "a2", Kind: "message", Content: "alpha-2"}
	a2 := <-doneTurnA
	inboxA <- RunInboxResponse{TurnID: "a-end", Kind: "end"}
	<-doneSessA
	waitForPIDDead(t, pidA, "session A server")

	if !processAlive(pidB) {
		t.Fatalf("ending session A killed session B's server (pid %d)", pidB)
	}
	inboxB <- RunInboxResponse{TurnID: "b2", Kind: "message", Content: "beta-2"}
	b2 := <-doneTurnB
	inboxB <- RunInboxResponse{TurnID: "b-end", Kind: "end"}
	<-doneSessB
	waitForPIDDead(t, pidB, "session B server")

	if !strings.HasPrefix(a1.Result, fmt.Sprintf("attach:pid=%d:count=1:url=%s:", pidA, recA.URL)) ||
		!strings.HasPrefix(a2.Result, fmt.Sprintf("attach:pid=%d:count=2:url=%s:", pidA, recA.URL)) {
		t.Fatalf("session A turns did not reuse A's server: a1=%q a2=%q", a1.Result, a2.Result)
	}
	if !strings.HasPrefix(b1.Result, fmt.Sprintf("attach:pid=%d:count=1:url=%s:", pidB, recB.URL)) ||
		!strings.HasPrefix(b2.Result, fmt.Sprintf("attach:pid=%d:count=2:url=%s:", pidB, recB.URL)) {
		t.Fatalf("session B turns did not reuse B's server: b1=%q b2=%q", b1.Result, b2.Result)
	}
}

func TestOpenCode2ServerReapedOnSessionCancel(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-cancel")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithCancel(context.Background())
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-cancel",
		Agent:     AgentExecConfig{Env: map[string]string{"FAKE_STATE_DIR": stateDir}},
	}
	done := make(chan string, 1)
	go func() {
		status, _, _ := runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
		done <- status
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "warm up"}
	c1 := <-completed
	if c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 || !processAlive(pids[0]) {
		t.Fatalf("expected 1 live server before cancel, got %v", pids)
	}

	cancel()
	select {
	case status := <-done:
		if status != stCancelled {
			t.Fatalf("status = %q, want cancelled", status)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("session did not return after cancel")
	}
	waitForPIDDead(t, pids[0], "cancelled session server")
}

func TestOpenCode2ServerReapedOnIdleTimeoutAndRestartsForNextTurn(t *testing.T) {
	origIdle := openCodeServerIdleTimeout
	openCodeServerIdleTimeout = 150 * time.Millisecond
	t.Cleanup(func() { openCodeServerIdleTimeout = origIdle })

	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-idle")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-idle",
		Agent:     AgentExecConfig{Env: map[string]string{"FAKE_STATE_DIR": stateDir}},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "turn-1"}
	c1 := <-completed
	if c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("serve pids after turn 1 = %v", pids)
	}
	pid1 := pids[0]

	// Wait for idle timeout to reap server 1 while the session stays open.
	waitForPIDDead(t, pid1, "idle opencode serve")

	// Turn 2 must start a fresh private server cleanly.
	inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "turn-2"}
	c2 := <-completed
	if c2.Status != stSucceeded {
		t.Fatalf("turn 2 = %#v", c2)
	}
	pids = readFakeServePIDs(t, stateDir)
	if len(pids) != 2 || pids[1] == pid1 {
		t.Fatalf("serve pids after turn 2 = %v, want 2 distinct pids", pids)
	}
	pid2 := pids[1]
	if !strings.HasPrefix(c2.Result, fmt.Sprintf("attach:pid=%d:count=1:", pid2)) {
		t.Fatalf("turn 2 result = %q, want fresh server pid %d", c2.Result, pid2)
	}

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done
	waitForPIDDead(t, pid2, "second opencode serve")
}

func TestOpenCode2ServerReapedOnPermissionAndConfigReload(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-reload")
	completed := make(chan TurnCompleteRequest, 8)
	reloaded := make(chan struct{}, 8)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-reload",
		Agent: AgentExecConfig{
			PermissionMode: "dontAsk",
			Env: map[string]string{
				"FAKE_STATE_DIR":          stateDir,
				"OPENCODE_CONFIG_CONTENT": `{"theme":"v1"}`,
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(typ string, payload map[string]interface{}) {
				if typ == evSystem && payload["reason"] == "config_changed" {
					reloaded <- struct{}{}
				}
			},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "m1"}
	if c1 := <-completed; c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}
	pid1 := readFakeServePIDs(t, stateDir)[0]
	if !processAlive(pid1) {
		t.Fatalf("server 1 (pid %d) not alive", pid1)
	}

	// Permission mode change tears down server 1 immediately.
	inbox <- RunInboxResponse{TurnID: "r1", Kind: "reload", Content: `{"permissionMode":"auto"}`}
	<-reloaded
	waitForPIDDead(t, pid1, "server 1 after permission reload")

	inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "m2"}
	if c2 := <-completed; c2.Status != stSucceeded {
		t.Fatalf("turn 2 = %#v", c2)
	}
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 2 {
		t.Fatalf("serve pids after permission reload = %v, want 2", pids)
	}
	pid2 := pids[1]
	rec2 := readFakeServerRecord(t, stateDir, pid2)
	if !strings.Contains(rec2.ConfigContent, `"*":"allow"`) {
		t.Fatalf("server 2 did not inherit auto permission mode: %s", rec2.ConfigContent)
	}

	// Provider/config env change tears down server 2 immediately.
	inbox <- RunInboxResponse{
		TurnID: "r2",
		Kind:   "reload",
		Env: map[string]string{
			"FAKE_STATE_DIR":          stateDir,
			"OPENCODE_CONFIG_CONTENT": `{"theme":"v2"}`,
		},
	}
	<-reloaded
	waitForPIDDead(t, pid2, "server 2 after config env reload")

	inbox <- RunInboxResponse{TurnID: "t3", Kind: "message", Content: "m3"}
	if c3 := <-completed; c3.Status != stSucceeded {
		t.Fatalf("turn 3 = %#v", c3)
	}
	pids = readFakeServePIDs(t, stateDir)
	if len(pids) != 3 {
		t.Fatalf("serve pids after env reload = %v, want 3", pids)
	}
	pid3 := pids[2]
	rec3 := readFakeServerRecord(t, stateDir, pid3)
	if !strings.Contains(rec3.ConfigContent, `"theme":"v2"`) {
		t.Fatalf("server 3 did not inherit updated OPENCODE_CONFIG_CONTENT: %s", rec3.ConfigContent)
	}

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done
	waitForPIDDead(t, pid3, "server 3 after end")
}

func TestOpenCode2ServerRotatesWhenWorkspaceSymlinksChange(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, outside, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-symlink")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-symlink",
		Agent: AgentExecConfig{
			PermissionMode: "dontAsk",
			Env:            map[string]string{"FAKE_STATE_DIR": stateDir},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "before-link"}
	if c1 := <-completed; c1.Status != stSucceeded {
		t.Fatalf("turn 1 = %#v", c1)
	}
	pid1 := readFakeServePIDs(t, stateDir)[0]

	// Adding an escaping symlink between turns changes the guarded permission map,
	// so the fingerprint check must reap server 1 and launch a fresh server with the
	// new path denied.
	if err := os.Symlink(outside, filepath.Join(execDir, "escape")); err != nil {
		t.Fatal(err)
	}
	inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "after-link"}
	if c2 := <-completed; c2.Status != stSucceeded {
		t.Fatalf("turn 2 = %#v", c2)
	}
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 2 || pids[1] == pid1 {
		t.Fatalf("serve pids = %v, want server rotation after escaping symlink appeared", pids)
	}
	waitForPIDDead(t, pid1, "rotated server 1")
	rec2 := readFakeServerRecord(t, stateDir, pids[1])
	if !strings.Contains(rec2.ConfigContent, `"escape":"deny"`) {
		t.Fatalf("server 2 config missing denied escaping symlink: %s", rec2.ConfigContent)
	}

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done
	waitForPIDDead(t, pids[1], "server 2 after end")
}

func TestOpenCode2ServerStartupReadinessAndFallback(t *testing.T) {
	for _, tc := range []struct {
		name       string
		serveMode  string
		timeout    time.Duration
		wantProbes int
		wantAttach bool
	}{
		{name: "serve_exits_nonzero", serveMode: "fail", timeout: 5 * time.Second},
		{name: "serve_times_out", serveMode: "hang", timeout: 150 * time.Millisecond},
		{name: "delayed_readiness", serveMode: "info_delayed", timeout: 5 * time.Second, wantProbes: 3, wantAttach: true},
		{name: "pre_2_5_ready", serveMode: "info_404", timeout: 5 * time.Second, wantProbes: 1, wantAttach: true},
		{name: "boot_failure", serveMode: "info_500", timeout: 5 * time.Second, wantProbes: 1},
		{name: "auth_failure", serveMode: "info_401", timeout: 5 * time.Second, wantProbes: 1},
		{name: "forbidden", serveMode: "info_403", timeout: 5 * time.Second, wantProbes: 1},
		{name: "readiness_timeout", serveMode: "info_hang", timeout: time.Second, wantProbes: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			origStartTimeout := openCodeServerStartTimeout
			openCodeServerStartTimeout = tc.timeout
			t.Cleanup(func() { openCodeServerStartTimeout = origStartTimeout })

			binDir := t.TempDir()
			writeFakeOpenCode2Bin(t, binDir)
			t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

			execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
			api, inbox := startScriptedInboxServer(t, "sess-fb-"+tc.name)
			completed := make(chan TurnCompleteRequest, 4)

			var emittedErrors []map[string]interface{}
			var evMu sync.Mutex

			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			defer cancel()
			shutdownCtx, stop := context.WithCancel(context.Background())
			defer stop()

			job := &ClaimedSession{
				SessionID: "sess-fb-" + tc.name,
				Agent: AgentExecConfig{
					Env: map[string]string{
						"FAKE_STATE_DIR":  stateDir,
						"FAKE_SERVE_MODE": tc.serveMode,
					},
				},
			}
			done := make(chan struct{})
			go func() {
				defer close(done)
				runOpenCodeSessionProcess(
					ctx, shutdownCtx, NewTransport(api.URL, "token"),
					job, "", execDir, scratchDir,
					func(typ string, payload map[string]interface{}) {
						if typ == evError {
							evMu.Lock()
							emittedErrors = append(emittedErrors, payload)
							evMu.Unlock()
						}
					},
					func(string, string, map[string]interface{}) {},
					func(string) {}, false, nil,
					func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
					func(context.Context) bool { return true },
					func(error) {},
				)
			}()

			start := time.Now()
			inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "fallback-prompt"}
			c1 := <-completed
			elapsed := time.Since(start)
			wantMode := "standalone"
			if tc.wantAttach {
				wantMode = "attach"
			}
			if c1.Status != stSucceeded || !strings.HasPrefix(c1.Result, wantMode+":") {
				t.Fatalf("turn 1 = %#v, want successful %s", c1, wantMode)
			}
			pids := readFakeServePIDs(t, stateDir)
			if len(pids) != 1 {
				t.Fatalf("serve pids = %v, want exactly 1", pids)
			}
			if !tc.wantAttach && processAlive(pids[0]) {
				t.Fatalf("server %d still alive after fallback", pids[0])
			}
			if tc.wantProbes > 0 {
				raw, err := os.ReadFile(filepath.Join(stateDir, "info.log"))
				if err != nil || len(strings.Fields(string(raw))) != tc.wantProbes {
					t.Fatalf("readiness probes = %q (%v), want %d", raw, err, tc.wantProbes)
				}
				if tc.serveMode == "info_hang" {
					if elapsed < tc.timeout || elapsed > tc.timeout+2*time.Second {
						t.Fatalf("readiness timeout took %s, budget %s", elapsed, tc.timeout)
					}
				} else if elapsed >= tc.timeout {
					t.Fatalf("readiness result took %s, want before %s budget", elapsed, tc.timeout)
				}
			}
			inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
			<-done

			evMu.Lock()
			errCount := len(emittedErrors)
			evMu.Unlock()
			if errCount != 0 {
				t.Fatalf("transparent fallback emitted unexpected errors: %#v", emittedErrors)
			}
			for _, pid := range readFakeServePIDs(t, stateDir) {
				waitForPIDDead(t, pid, "failed/hung opencode serve")
			}
			runs := readFakeRunRecords(t, stateDir)
			if len(runs) != 1 || runs[0].Mode != wantMode {
				t.Fatalf("runs = %#v, want 1 %s run", runs, wantMode)
			}
		})
	}
}

func TestOpenCode2FallsBackToStandaloneOnAttachFailure(t *testing.T) {
	for _, mode := range []string{"fail", "json_attach_error", "json_attach_error_exit_zero"} {
		t.Run(mode, func(t *testing.T) {
			testOpenCode2AttachFallback(t, mode)
		})
	}
}

func testOpenCode2AttachFallback(t *testing.T, mode string) {
	t.Helper()
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-attach-fb")
	completed := make(chan TurnCompleteRequest, 4)

	var emittedErrors []map[string]interface{}
	var emittedStderr []string
	var evMu sync.Mutex

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-attach-fb",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":   stateDir,
				"FAKE_ATTACH_MODE": mode,
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(typ string, payload map[string]interface{}) {
				evMu.Lock()
				defer evMu.Unlock()
				if typ == evError {
					emittedErrors = append(emittedErrors, payload)
				}
				if line, ok := payload["stderr"].(string); ok {
					emittedStderr = append(emittedStderr, line)
				}
			},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "recover-me"}
	c1 := <-completed
	if c1.Status != stSucceeded || c1.Result != "standalone:prompt=recover-me" {
		t.Fatalf("turn 1 = %#v, want transparent standalone fallback", c1)
	}
	// The private server must already be reaped right after attach failed, even before session end.
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("serve pids = %v, want 1", pids)
	}
	waitForPIDDead(t, pids[0], "server after attach failure")

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done

	evMu.Lock()
	errCount := len(emittedErrors)
	evMu.Unlock()
	if strings.Contains(strings.Join(emittedStderr, ""), "attach diagnostic") {
		t.Fatalf("transparent attach fallback emitted buffered stderr: %v", emittedStderr)
	}
	if errCount != 0 {
		t.Fatalf("transparent attach fallback emitted unexpected errors: %#v", emittedErrors)
	}
	runs := readFakeRunRecords(t, stateDir)
	if len(runs) != 2 || runs[0].Mode != "attach" || runs[1].Mode != "standalone" {
		t.Fatalf("runs = %#v, want [attach, standalone]", runs)
	}
}

func TestOpenCode2FallsBackToStandaloneOnlyForMatchingAttachError(t *testing.T) {
	const url = "http://127.0.0.1:1234"
	const runtimeID = "ses_existing"
	for _, tc := range []struct {
		name, attachURL, sessionID, eventType, message string
		match                                          bool
	}{
		{"exact URL", url, "", "error", "Could not reach server at " + url, true},
		{"timeout", url, "", "error", "Could not reach server at " + url + ": The operation timed out.", true},
		{"resumed session", url, runtimeID, "error", "Server at " + url + " is unavailable", true},
		{"other session", url, "ses_other", "error", "Could not reach server at " + url, false},
		{"other port", url, "", "error", "Could not reach server at " + url + "5: timeout", false},
		{"other path", url, "", "error", "Server at " + url + "/other is unavailable", false},
		{"model", url, "", "error", "Model not found", false},
		{"variant", url, "", "error", "Variant unavailable", false},
		{"file", url, "", "error", "File not found", false},
		{"standalone", "", "", "error", "Could not reach server at " + url, false},
		{"other event", url, "", "text", "Could not reach server at " + url, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			event := map[string]interface{}{
				"type":      tc.eventType,
				"sessionID": tc.sessionID,
				"error":     map[string]interface{}{"type": "unknown", "message": tc.message},
			}
			want := ""
			if tc.match {
				want = tc.message
			}
			if got := openCodeAttachError(event, tc.attachURL, runtimeID); got != want {
				t.Fatalf("openCodeAttachError = %q, want %q", got, want)
			}
		})
	}
}

func TestOpenCode2DoesNotFallbackAfterTurnErrorEvent(t *testing.T) {
	testOpenCode2NoFallback(t, "model_error", "Failed to authenticate")
}

func TestOpenCode2DoesNotFallbackOnEmptySessionModelError(t *testing.T) {
	testOpenCode2NoFallback(t, "empty_session_model_error", "Model not found")
}

func testOpenCode2NoFallback(t *testing.T, mode, wantError string) {
	t.Helper()
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))

	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-model-err")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-model-err",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":   stateDir,
				"FAKE_ATTACH_MODE": mode,
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "auth-fail"}
	c1 := <-completed
	if c1.Status != stFailed || !strings.Contains(c1.Result, wantError) {
		t.Fatalf("turn 1 = %#v, want failed error %q without standalone retry", c1, wantError)
	}

	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done

	runs := readFakeRunRecords(t, stateDir)
	if len(runs) != 1 || runs[0].Mode != "attach" {
		t.Fatalf("runs = %#v, want exactly 1 attach run (no fallback after JSON error event)", runs)
	}
}

func TestOpenCode2ServerAuthOverridesAmbientPasswordAndIsolatesStandaloneFallback(t *testing.T) {
	binDir := t.TempDir()
	writeFakeOpenCode2Bin(t, binDir)
	t.Setenv("PATH", binDir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("OPENCODE_PASSWORD", "ambient-host-secret")

	// Part A: ambient OPENCODE_PASSWORD in both host and agent env must be overridden
	// by the private server's per-session password on both serve and run --server=.
	execDir, scratchDir, stateDir := t.TempDir(), t.TempDir(), t.TempDir()
	api, inbox := startScriptedInboxServer(t, "sess-ambient-pw")
	completed := make(chan TurnCompleteRequest, 4)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	shutdownCtx, stop := context.WithCancel(context.Background())
	defer stop()

	job := &ClaimedSession{
		SessionID: "sess-ambient-pw",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":    stateDir,
				"OPENCODE_PASSWORD": "ambient-agent-secret",
			},
		},
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(api.URL, "token"),
			job, "", execDir, scratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { completed <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	inbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "first"}
	c1 := <-completed
	inbox <- RunInboxResponse{TurnID: "t2", Kind: "message", Content: "second"}
	c2 := <-completed
	inbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-done

	if c1.Status != stSucceeded || c2.Status != stSucceeded {
		t.Fatalf("turns failed with ambient OPENCODE_PASSWORD: c1=%#v c2=%#v", c1, c2)
	}
	pids := readFakeServePIDs(t, stateDir)
	if len(pids) != 1 {
		t.Fatalf("serve pids = %v, want 1", pids)
	}
	srvRec := readFakeServerRecord(t, stateDir, pids[0])
	if srvRec.Password == "" || srvRec.Password == "ambient-host-secret" || srvRec.Password == "ambient-agent-secret" {
		t.Fatalf("server password was not freshly generated: %q", srvRec.Password)
	}
	if srvRec.OpenCodePassword != srvRec.Password {
		t.Fatalf("server OPENCODE_PASSWORD=%q != OPENCODE_SERVER_PASSWORD=%q", srvRec.OpenCodePassword, srvRec.Password)
	}
	for i, r := range readFakeRunRecords(t, stateDir) {
		if r.Mode != "attach" || r.OpenCodePassword != srvRec.Password || r.Password != srvRec.Password {
			t.Fatalf("turn %d run record did not use generated server password: %#v", i+1, r)
		}
	}

	// Part B: when attach fails and falls back to --standalone, baseEnv must not have
	// been mutated in place with the private server's generated password.
	fbExecDir, fbScratchDir, fbStateDir := t.TempDir(), t.TempDir(), t.TempDir()
	fbAPI, fbInbox := startScriptedInboxServer(t, "sess-fb-no-pw-leak")
	fbCompleted := make(chan TurnCompleteRequest, 4)

	fbJob := &ClaimedSession{
		SessionID: "sess-fb-no-pw-leak",
		Agent: AgentExecConfig{
			Env: map[string]string{
				"FAKE_STATE_DIR":   fbStateDir,
				"FAKE_ATTACH_MODE": "fail",
			},
		},
	}
	fbDone := make(chan struct{})
	go func() {
		defer close(fbDone)
		runOpenCodeSessionProcess(
			ctx, shutdownCtx, NewTransport(fbAPI.URL, "token"),
			fbJob, "", fbExecDir, fbScratchDir,
			func(string, map[string]interface{}) {},
			func(string, string, map[string]interface{}) {},
			func(string) {}, false, nil,
			func(req TurnCompleteRequest, _ ...context.Context) error { fbCompleted <- req; return nil },
			func(context.Context) bool { return true },
			func(error) {},
		)
	}()

	fbInbox <- RunInboxResponse{TurnID: "t1", Kind: "message", Content: "fallback"}
	fb1 := <-fbCompleted
	fbInbox <- RunInboxResponse{TurnID: "end1", Kind: "end"}
	<-fbDone

	if fb1.Status != stSucceeded {
		t.Fatalf("fallback turn failed: %#v", fb1)
	}
	fbPIDs := readFakeServePIDs(t, fbStateDir)
	if len(fbPIDs) != 1 {
		t.Fatalf("fallback serve pids = %v, want 1", fbPIDs)
	}
	fbSrvRec := readFakeServerRecord(t, fbStateDir, fbPIDs[0])
	fbRuns := readFakeRunRecords(t, fbStateDir)
	if len(fbRuns) != 2 || fbRuns[0].Mode != "attach" || fbRuns[1].Mode != "standalone" {
		t.Fatalf("fallback runs = %#v, want [attach, standalone]", fbRuns)
	}
	if fbRuns[1].Password == fbSrvRec.Password || fbRuns[1].OpenCodePassword == fbSrvRec.Password {
		t.Fatalf("standalone fallback leaked private server password: %#v", fbRuns[1])
	}
}

// spawnFakeEscapedDescendant is overridden on Unix (opencode_server_unix_test.go) to spawn
// a detached setsid child for process-tree teardown tests.
var spawnFakeEscapedDescendant = func(fusePath, leakPath string) {
	_ = exec.Command // keep import balanced if unused on non-unix
}
