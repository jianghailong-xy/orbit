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
	"testing"
	"time"
)

// TestLandingStepGuestLive runs macOS and Windows steps in real sandboxes, through this session's `orbit sandbox`:
//
//	ORBIT_LANDING_GUEST_LIVE=macos=<sandbox id>  ORBIT_LANDING_GUEST_REPO=<checkout>  go test -v -run '^TestLandingStepGuestLive$' .
//
// The sandbox must be RUNNING and unused. ORBIT_LANDING_GUEST_COMMAND and _CWD replace the command it runs.
func TestLandingStepGuestLive(t *testing.T) {
	kind, id, ok := strings.Cut(os.Getenv("ORBIT_LANDING_GUEST_LIVE"), "=")
	if !ok {
		t.Skip("set ORBIT_LANDING_GUEST_LIVE=macos|windows=<sandbox id>")
	}
	repo := os.Getenv("ORBIT_LANDING_GUEST_REPO")
	head := strings.TrimSpace(mustGit(t, repo, "rev-parse", "HEAD"))
	base := strings.TrimSpace(mustGit(t, repo, "rev-parse", "HEAD^1"))
	command := os.Getenv("ORBIT_LANDING_GUEST_COMMAND")
	if command == "" {
		command = "git status --short; git rev-parse HEAD; go version; exit 3" // read by bash and PowerShell alike
	}
	step := &IntegrationShellStepSpec{Name: "live", Command: command, Cwd: os.Getenv("ORBIT_LANDING_GUEST_CWD"), Sandbox: &IntegrationShellStepSandbox{Kind: kind}}
	cmd := IntegrationJobCommand{Kind: "LANDING_STEP_SHELL", ShellStep: step, BaselineSha: base, stepSandbox: cliStepSandbox{}}
	started := time.Now()
	res := landingStepShellInGuest(context.Background(), cmd, repo, id, step.Cwd, integrationResult{TestedSha: head}, nil,
		func(code, detail string) integrationResult {
			return integrationResult{State: "ERROR", ErrorCode: code, ErrorDetail: map[string]any{"detail": detail}}
		})
	t.Logf("%s in %s: %s %s %v", kind, time.Since(started).Round(time.Second), res.State, res.ErrorCode, res.ErrorDetail)
	for _, c := range res.Checks {
		t.Logf("exit %v, output:\n%s", ptrInt(c.ExitCode), c.OutputTail)
		if c.Baseline != nil {
			t.Logf("baseline exit %v, error %q, output:\n%s", ptrInt(c.Baseline.ExitCode), c.Baseline.Error, c.Baseline.OutputTail)
		}
	}
	if res.State != "READY" && res.State != "CHECK_FAILED" {
		t.Fatal("the step did not run")
	}
}

func ptrInt(p *int) any {
	if p == nil {
		return "none"
	}
	return *p
}

// cliStepSandbox reaches a sandbox with the orbit CLI, as the session this test runs in.
type cliStepSandbox struct{ landingStepSandbox }

func (cliStepSandbox) run(ctx context.Context, id string, argv []string, dir string, stdout, stderr io.Writer) (int, error) {
	c := exec.CommandContext(ctx, "orbit", append([]string{"sandbox", "exec", id, "-w", dir, "--"}, argv...)...)
	c.Stdout, c.Stderr = stdout, stderr
	err := c.Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), nil
	}
	return 0, err
}

func (cliStepSandbox) copyIn(ctx context.Context, id, dir string, write func(io.Writer) error) error {
	tmp, err := os.MkdirTemp("", "orbit-live-*")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	pr, pw := io.Pipe()
	go func() { pw.CloseWithError(write(pw)) }()
	tr := tar.NewReader(pr)
	h, err := tr.Next()
	if err != nil {
		return err
	}
	file := filepath.Join(tmp, filepath.Base(h.Name))
	f, err := os.Create(file)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, tr); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if out, err := exec.CommandContext(ctx, "orbit", "sandbox", "cp", file, id+":"+dir).CombinedOutput(); err != nil {
		return errors.New(string(out))
	}
	return nil
}
