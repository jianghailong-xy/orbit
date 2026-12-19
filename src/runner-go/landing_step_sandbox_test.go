package main

import (
	"archive/tar"
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeStepSandbox is a sandbox on this machine: a directory stands in for its root, /work maps under it, and commands
// run there for real, so the seed and mutation scripts run against real git.
type fakeStepSandbox struct {
	root string

	mu         sync.Mutex
	states     []string // what successive provisions answer; the last repeats
	asks       int
	freshAsks  int
	killed     int
	copies     int
	dropCopies int // the first this many copies lose their connection part way, as a reset does
	mountErr   error
	mounts     int
	drains     int
	ends       int
}

// mount links the sandbox's /mnt/worktree to root: the command reads and writes the runner's checkout itself, as
// mountfs serves it.
func (f *fakeStepSandbox) mount(_ context.Context, _ string, root string) (landingStepMount, error) {
	f.mu.Lock()
	f.mounts++
	f.mu.Unlock()
	if f.mountErr != nil {
		return nil, f.mountErr
	}
	target := f.path(landingStepSandboxMountDir)
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return nil, err
	}
	if err := os.Symlink(root, target); err != nil {
		return nil, err
	}
	return fakeStepMount{f}, nil
}

type fakeStepMount struct{ f *fakeStepSandbox }

func (m fakeStepMount) drain(context.Context) error {
	m.f.mu.Lock()
	defer m.f.mu.Unlock()
	m.f.drains++
	return nil
}

func (m fakeStepMount) end() {
	m.f.mu.Lock()
	defer m.f.mu.Unlock()
	m.f.ends++
}

func (f *fakeStepSandbox) provision(_ context.Context, fresh bool) (*LandingStepSandboxResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if fresh {
		f.freshAsks++
	}
	state := f.states[min(f.asks, len(f.states)-1)]
	f.asks++
	resp := &LandingStepSandboxResponse{SandboxID: "sb-1", State: state}
	if state == "FAILED" {
		resp.Failure = "image pull failed"
	}
	return resp, nil
}

func (f *fakeStepSandbox) path(dir string) string {
	return filepath.Join(f.root, filepath.FromSlash(dir))
}

func (f *fakeStepSandbox) copyIn(_ context.Context, _ string, dir string, write func(io.Writer) error) error {
	f.mu.Lock()
	f.copies++
	drop := f.copies <= f.dropCopies
	f.mu.Unlock()
	if drop {
		// Half a tar reaches /work, then the connection goes.
		_ = write(io.Discard)
		if err := os.MkdirAll(f.path(dir), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(f.path(dir), "partial"), []byte("cut"), 0o644); err != nil {
			return err
		}
		return lostCopyConnection(io.EOF)
	}
	pr, pw := io.Pipe()
	go func() { pw.CloseWithError(write(pw)) }()
	tr := tar.NewReader(pr)
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		target := filepath.Join(f.path(dir), filepath.FromSlash(h.Name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			data, err := io.ReadAll(tr)
			if err != nil {
				return err
			}
			if err := os.WriteFile(target, data, os.FileMode(h.Mode)&0o777); err != nil {
				return err
			}
		}
	}
}

func (f *fakeStepSandbox) run(ctx context.Context, _ string, argv []string, dir string, stdout, stderr io.Writer) (int, error) {
	c := exec.Command(argv[0], argv[1:]...)
	c.Dir = f.path(dir)
	c.Stdout, c.Stderr = stdout, stderr
	// Kill ends the shell only; on Windows its child (the `sleep`) lives on and holds the output pipes open, so
	// Wait stops waiting for them a moment after the shell is gone.
	c.WaitDelay = time.Second
	if err := c.Start(); err != nil {
		return 255, nil
	}
	done := make(chan error, 1)
	go func() { done <- c.Wait() }()
	select {
	case err := <-done:
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), nil
		}
		return 0, nil
	case <-ctx.Done():
		_ = c.Process.Kill()
		<-done
		f.mu.Lock()
		f.killed++
		f.mu.Unlock()
		return 255, ctx.Err()
	}
}

func TestLandingStepShellRunsInItsSandbox(t *testing.T) {
	t.Parallel()
	r := newIntegrationRepo(t)
	r.checkoutNew("orbit/task/sbx", "main")
	// The host's overlay would make node_modules: a sandboxed step must start from the bare tree without it.
	r.writeIn("scripts/worktree-overlay.sh", "#!/usr/bin/env bash\nset -eu\nmkdir -p node_modules\necho host > node_modules/.ready\n")
	r.writeIn("pkg/hello.txt", "world\n")
	r.writeIn(".gitignore", "ignored.txt\n")
	r.commit("candidate")
	// A tracked file its own .gitignore matches is still part of the commit, and of the seed.
	r.writeIn("ignored.txt", "tracked anyway\n")
	mustGit(t, r.work, "add", "-f", "ignored.txt")
	r.commit("force-added")
	candSha := r.rev("HEAD")
	candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-sbx"
	mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
	r.checkout("main")

	job := func(name string, step IntegrationShellStepSpec, sb landingStepSandbox) IntegrationJobCommand {
		step.Name = name
		step.Sandbox = &IntegrationShellStepSandbox{}
		return IntegrationJobCommand{
			JobID:              "job-" + name,
			Kind:               "LANDING_STEP_SHELL",
			ClaimGeneration:    "1",
			LeaseOwner:         "lease-1",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			CandidateID:        "cand-sbx",
			CandidateRef:       candRef,
			CandidateCommitSha: candSha,
			CandidateTreeSha:   candTree,
			PlanStepID:         "step-" + name,
			ShellStep:          &step,
			scratchRoot:        t.TempDir(),
			stepSandbox:        sb,
			sandboxPoll:        time.Millisecond,
		}
	}

	t.Run("bare tree, cwd, pass", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RESOLVING", "STARTING", "RUNNING"}}
		res := runIntegrationJob(job("pass", IntegrationShellStepSpec{
			Command: `test ! -e ../node_modules && test -f ../ignored.txt && cat hello.txt`,
			Cwd:     "pkg",
		}, sb), silent)
		if res.State != "READY" || res.Phase != "CHECK" {
			t.Fatalf("result = %s/%s %s %v, want READY/CHECK", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if len(res.Checks) != 1 || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 0 || !strings.Contains(res.Checks[0].OutputTail, "world") {
			t.Fatalf("checks = %+v, want exit 0 with the file's text", res.Checks)
		}
		if res.TestedSha != candSha || res.TestedTreeSha != candTree {
			t.Fatalf("tested %s/%s, want %s/%s", res.TestedSha, res.TestedTreeSha, candSha, candTree)
		}
		if sb.asks != 3 {
			t.Fatalf("asked %d times, want 3 (until RUNNING)", sb.asks)
		}
	})

	t.Run("a non-zero exit is the check failing", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(job("fail", IntegrationShellStepSpec{Command: "echo nope; exit 3"}, sb), silent)
		if res.State != "CHECK_FAILED" || res.ErrorCode != "" || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 3 {
			t.Fatalf("result = %s %s %+v, want CHECK_FAILED with exit 3", res.State, res.ErrorCode, res.Checks)
		}
	})

	t.Run("an expected non-zero exit passes", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		three := 3
		res := runIntegrationJob(job("expected", IntegrationShellStepSpec{Command: "exit 3", ExpectedExitCode: &three}, sb), silent)
		if res.State != "READY" {
			t.Fatalf("result = %s %s %v, want READY", res.State, res.ErrorCode, res.ErrorDetail)
		}
	})

	t.Run("a changed tracked file is CHECK_MUTATED_TREE; build output is not", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(job("mutate", IntegrationShellStepSpec{Command: "mkdir -p dist && echo x > dist/out && echo changed > pkg/hello.txt"}, sb), silent)
		if res.State != "ERROR" || res.ErrorCode != checkMutatedTreeCode || !strings.Contains(res.ErrorDetail["dirty"].(string), "pkg/hello.txt") {
			t.Fatalf("result = %s %s %v, want ERROR CHECK_MUTATED_TREE naming pkg/hello.txt", res.State, res.ErrorCode, res.ErrorDetail)
		}
		sb2 := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res = runIntegrationJob(job("untracked", IntegrationShellStepSpec{Command: "mkdir -p dist && echo x > dist/out"}, sb2), silent)
		if res.State != "READY" {
			t.Fatalf("untracked build output: result = %s %s %v, want READY", res.State, res.ErrorCode, res.ErrorDetail)
		}
	})

	t.Run("a sandbox that fails to start gets one fresh retry", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"FAILED", "RUNNING"}}
		res := runIntegrationJob(job("retry", IntegrationShellStepSpec{Command: "true"}, sb), silent)
		if res.State != "READY" || sb.freshAsks != 1 {
			t.Fatalf("result = %s %s, fresh asks %d; want READY after one fresh ask", res.State, res.ErrorCode, sb.freshAsks)
		}
		sb = &fakeStepSandbox{root: t.TempDir(), states: []string{"FAILED"}}
		res = runIntegrationJob(job("twice", IntegrationShellStepSpec{Command: "true"}, sb), silent)
		if res.State != "ERROR" || res.ErrorCode != sandboxProvisionFailedCode || len(res.Checks) != 0 {
			t.Fatalf("result = %s %s %+v, want ERROR SANDBOX_PROVISION_FAILED with no check run", res.State, res.ErrorCode, res.Checks)
		}
	})

	t.Run("a cancelled landing step sandbox stops waiting immediately without retry", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"CANCELLED"}}
		res := runIntegrationJob(job("cancelled", IntegrationShellStepSpec{Command: "true"}, sb), silent)
		detail, _ := res.ErrorDetail["detail"].(string)
		if res.State != "ERROR" || res.ErrorCode != sandboxProvisionFailedCode || sb.asks != 1 || sb.freshAsks != 0 || !strings.Contains(detail, "cancelled") {
			t.Fatalf("result = %s %s detail=%q asks=%d freshAsks=%d, want immediate ERROR mentioning cancelled", res.State, res.ErrorCode, detail, sb.asks, sb.freshAsks)
		}
	})

	t.Run("a copy whose connection drops is started over; one that keeps dropping fails, saying so", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}, dropCopies: 1}
		res := runIntegrationJob(job("copy-retry", IntegrationShellStepSpec{Command: "cat pkg/hello.txt"}, sb), silent)
		if res.State != "READY" || sb.copies != 2 {
			t.Fatalf("result = %s %s %v after %d copies, want READY after 2", res.State, res.ErrorCode, res.ErrorDetail, sb.copies)
		}
		sb = &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}, dropCopies: 99}
		res = runIntegrationJob(job("copy-lost", IntegrationShellStepSpec{Command: "true"}, sb), silent)
		detail, _ := res.ErrorDetail["detail"].(string)
		if res.State != "ERROR" || res.ErrorCode != sandboxSeedFailedCode || sb.copies != sandboxSeedCopyAttempts ||
			!strings.Contains(detail, "lost during the copy") || !strings.Contains(detail, "after 3 attempts") {
			t.Fatalf("result = %s %s %q after %d copies, want SANDBOX_SEED_FAILED after %d", res.State, res.ErrorCode, detail, sb.copies, sandboxSeedCopyAttempts)
		}
	})

	t.Run("no way to a sandbox never runs the command on the host", func(t *testing.T) {
		cmd := job("nosandbox", IntegrationShellStepSpec{Command: "touch " + filepath.Join(r.work, "ran-on-host")}, nil)
		cmd.stepSandbox = nil
		res := runIntegrationJob(cmd, silent)
		if res.State != "ERROR" || res.ErrorCode != sandboxProvisionFailedCode {
			t.Fatalf("result = %s %s, want ERROR SANDBOX_PROVISION_FAILED", res.State, res.ErrorCode)
		}
		if _, err := os.Stat(filepath.Join(r.work, "ran-on-host")); err == nil {
			t.Fatal("the sandboxed step's command ran on the host")
		}
	})

	t.Run("a cwd that is no directory of the commit", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(job("cwd", IntegrationShellStepSpec{Command: "true", Cwd: "nope"}, sb), silent)
		if res.State != "ERROR" || res.ErrorCode != "CHECK_TREE_UNPREPARED" || sb.asks != 0 {
			t.Fatalf("result = %s %s, asks %d; want CHECK_TREE_UNPREPARED before any sandbox", res.State, res.ErrorCode, sb.asks)
		}
	})

	mountJob := func(name string, step IntegrationShellStepSpec, sb landingStepSandbox) IntegrationJobCommand {
		cmd := job(name, step, sb)
		cmd.ShellStep.Sandbox.Tree = landingStepTreeMount
		return cmd
	}

	t.Run("mount: the runner's checkout at /mnt/worktree, nothing copied", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(mountJob("mount-pass", IntegrationShellStepSpec{
			Command: `test "$(pwd -P)" != "" && test -f ../ignored.txt && cat hello.txt && mkdir -p ../dist && echo x > ../dist/out`,
			Cwd:     "pkg",
		}, sb), silent)
		if res.State != "READY" || res.Phase != "CHECK" {
			t.Fatalf("result = %s/%s %s %v, want READY/CHECK", res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if !strings.Contains(res.Checks[0].OutputTail, "world") {
			t.Fatalf("checks = %+v, want the file's text", res.Checks)
		}
		if sb.copies != 0 || sb.mounts != 1 || sb.drains != 1 || sb.ends != 1 {
			t.Fatalf("copies %d mounts %d drains %d ends %d, want 0/1/1/1", sb.copies, sb.mounts, sb.drains, sb.ends)
		}
	})

	t.Run("mount: a changed tracked file is CHECK_MUTATED_TREE, read on the runner", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(mountJob("mount-mutate", IntegrationShellStepSpec{Command: "echo changed > pkg/hello.txt"}, sb), silent)
		if res.State != "ERROR" || res.ErrorCode != checkMutatedTreeCode || !strings.Contains(res.ErrorDetail["dirty"].(string), "pkg/hello.txt") {
			t.Fatalf("result = %s %s %v, want ERROR CHECK_MUTATED_TREE naming pkg/hello.txt", res.State, res.ErrorCode, res.ErrorDetail)
		}
		if res.ErrorDetail["expected"] != candSha {
			t.Fatalf("expected = %v, want the candidate commit %s", res.ErrorDetail["expected"], candSha)
		}
	})

	t.Run("mount: a non-zero exit is the check failing", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		res := runIntegrationJob(mountJob("mount-fail", IntegrationShellStepSpec{Command: "exit 4"}, sb), silent)
		if res.State != "CHECK_FAILED" || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 4 {
			t.Fatalf("result = %s %s %+v, want CHECK_FAILED with exit 4", res.State, res.ErrorCode, res.Checks)
		}
	})

	t.Run("mount: a mount that cannot be served is SANDBOX_SEED_FAILED, saying why", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}, mountErr: errors.New("relay refused")}
		res := runIntegrationJob(mountJob("mount-refused", IntegrationShellStepSpec{Command: "true"}, sb), silent)
		if res.State != "ERROR" || res.ErrorCode != sandboxSeedFailedCode || len(res.Checks) != 0 ||
			!strings.Contains(res.ErrorDetail["detail"].(string), "relay refused") {
			t.Fatalf("result = %s %s %v, want ERROR SANDBOX_SEED_FAILED naming the refusal", res.State, res.ErrorCode, res.ErrorDetail)
		}
	})

	t.Run("silence past the idle limit kills the command in the sandbox", func(t *testing.T) {
		sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
		cmd := job("stall", IntegrationShellStepSpec{Command: "sleep 30"}, sb)
		cmd.idleOutputTimeout = 200 * time.Millisecond
		start := time.Now()
		res := runIntegrationJob(cmd, silent)
		if res.State != "CHECK_FAILED" || res.ErrorCode != stepOutputStalledCode {
			t.Fatalf("result = %s %s, want CHECK_FAILED STEP_OUTPUT_STALLED", res.State, res.ErrorCode)
		}
		if sb.killed != 1 || time.Since(start) > 20*time.Second {
			t.Fatalf("killed %d after %s, want the command killed at the idle limit", sb.killed, time.Since(start))
		}
	})
}

func TestLandingStepCommandArgvPassesTheCommandWhole(t *testing.T) {
	argv := landingStepCommandArgv(`printf '%s|' "a b" && echo "$0"`)
	out, err := exec.Command(argv[0], argv[1:]...).CombinedOutput()
	if err != nil {
		t.Fatalf("run: %v %s", err, out)
	}
	if !strings.HasPrefix(string(out), "a b|") {
		t.Fatalf("output = %q, want the command run whole", out)
	}
}
