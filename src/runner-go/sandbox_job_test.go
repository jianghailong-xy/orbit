//go:build linux || darwin

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// bg_run {sandbox} (docs/sandbox-design.md §7.3): the card, what the call may not carry, the argv the runner builds,
// the script that runs the command in the sandbox, and bg_kill's kill of the command in the sandbox before its CLI.

// The card shows the command as it runs in the sandbox and "sandbox <id>", never `orbit sandbox exec`, and carries the
// sandbox the server scopes an "always allow" from it by.
func TestSandboxJobCardShowsTheInnerCommandAndTheSandbox(t *testing.T) {
	shortGateWait(t)
	f := newGateFixture(t, "default")
	command := `cd src/apiserver && npm run test:pg -- --grep 'sandbox seed'`
	status, err := f.run(map[string]interface{}{"command": command, "kind": bgKindJob, "sandbox": "sbx-12", "description": "pg specs"})
	if err != nil {
		t.Fatal(err)
	}
	if status.Status != bgStatusWaitingForOwner || status.Sandbox != "sbx-12" || status.Command != command {
		t.Fatalf("status = %+v", status)
	}
	cards := f.cards.cards()
	if len(cards) != 1 {
		t.Fatalf("cards = %+v", cards)
	}
	card := cards[0]
	input := card["input"].(map[string]interface{})
	want := map[string]interface{}{"command": command, "cwd": "/work", "kind": bgKindJob, "runsOn": "sandbox sbx-12", "sandbox": "sbx-12", "description": "pg specs"}
	if len(input) != len(want) {
		t.Errorf("card input = %+v, want exactly %+v", input, want)
	}
	for key, value := range want {
		if input[key] != value {
			t.Errorf("card %s = %v, want %v", key, input[key], value)
		}
	}
	if card["toolName"] != "Bash" || card["backgroundJobId"] != status.JobID {
		t.Errorf("card = %+v", card)
	}
	raw, _ := json.Marshal(card)
	for _, never := range []string{"orbit sandbox", "sandbox exec", "orbit-bg-run", "bash -lc"} {
		if strings.Contains(string(raw), never) {
			t.Errorf("the card shows %q: %s", never, raw)
		}
	}
	f.cards.decide(1, "DENIED", "")
}

// cwd and env are refused with sandbox, and so is an id that is not one, before anything is asked or run.
func TestSandboxJobRefusals(t *testing.T) {
	f := newGateFixture(t, "auto")
	for _, tc := range []struct {
		name string
		args map[string]interface{}
		want string
	}{
		{"cwd", map[string]interface{}{"cwd": "src"}, "cwd is not taken with sandbox"},
		{"env", map[string]interface{}{"env": map[string]interface{}{"A": "1"}}, "env is not taken with sandbox"},
		{"not an id", map[string]interface{}{"sandbox": "../x"}, "is not a sandbox id"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			args := map[string]interface{}{"command": "true", "kind": bgKindJob, "sandbox": "sbx-12"}
			for k, v := range tc.args {
				args[k] = v
			}
			if _, err := f.run(args); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want %q", err, tc.want)
			}
		})
	}
	if len(f.cards.cards()) != 0 {
		t.Fatal("a refused call filed a card")
	}
}

// The job's process is `orbit sandbox exec <id> -- sh -c <script> orbit-bg-run <command>`, the command one argv word;
// bg_kill calls the sandbox's kill for the command's id while the CLI still runs, then ends the CLI.
func TestSandboxJobArgvAndBgKillKillsTheCommandInTheSandboxFirst(t *testing.T) {
	f := newGateFixture(t, "auto")
	fake := filepath.Join(f.dir, "fake-orbit")
	argvFile, pidFile := filepath.Join(f.dir, "argv"), filepath.Join(f.dir, "pid")
	script := fmt.Sprintf("#!/bin/sh\nprintf '%%s\\0' \"$@\" > %s\necho $$ > %s\nprintf cmd-77 > \"$%s\"\nexec sleep 600\n",
		shellQuote(argvFile), shellQuote(pidFile), envSandboxCommandIDFile)
	if err := os.WriteFile(fake, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	old := sandboxJobExecutable
	sandboxJobExecutable = func() string { return fake }
	t.Cleanup(func() { sandboxJobExecutable = old })

	type killCall struct {
		op, id, session string
		cliAlive        bool
	}
	var mu sync.Mutex
	var kills []killCall
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		pid, _ := strconv.Atoi(strings.TrimSpace(string(mustRead(pidFile))))
		mu.Lock()
		kills = append(kills, killCall{op: q.Get("op"), id: q.Get("id"), session: r.Header.Get("X-Orbit-Session-Id"), cliAlive: pid > 0 && syscall.Kill(pid, 0) == nil})
		mu.Unlock()
		c := relayAccept(t, w, r)
		relayControl(c, map[string]interface{}{"type": "kill", "processes": 2, "left": 0})
		_ = c.Close(websocket.StatusNormalClosure, "the kill was answered")
	})
	f.bg.sandboxCallsVia(NewTransport(relay.srv.URL, "runner-token"), "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b")

	command := `printf '%s\n' "a  b" $HOME; exit 3`
	status, err := f.run(map[string]interface{}{"command": command, "kind": bgKindJob, "sandbox": "sbx-12"})
	if err != nil {
		t.Fatal(err)
	}
	awaitCondition(t, 10*time.Second, "the CLI never named its command", func() bool {
		data, _ := os.ReadFile(sandboxCommandIDPath(status.OutputPath))
		return string(data) == "cmd-77"
	})
	got := strings.Split(strings.TrimSuffix(string(mustRead(argvFile)), "\x00"), "\x00")
	want := []string{"sandbox", "exec", "sbx-12", "--", "sh", "-c", sandboxJobScript, "orbit-bg-run", command}
	if strings.Join(got, "\x01") != strings.Join(want, "\x01") {
		t.Fatalf("argv = %q, want %q", got, want)
	}

	if _, err := bgSocketCall(f.socket, "tok", "kill", map[string]interface{}{"jobId": status.JobID}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(kills) != 1 {
		t.Fatalf("sandbox kills = %+v, want one", kills)
	}
	k := kills[0]
	if k.op != "kill" || k.id != "cmd-77" || k.session != publicID("0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b") {
		t.Errorf("the kill = %+v", k)
	}
	if !k.cliAlive {
		t.Error("the CLI was ended before the sandbox was asked to kill the command")
	}
	final, _ := f.bg.jobStatus(status.JobID)
	if final.Status != bgStatusKilled || final.Reason != "requested" {
		t.Errorf("job = %+v", final)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(mustRead(pidFile))))
	if syscall.Kill(pid, 0) == nil {
		t.Error("the CLI still runs after bg_kill")
	}
}

// A job whose command the sandbox has not named yet ends its CLI with no call to the sandbox.
func TestSandboxJobKillWithNoCommandIDCallsNothing(t *testing.T) {
	relay := newFakeRelay(t, func(n int, w http.ResponseWriter, r *http.Request) { t.Error("the sandbox was called") })
	b := &bgTailer{}
	b.sandboxCallsVia(NewTransport(relay.srv.URL, "runner-token"), "sess")
	b.killSandboxCommand(&bgJob{id: "bgj_1", sandbox: "sbx-12", outputPath: filepath.Join(t.TempDir(), "bgj_1.output")})
	b.killSandboxCommand(&bgJob{id: "bgj_2", outputPath: "/nowhere/bgj_2.output"})
}

// The script runs the command as given, in /work (made when missing), under bash -lc, or sh -c without bash.
func TestSandboxJobScriptRunsTheCommandVerbatimInWork(t *testing.T) {
	work := filepath.Join(t.TempDir(), "work")
	script := strings.ReplaceAll(sandboxJobScript, "/work", work)
	command := `printf '[%s]' "a  b" "$((6*7))" '$HOME;'; echo; pwd; echo "$0"; exit 5`
	run := func(path string) (string, int) {
		cmd := exec.Command("sh", "-c", script, "orbit-bg-run", command)
		cmd.Env = append(os.Environ(), "PATH="+path)
		out, err := cmd.CombinedOutput()
		code := 0
		if exitErr, ok := err.(*exec.ExitError); ok {
			code = exitErr.ExitCode()
		} else if err != nil {
			t.Fatal(err)
		}
		return string(out), code
	}
	out, code := run(os.Getenv("PATH"))
	real, _ := filepath.EvalSymlinks(work)
	if code != 5 || !strings.Contains(out, "[a  b][42][$HOME;]") || !strings.Contains(out, real) || !strings.HasSuffix(strings.TrimSpace(out), "bash") {
		t.Fatalf("with bash: exit %d, output %q", code, out)
	}
	// No bash on the PATH: sh runs it.
	bin := t.TempDir()
	for _, tool := range []string{"sh", "mkdir", "printf", "pwd"} {
		if p, err := exec.LookPath(tool); err == nil {
			if err := os.Symlink(p, filepath.Join(bin, tool)); err != nil {
				t.Fatal(err)
			}
		}
	}
	out, code = run(bin)
	if code != 5 || !strings.Contains(out, "[a  b][42][$HOME;]") || !strings.HasSuffix(strings.TrimSpace(out), "sh") || strings.HasSuffix(strings.TrimSpace(out), "bash") {
		t.Fatalf("without bash: exit %d, output %q", code, out)
	}
}

// A login profile that resets PATH (Debian's /etc/profile does) does not hide the image's tools: the image's PATH
// comes first, and what the profile adds stays.
func TestSandboxJobScriptKeepsTheImagePathOverAProfile(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Skip("no bash")
	}
	work := filepath.Join(t.TempDir(), "work")
	script := strings.ReplaceAll(sandboxJobScript, "/work", work)
	home, imageBin, profileBin := t.TempDir(), t.TempDir(), t.TempDir()
	for dir, tool := range map[string]string{imageBin: "imagetool", profileBin: "profiletool"} {
		if err := os.WriteFile(filepath.Join(dir, tool), []byte("#!/bin/sh\necho "+tool+"-ran\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	profile := "PATH=" + profileBin + ":/usr/bin:/bin; export PATH\n"
	if err := os.WriteFile(filepath.Join(home, ".bash_profile"), []byte(profile), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("sh", "-c", script, "orbit-bg-run", `imagetool; profiletool; echo "args=$#"; env | grep -c ORBIT_IMAGE_PATH`)
	cmd.Env = append(os.Environ(), "HOME="+home, "PATH="+imageBin+":/usr/bin:/bin")
	out, err := cmd.CombinedOutput()
	if err == nil {
		t.Fatalf("grep -c found ORBIT_IMAGE_PATH in the command's environment: %q", out)
	}
	if !strings.Contains(string(out), "imagetool-ran\nprofiletool-ran\nargs=0\n0\n") {
		t.Fatalf("output %q", out)
	}
}

// A sandbox job's record names its sandbox, so the image that adopts it after a self-update kills its command there too.
func TestSandboxJobRecordCarriesTheSandbox(t *testing.T) {
	job := &bgJob{id: "bgj_1", kind: bgKindJob, command: "make test", outputPath: "/x/bgj_1.output", sandbox: "sbx-12", pid: 42}
	rec := job.recordLocked("sess")
	if rec.Sandbox != "sbx-12" {
		t.Fatalf("record = %+v", rec)
	}
	if adopted := adoptedJob(rec); adopted.sandbox != "sbx-12" {
		t.Fatalf("adopted = %+v", adopted)
	}
	if got := sandboxCommandIDPath("/x/bgj_1.output"); got != "/x/bgj_1.sandbox-command" {
		t.Errorf("command id path = %q", got)
	}
}

func mustRead(path string) []byte {
	data, _ := os.ReadFile(path)
	return data
}

// A bg_run {sandbox} job runs its command in the sandbox: on this machine there is only the `orbit sandbox exec` that
// waits for it, which costs no more than a watch. It holds the checkout like any job the runner hosts, and takes no
// admission slot: on 2026-12-16 three sessions' sandbox checks held three of Orbit Cloud's eight slots while new
// sessions queued behind them.
func TestSandboxJobHoldsTheCheckoutWithoutTakingAnAdmissionSlot(t *testing.T) {
	fake := filepath.Join(t.TempDir(), "fake-orbit")
	if err := os.WriteFile(fake, []byte("#!/bin/sh\nexec sleep 300\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	old := sandboxJobExecutable
	sandboxJobExecutable = func() string { return fake }
	t.Cleanup(func() { sandboxJobExecutable = old })

	pool := newSessionPool(1)
	events := &bgJobEvents{}
	ctx, cancel := context.WithCancel(context.Background())
	bg := newBgTailer(ctx, events.emit, pool.worktreeHoldsFor("checker"))
	dir, scratch := t.TempDir(), t.TempDir()
	t.Cleanup(func() {
		for _, job := range bg.listJobs(false) {
			bg.killJob(job.JobID, bgKillTeardownGrace)
		}
		bg.stopAll()
		cancel()
	})

	job, err := bg.startJob(bgJobSpec{
		Command: "make test", Kind: bgKindJob, Sandbox: "sbx-12", Dir: dir, ScratchDir: scratch,
	})
	if err != nil {
		t.Fatalf("a sandbox job was refused: %v", err)
	}
	if !job.HoldsWorktree {
		t.Error("a sandbox job does not hold the checkout")
	}
	if holders := pool.worktreeHolders("checker"); len(holders) != 1 || holders[0].kind != worktreeHeldByBackgroundJob {
		t.Errorf("holders of the checkout = %v, want the sandbox job", holders)
	}
	if idle := pool.admissionIdleCapacity(); idle != 1 {
		t.Fatalf("idle capacity beside a sandbox job = %d, want 1: a sandbox job takes no admission slot", idle)
	}
}
