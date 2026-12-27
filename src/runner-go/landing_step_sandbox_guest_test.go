package main

import (
	"context"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// fakeGuestSandbox is fakeStepSandbox as a macOS or Windows machine: its work directory already holds a file of the
// image's, and a Windows step's PowerShell script is recorded and played by sh.
type fakeGuestSandbox struct {
	*fakeStepSandbox
	argvs [][]string
	dirs  []string
	play  string
}

func (f *fakeGuestSandbox) run(ctx context.Context, id string, argv []string, dir string, stdout, stderr io.Writer) (int, error) {
	f.argvs, f.dirs = append(f.argvs, argv), append(f.dirs, dir)
	if argv[0] == "pwsh" {
		argv = []string{"sh", "-c", f.play}
	}
	return f.fakeStepSandbox.run(ctx, id, argv, dir, stdout, stderr)
}

func TestLandingStepShellRunsOnMacosAndWindows(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("plays the sandbox's bash with this machine's")
	}
	t.Parallel()
	r := newIntegrationRepo(t)
	r.writeIn("pkg/hello.txt", "base\n")
	r.writeIn("pkg/old.txt", "only on the base\n")
	r.commit("base")
	baseSha := r.rev("HEAD")
	mustGit(t, r.work, "push", "origin", "main")
	r.checkoutNew("orbit/task/guest", "main")
	r.writeIn("pkg/hello.txt", "world\r\n")
	r.writeIn("pkg/run.sh", "#!/bin/sh\necho ran\n")
	if err := os.Chmod(filepath.Join(r.work, "pkg/run.sh"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("hello.txt", filepath.Join(r.work, "pkg/link.txt")); err != nil {
		t.Fatal(err)
	}
	mustGit(t, r.work, "rm", "-q", "pkg/old.txt")
	r.commit("candidate")
	candSha := r.rev("HEAD")
	candTree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", candSha+"^{tree}"))
	candRef := "refs/heads/orbit/candidate/cand-guest"
	mustGit(t, r.work, "push", "origin", candSha+":"+candRef)
	r.checkout("main")

	run := func(t *testing.T, kind, command string) (integrationResult, *fakeGuestSandbox) {
		sb := &fakeGuestSandbox{fakeStepSandbox: &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}, play: command}
		if work := landingStepGuestWorkDirs[kind]; work != "" {
			if err := os.MkdirAll(sb.path(work), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(sb.path(work), ".metadata_never_index"), nil, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		return runIntegrationJob(IntegrationJobCommand{
			JobID: "job", Kind: "LANDING_STEP_SHELL", ClaimGeneration: "1", LeaseOwner: "lease-1",
			WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
			CandidateID: "cand-guest", CandidateRef: candRef, CandidateCommitSha: candSha, CandidateTreeSha: candTree, BaselineSha: baseSha,
			PlanStepID: "step", ShellStep: &IntegrationShellStepSpec{Name: "s", Command: command, Cwd: "pkg", Sandbox: &IntegrationShellStepSandbox{Kind: kind}},
			scratchRoot: t.TempDir(), stepSandbox: sb, sandboxPoll: time.Millisecond,
		}, silent), sb
	}

	for _, kind := range []string{"macos", "windows"} {
		t.Run(kind+": the commit's exact tree, in the step's directory", func(t *testing.T) {
			t.Parallel()
			res, sb := run(t, kind, `./run.sh && test -L link.txt && test ! -e old.txt && grep -q "$(printf 'world\r')" hello.txt && mkdir -p out && echo x > out/built`)
			if res.State != "READY" || res.TestedSha != candSha {
				t.Fatalf("result = %s %s %v %+v, want READY", res.State, res.ErrorCode, res.ErrorDetail, res.Checks)
			}
			i := slices.IndexFunc(sb.argvs, func(a []string) bool { return a[0] != "git" })
			if want := landingStepGuestWorkDirs[kind] + "/pkg"; sb.dirs[i] != want {
				t.Fatalf("the command ran in %s, want %s", sb.dirs[i], want)
			}
			if want := map[string]string{"macos": "bash", "windows": "pwsh"}[kind]; sb.argvs[i][0] != want {
				t.Fatalf("the command ran under %v, want %s", sb.argvs[i], want)
			}
		})
		t.Run(kind+": a failure is re-run on the base's tree", func(t *testing.T) {
			t.Parallel()
			res, _ := run(t, kind, `test -e old.txt && test ! -e run.sh && grep -q base hello.txt`)
			if res.State != "CHECK_FAILED" || len(res.Checks) != 1 || res.Checks[0].Baseline == nil {
				t.Fatalf("result = %s %s %v %+v, want CHECK_FAILED with a baseline", res.State, res.ErrorCode, res.ErrorDetail, res.Checks)
			}
			if b := res.Checks[0].Baseline; b.Error != "" || b.ExitCode == nil || *b.ExitCode != 0 {
				t.Fatalf("baseline = %+v, want exit 0", b)
			}
		})
		t.Run(kind+": a changed tracked file is CHECK_MUTATED_TREE", func(t *testing.T) {
			t.Parallel()
			res, _ := run(t, kind, `echo changed > hello.txt`)
			if res.State != "ERROR" || res.ErrorCode != checkMutatedTreeCode || !strings.Contains(res.ErrorDetail["dirty"].(string), "pkg/hello.txt") {
				t.Fatalf("result = %s %s %v, want CHECK_MUTATED_TREE", res.State, res.ErrorCode, res.ErrorDetail)
			}
		})
	}
	t.Run("a kind this runner does not know never runs as Linux", func(t *testing.T) {
		t.Parallel()
		res, sb := run(t, "plan9", "true")
		if res.ErrorCode != sandboxProvisionFailedCode || sb.asks != 0 {
			t.Fatalf("result = %s %s after %d asks, want SANDBOX_PROVISION_FAILED after none", res.State, res.ErrorCode, sb.asks)
		}
	})
}

func TestWindowsStepScriptStaysInItsDirectoryAndExitsWithTheCommand(t *testing.T) {
	argv := landingStepCommandArgv("windows", "go vet ./...")
	script := argv[len(argv)-1]
	if strings.Contains(script, "Set-Location") || !strings.Contains(script, "\ngo vet ./...\n") || !strings.Contains(script, "exit $LASTEXITCODE") {
		t.Fatalf("script = %q", script)
	}
}
