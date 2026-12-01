//go:build sandboxlab

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The managed-runner lab's run of T16 (docs/sandbox-design.md §7.1, §7.3, §12.1's seed half, §12.8), against a real
// apiserver, its exec relay and a gVisor sandbox. Built only with `-tags sandboxlab`, and run by the lab kit, which
// makes the account, the runner, the session and a sandbox created with `seed: checkout`, and passes them in:
//
//	T16_LAB_API      the apiserver, http://127.0.0.1:13710
//	T16_LAB_TOKEN    the runner's credential
//	T16_LAB_RUNNER   the runner's id
//	T16_LAB_SESSION  the session's id (a UUID), live on that runner
//	T16_LAB_SANDBOX  the sandbox's public id, made for that session with seed: checkout
//	T16_LAB_CHECKOUT the checkout to seed it with
//	T16_LAB_ORBIT    the orbit binary of this checkout, which the jobs run as `orbit sandbox exec`
//	T16_LAB_TEST     the command to run in the sandbox once it is seeded
//
// The job service, its socket, the seed and the jobs are the runner's own code; only the session around them is not.
func TestSandboxLab(t *testing.T) {
	env := func(name string) string {
		v := strings.TrimSpace(os.Getenv(name))
		if v == "" {
			t.Fatalf("%s is not set", name)
		}
		return v
	}
	api, token, runnerID, session := env("T16_LAB_API"), env("T16_LAB_TOKEN"), env("T16_LAB_RUNNER"), env("T16_LAB_SESSION")
	sandbox, checkout, orbit, testCommand := env("T16_LAB_SANDBOX"), env("T16_LAB_CHECKOUT"), env("T16_LAB_ORBIT"), env("T16_LAB_TEST")

	// The jobs' `orbit sandbox exec` reads the runner's config from ~/.orbit, as on a machine.
	home, err := os.MkdirTemp("", "t16home")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(home)
	if err := os.MkdirAll(filepath.Join(home, ".orbit"), 0o700); err != nil {
		t.Fatal(err)
	}
	cfg, _ := json.Marshal(RunnerConfig{ServerURL: api, RunnerID: runnerID, RunnerToken: token, Name: "t16-lab"})
	if err := os.WriteFile(filepath.Join(home, ".orbit", "config.json"), cfg, 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("ORBIT_HOME", "")
	sandboxJobExecutable = func() string { return orbit }

	dir, err := os.MkdirTemp("", "t16lab")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	transport := NewTransport(api, token)
	bg := newBgTailer(ctx, func(string, map[string]interface{}) {}, nil)
	bg.sandboxCallsVia(transport, session)
	svc := &bgJobService{bg: bg, token: "lab", execDir: checkout, scratchDir: dir, sessionID: session, t: transport,
		mode: func() string { return "auto" }}
	socket := filepath.Join(dir, "bg.sock")
	stop, err := startBgJobService(ctx, svc, socket, filepath.Join(dir, "bg.token"))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { stop(); bg.stopAll() }()
	call := func(op string, args map[string]interface{}) json.RawMessage {
		raw, err := bgSocketCall(socket, "lab", op, args)
		if err != nil {
			t.Fatalf("%s: %v", op, err)
		}
		return raw
	}

	// §7.1: the seed, through the socket op sandbox_create's seed: checkout calls.
	started := time.Now()
	t.Logf("seed: %s", call(sandboxSeedOp, map[string]interface{}{"sandbox": sandbox}))
	var view map[string]interface{}
	deadline := time.Now().Add(30 * time.Minute)
	for {
		view = sandboxLabView(t, transport, session, sandbox)
		if view["state"] == "RUNNING" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the sandbox never ran: %v", view)
		}
		time.Sleep(5 * time.Second)
	}
	t.Logf("RUNNING after %s, seedFailure %v", time.Since(started).Round(time.Second), view["seedFailure"])
	if view["seedFailure"] != nil {
		t.Fatalf("the seed failed: %v", view["seedFailure"])
	}

	run := func(command string) bgJobStatus {
		var status bgJobStatus
		if err := json.Unmarshal(call("run", map[string]interface{}{"command": command, "kind": bgKindJob, "sandbox": sandbox}), &status); err != nil {
			t.Fatal(err)
		}
		return status
	}
	wait := func(status bgJobStatus, within time.Duration) (bgJobStatus, string) {
		end := time.Now().Add(within)
		for {
			got, _ := bg.jobStatus(status.JobID)
			if got.Status != bgStatusRunning {
				out, _ := os.ReadFile(status.OutputPath)
				return got, string(out)
			}
			if time.Now().After(end) {
				t.Fatalf("job %s still runs after %s", status.JobID, within)
			}
			time.Sleep(2 * time.Second)
		}
	}

	// The seeded /work: the checkout's branch and HEAD, and its uncommitted changes.
	want := strings.TrimSpace(sandboxLabGit(t, checkout, "rev-parse", "--abbrev-ref", "HEAD"))
	wantStatus := sandboxLabGit(t, checkout, "status", "--porcelain", "--untracked-files=all")
	st, out := wait(run(`printf 'pwd=%s\n' "$PWD"; printf 'branch=%s\n' "$(git rev-parse --abbrev-ref HEAD)"; git log -1 --format='commit: %s'; git status --porcelain --untracked-files=all | sort > /tmp/status; echo status-lines=$(wc -l < /tmp/status)`), 5*time.Minute)
	t.Logf("job %s (%s, exit %v):\n%s", st.JobID, st.Status, st.ExitCode, out)
	if !strings.Contains(out, "pwd=/work\n") || !strings.Contains(out, "branch="+want+"\n") {
		t.Errorf("/work is not the checkout's branch %s", want)
	}
	if n := len(strings.Split(strings.TrimSpace(wantStatus), "\n")); strings.TrimSpace(wantStatus) != "" && !strings.Contains(out, fmt.Sprintf("status-lines=%d\n", n)) {
		t.Errorf("the checkout has %d changed or untracked paths, and /work does not", n)
	}

	// §7.3: the test command, run in the seeded /work.
	st, out = wait(run(testCommand), 40*time.Minute)
	t.Logf("job %s (%s, exit %v), %q:\n%s", st.JobID, st.Status, st.ExitCode, testCommand, out)
	if st.ExitCode == nil || *st.ExitCode != 0 {
		t.Errorf("the test command failed in the sandbox")
	}

	// §12.8: bg_kill leaves no process in the sandbox: a command with children, killed while it runs.
	job := run(`sleep 917 & sleep 917 & bash -c 'sleep 917; true' & wait`)
	end := time.Now().Add(2 * time.Minute)
	for {
		if data, _ := os.ReadFile(sandboxCommandIDPath(job.OutputPath)); len(data) > 0 {
			t.Logf("job %s runs as the sandbox's command %s", job.JobID, data)
			break
		}
		if time.Now().After(end) {
			t.Fatal("the CLI never named its command")
		}
		time.Sleep(time.Second)
	}
	scan := `for p in /proc/[0-9]*; do tr '\0' ' ' < $p/cmdline 2>/dev/null; echo; done | grep -c "sleep 9""17"`
	st, out = wait(run(scan), 2*time.Minute)
	t.Logf("before bg_kill, processes running sleep 917: %s", strings.TrimSpace(out))
	if strings.TrimSpace(out) == "0" {
		t.Fatal("the command was not running before the kill")
	}
	call("kill", map[string]interface{}{"jobId": job.JobID})
	killed, _ := bg.jobStatus(job.JobID)
	t.Logf("bg_kill: job %s is %s (%s)", job.JobID, killed.Status, killed.Reason)
	time.Sleep(3 * time.Second)
	st, out = wait(run(scan), 2*time.Minute)
	t.Logf("after bg_kill, processes running sleep 917: %s", strings.TrimSpace(out))
	if strings.TrimSpace(out) != "0" {
		t.Errorf("bg_kill left processes in the sandbox")
	}
}

func sandboxLabView(t *testing.T, transport *Transport, session, id string) map[string]interface{} {
	t.Helper()
	data, err := runSandboxTool(transport, publicID(session), "sandbox_list", map[string]interface{}{})
	if err != nil {
		t.Fatalf("sandbox_list: %v", err)
	}
	list, _ := data.(map[string]interface{})["sandboxes"].([]interface{})
	for _, item := range list {
		if v, _ := item.(map[string]interface{}); v["id"] == id {
			return v
		}
	}
	t.Fatalf("sandbox %s is not listed: %s", id, data)
	return nil
}

func sandboxLabGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	out, err := seedGitCmd(context.Background(), dir, nil, args...).Output()
	if err != nil {
		t.Fatalf("git %v: %v", args, err)
	}
	return string(out)
}
