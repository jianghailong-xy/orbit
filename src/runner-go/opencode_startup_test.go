package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// runFakeOpenCodeHang is the fake OpenCode 2 `run` that never gives an output event (FAKE_ATTACH_MODE):
//   - silent: nothing at all;
//   - stderr_only: one line of error output;
//   - quota_hang: a provider quota error in OpenCode's log, carrying the provider key, and nothing else.
//
// It starts a child first, so a test can see the whole tree was stopped, and records both pids in hang-pids.log.
func runFakeOpenCodeHang(mode, stateDir, sessionID string) int {
	child := exec.Command("sleep", "300")
	_ = child.Start()
	if stateDir != "" {
		_ = appendLine(filepath.Join(stateDir, "hang-pids.log"), fmt.Sprintf("%d", os.Getpid()))
		if child.Process != nil {
			_ = appendLine(filepath.Join(stateDir, "hang-pids.log"), fmt.Sprintf("%d", child.Process.Pid))
		}
	}
	run := fmt.Sprintf("%08x", os.Getpid())
	writeFakeOpenCodeLog(run, "INFO", "cli starting", `args="[\"run\",\"--session=`+sessionID+`\"]" role=cli`)
	switch mode {
	case "stderr_only":
		fmt.Fprintln(os.Stderr, "Error: fake provider refused the request: model fake/none does not exist")
	case "quota_hang":
		writeFakeOpenCodeLog(run, "ERROR", "stream error", "session.id="+sessionID+
			` error.error="AI_APICallError: Free usage limit reached" key=sk-fake-SECRET-0123456789`)
	}
	time.Sleep(time.Hour)
	return 0
}

// writeFakeOpenCodeLog appends one line to OpenCode's log, as OpenCode 1.x and 2.x write it.
func writeFakeOpenCodeLog(run, level, message, fields string) {
	dir := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode", "log")
	_ = os.MkdirAll(dir, 0o755)
	_ = appendLine(filepath.Join(dir, "opencode.log"), fmt.Sprintf("timestamp=%s level=%s run=%s message=%q %s",
		time.Now().UTC().Format("2006-01-02T15:04:05.000Z"), level, run, message, fields))
}

func TestLogfmtField(t *testing.T) {
	line := `timestamp=2026-12-17T15:59:42.622Z level=ERROR run=d03035ae message="Failed to drain Session" cause="AI.Error: Free usage limit reached\n    at kRe (/$bunfs/root/chunk.js:3:5943)" quoted="a \"b\" c" empty=`
	for key, want := range map[string]string{
		"timestamp": "2026-12-17T15:59:42.622Z",
		"level":     "ERROR",
		"run":       "d03035ae",
		"message":   "Failed to drain Session",
		"cause":     "AI.Error: Free usage limit reached\n    at kRe (/$bunfs/root/chunk.js:3:5943)",
		"quoted":    `a "b" c`,
		"empty":     "",
		"missing":   "",
	} {
		if got := logfmtField(line, key); got != want {
			t.Errorf("logfmtField(%q) = %q, want %q", key, got, want)
		}
	}
	if got := openCodeLogError(line); got != "AI.Error: Free usage limit reached" {
		t.Errorf("openCodeLogError = %q", got)
	}
}

// The log is shared by every OpenCode on the machine: only the runs that named this session or worked in its
// directory are this session's, and only since the turn started.
func TestOpenCodeSessionLogLinesKeepsThisSessionsRuns(t *testing.T) {
	dir := t.TempDir()
	now := time.Now().UTC()
	at := func(d time.Duration) string { return now.Add(d).Format("2006-01-02T15:04:05.000Z") }
	lines := []string{
		`timestamp=` + at(-time.Hour) + ` level=INFO run=srv message="location services booted" directory=/work/mine`,
		`timestamp=` + at(-time.Hour) + ` level=ERROR run=srv message="an earlier turn's error"`,
		`timestamp=` + at(time.Second) + ` level=INFO run=cli message="cli starting" args="[\"run\",\"--session=ses_mine\"]"`,
		`timestamp=` + at(2*time.Second) + ` level=ERROR run=other message="stream error" session.id=ses_other error.error="not mine"`,
		`timestamp=` + at(3*time.Second) + ` level=INFO run=srv message=stream session.id=ses_mine`,
		`timestamp=` + at(4*time.Second) + ` level=ERROR run=srv message="stream error" error.error="AI_APICallError: Free usage limit reached"`,
	}
	if err := os.WriteFile(filepath.Join(dir, "opencode.log"), []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got := openCodeSessionLogLines(dir, now, "ses_mine", "/work/mine")
	want := []string{lines[2], lines[4], lines[5]}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("lines =\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestOpenCodeStartupFailureRemovesCredentials(t *testing.T) {
	dataDir := t.TempDir()
	logDir := filepath.Join(dataDir, "opencode", "log")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	line := `timestamp=` + now.Add(time.Second).Format("2006-01-02T15:04:05.000Z") +
		` level=ERROR run=r1 message="stream error" session.id=ses_1 error.error="401 for key sk-config-SECRET-123456 via https://user:hunter2pass@proxy.example/v1 with token tok-env-SECRET-abcdef"`
	if err := os.WriteFile(filepath.Join(logDir, "opencode.log"), []byte(line+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	env := []string{
		"XDG_DATA_HOME=" + dataDir,
		"OPENCODE_CONFIG_CONTENT=" + `{"provider":{"p":{"options":{"apiKey":"sk-config-SECRET-123456"}}}}`,
		"SOME_PROVIDER_TOKEN=tok-env-SECRET-abcdef",
		"OPENCODE_PASSWORD=server-password-0123456789",
	}
	stderr := []string{"connecting with server-password-0123456789\n"}
	message := newOpenCodeStartupFailure("OpenCode stopped.", stderr, env, now, "ses_1", "").message()
	for _, secret := range []string{"sk-config-SECRET-123456", "hunter2pass", "tok-env-SECRET-abcdef", "server-password-0123456789"} {
		if strings.Contains(message, secret) {
			t.Errorf("message keeps %q:\n%s", secret, message)
		}
	}
	if !strings.Contains(message, "Last error it logged: 401 for key") {
		t.Errorf("message lacks the logged error:\n%s", message)
	}
}

func TestOpenCodeSilentFor(t *testing.T) {
	for d, want := range map[time.Duration]string{
		5 * time.Minute:  "5 minutes",
		time.Minute:      "1 minute",
		2 * time.Second:  "2 seconds",
		90 * time.Second: "90 seconds",
	} {
		if got := openCodeSilentFor(d); got != want {
			t.Errorf("openCodeSilentFor(%s) = %q, want %q", d, got, want)
		}
	}
}
