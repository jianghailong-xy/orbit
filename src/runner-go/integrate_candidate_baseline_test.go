package main

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// The baseline view of a failed LANDING_STEP_SHELL (docs/landing-agent-first-design.md §3.1), on a repository shaped
// like candidate 4fa1906: the base already has gofmt drift in operation_catalog.go, the candidate edits that file
// cleanly, and the plan's step checks "the Go files the candidate changed" with the step's exact command.
//
// What the two runs came to is recorded in testdata/landing-baseline-cases.json, which the control plane's spec reads
// too (src/apiserver/src/projects/landing-baseline.spec.ts): each case there names the outcome its pair must classify
// as, SAME or DIFFERENT, so neither side can move alone. ORBIT_LANDING_BASELINE_FIXTURE=write rewrites the file.

const landingBaselineFixture = "testdata/landing-baseline-cases.json"

// The 4fa1906 step's command, with the base named: whole files, scoped to the candidate's changed Go files.
const landingBaselineGofmtStep = `out=$(gofmt -l $(git diff --name-only %BASE% HEAD -- 'src/runner-go/*.go')); echo "$out"; test -z "$out"`

// operation_catalog.go on the base: the map's values are not aligned, which gofmt -l reports (the drift main had).
const baselineDriftedCatalog = `package main

// bgRunDescription is what the catalog says about bg_run.
var bgRunDescription = "Run a command in the background."

var catalogMCPExemptions = map[string]bool{
	"a": true,
	"longer_name":   true,
}
`

// clean.go is gofmt-clean on the base.
const baselineCleanFile = `package main

var cleanValue = 1
`

type landingBaselineFixtureRun struct {
	ExitCode   *int   `json:"exitCode"`
	OutputTail string `json:"outputTail"`
}

type landingBaselineFixtureCase struct {
	Name      string                    `json:"name"`
	Expect    string                    `json:"expect"`
	Candidate landingBaselineFixtureRun `json:"candidate"`
	Baseline  landingBaselineFixtureRun `json:"baseline"`
}

func TestLandingStepBaselineView4fa1906Shape(t *testing.T) {
	gofmt, err := exec.LookPath("gofmt")
	if err != nil {
		gofmt = filepath.Join(runtime.GOROOT(), "bin", "gofmt")
		if _, statErr := os.Stat(gofmt); statErr != nil {
			t.Skip("gofmt is not installed")
		}
	}
	t.Setenv("PATH", filepath.Dir(gofmt)+string(os.PathListSeparator)+os.Getenv("PATH"))

	r := newIntegrationRepo(t)
	r.writeIn("src/runner-go/operation_catalog.go", baselineDriftedCatalog)
	r.writeIn("src/runner-go/clean.go", baselineCleanFile)
	r.commit("base: drift already on main")
	r.push("main")
	baseSha := r.originRev("refs/heads/main")
	if out, _ := exec.Command(gofmt, "-l", filepath.Join(r.work, "src/runner-go")).Output(); !strings.Contains(string(out), "operation_catalog.go") || strings.Contains(string(out), "clean.go") {
		t.Fatalf("fixture base: gofmt -l = %q, want operation_catalog.go only", out)
	}
	command := strings.ReplaceAll(landingBaselineGofmtStep, "%BASE%", baseSha)

	// §1.2: on a plain checkout of the base the step passes vacuously, which is why the view keeps the candidate HEAD.
	if out, err := exec.Command("bash", "-c", command).CombinedOutput(); err != nil {
		t.Fatalf("step on a plain base checkout: %v %q, want exit 0 (nothing to check)", err, out)
	}
	// The candidate's edit: one line of the drifted file, itself gofmt-clean.
	cleanEdit := strings.Replace(baselineDriftedCatalog, "Run a command in the background.", "Run a command in the background; routine commands start unasked.", 1)

	candidate := func(name string, files map[string]string) (sha, tree, ref string) {
		r.checkoutNew("orbit/task/"+name, "main")
		for path, content := range files {
			r.writeIn(path, content)
		}
		sha = r.commit(name)
		tree = strings.TrimSpace(mustGit(t, r.work, "rev-parse", sha+"^{tree}"))
		ref = "refs/heads/orbit/candidate/" + name
		mustGit(t, r.work, "push", "origin", sha+":"+ref)
		r.checkout("main")
		return sha, tree, ref
	}
	run := func(name, sha, tree, ref string) IntegrationCheckResult {
		t.Helper()
		res := runIntegrationJob(IntegrationJobCommand{
			JobID:              "job-" + name,
			Kind:               "LANDING_STEP_SHELL",
			WorkDir:            r.work,
			RemoteName:         "origin",
			RefAuthority:       "REMOTE",
			UpstreamRef:        "refs/heads/main",
			TargetRef:          "refs/heads/main",
			CandidateID:        name,
			CandidateRef:       ref,
			CandidateCommitSha: sha,
			CandidateTreeSha:   tree,
			BaselineSha:        baseSha,
			PlanStepID:         "step-gofmt",
			ShellStep:          &IntegrationShellStepSpec{Name: "gofmt clean on modified Go files", Command: command},
			scratchRoot:        t.TempDir(),
		}, silent)
		if res.State != "CHECK_FAILED" || res.Phase != "CHECK" || res.ErrorCode != "" {
			t.Fatalf("%s: result = %s/%s %s %v, want CHECK_FAILED/CHECK", name, res.State, res.Phase, res.ErrorCode, res.ErrorDetail)
		}
		if len(res.Checks) != 1 || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 1 {
			t.Fatalf("%s: checks = %+v, want one check that exited 1", name, res.Checks)
		}
		b := res.Checks[0].Baseline
		if b == nil || b.Error != "" || b.BaseSha != baseSha || b.ExitCode == nil {
			t.Fatalf("%s: baseline = %+v, want a run on base %s", name, b, baseSha)
		}
		return res.Checks[0]
	}
	lines := func(tail string) []string { return strings.Fields(tail) }

	var cases []landingBaselineFixtureCase

	// SAME: the candidate's red is exactly main's: the one drifted file, exit 1 on both sides.
	sha, tree, ref := candidate("cand-4fa1906", map[string]string{"src/runner-go/operation_catalog.go": cleanEdit})
	same := run("cand-4fa1906", sha, tree, ref)
	if *same.Baseline.ExitCode != 1 {
		t.Fatalf("SAME: baseline exit = %d, want 1 (main fails this exact check on these exact files)", *same.Baseline.ExitCode)
	}
	if got, want := lines(same.OutputTail), []string{"src/runner-go/operation_catalog.go"}; strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("SAME: candidate problem lines = %q, want %q", got, want)
	}
	if strings.Join(lines(same.Baseline.OutputTail), ",") != strings.Join(lines(same.OutputTail), ",") {
		t.Fatalf("SAME: baseline output %q is not the candidate's %q", same.Baseline.OutputTail, same.OutputTail)
	}
	cases = append(cases, fixtureCase("4fa1906 shape: gofmt drift on base, candidate edits the drifted file cleanly", "SAME", same))

	// DIFFERENT: the twin also adds a drift line to a file that is clean on main.
	sha, tree, ref = candidate("cand-new-drift", map[string]string{
		"src/runner-go/operation_catalog.go": cleanEdit,
		"src/runner-go/clean.go":             strings.Replace(baselineCleanFile, "var cleanValue = 1", "var cleanValue   =   1", 1),
	})
	different := run("cand-new-drift", sha, tree, ref)
	if *different.Baseline.ExitCode != 1 {
		t.Fatalf("DIFFERENT: baseline exit = %d, want 1", *different.Baseline.ExitCode)
	}
	if !strings.Contains(different.OutputTail, "src/runner-go/clean.go") || strings.Contains(different.Baseline.OutputTail, "clean.go") {
		t.Fatalf("DIFFERENT: candidate %q must name clean.go and the baseline %q must not", different.OutputTail, different.Baseline.OutputTail)
	}
	cases = append(cases, fixtureCase("twin: the candidate also adds a new drift line to a file clean on base", "DIFFERENT", different))

	want, err := json.MarshalIndent(map[string]any{"cases": cases}, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if os.Getenv("ORBIT_LANDING_BASELINE_FIXTURE") == "write" {
		if err := os.WriteFile(landingBaselineFixture, want, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("wrote %s", landingBaselineFixture)
		return
	}
	got, err := os.ReadFile(landingBaselineFixture)
	if err != nil {
		t.Fatalf("read %s: %v (ORBIT_LANDING_BASELINE_FIXTURE=write creates it)", landingBaselineFixture, err)
	}
	if string(got) != string(want) {
		t.Fatalf("%s is not what the runner reports now; rerun with ORBIT_LANDING_BASELINE_FIXTURE=write and check the server spec.\ngot:\n%s\nwant:\n%s", landingBaselineFixture, got, want)
	}
}

func fixtureCase(name, expect string, check IntegrationCheckResult) landingBaselineFixtureCase {
	return landingBaselineFixtureCase{
		Name:      name,
		Expect:    expect,
		Candidate: landingBaselineFixtureRun{ExitCode: check.ExitCode, OutputTail: check.OutputTail},
		Baseline:  landingBaselineFixtureRun{ExitCode: check.Baseline.ExitCode, OutputTail: check.Baseline.OutputTail},
	}
}

// A runner whose control plane names no base re-runs nothing, and a base this machine does not have is reported as
// a baseline with an error, never as a different job result.
func TestLandingStepBaselineNotComparable(t *testing.T) {
	r := newIntegrationRepo(t)
	r.checkoutNew("orbit/task/red", "main")
	r.write("red.txt", "red\n")
	r.writeIn("newdir/keep.txt", "only on the candidate\n")
	sha := r.commit("red")
	tree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", sha+"^{tree}"))
	ref := "refs/heads/orbit/candidate/cand-red"
	mustGit(t, r.work, "push", "origin", sha+":"+ref)
	r.checkout("main")

	job := func(baselineSha, cwd string) IntegrationCheckResult {
		t.Helper()
		res := runIntegrationJob(IntegrationJobCommand{
			JobID: "job-red", Kind: "LANDING_STEP_SHELL", WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
			CandidateID: "cand-red", CandidateRef: ref, CandidateCommitSha: sha, CandidateTreeSha: tree,
			BaselineSha: baselineSha, PlanStepID: "step-red",
			ShellStep:   &IntegrationShellStepSpec{Name: "red", Command: `test ! -f "$(git rev-parse --show-toplevel)/red.txt"`, Cwd: cwd},
			scratchRoot: t.TempDir(),
		}, silent)
		if res.State != "CHECK_FAILED" || len(res.Checks) != 1 {
			t.Fatalf("result = %s %s %+v, want CHECK_FAILED with one check", res.State, res.ErrorCode, res.Checks)
		}
		return res.Checks[0]
	}

	if b := job("", "").Baseline; b != nil {
		t.Fatalf("no baselineSha: baseline = %+v, want none (an older control plane)", b)
	}
	if b := job(strings.Repeat("ab", 20), "").Baseline; b == nil || b.Error == "" || b.ExitCode != nil {
		t.Fatalf("unknown base: baseline = %+v, want an error and no run", b)
	}
	// The base passes this check (red.txt is the candidate's), so the baseline exits 0: the red is new.
	if b := job(r.originRev("refs/heads/main"), "").Baseline; b == nil || b.Error != "" || b.ExitCode == nil || *b.ExitCode != 0 {
		t.Fatalf("base passes: baseline = %+v, want exit 0", b)
	}
	// The step's cwd is the candidate's own directory, which the base does not have.
	if b := job(r.originRev("refs/heads/main"), "newdir").Baseline; b == nil || !strings.Contains(b.Error, "base tree") || b.ExitCode != nil {
		t.Fatalf("cwd missing on base: baseline = %+v, want an error and no run", b)
	}
}

// A sandboxed step (tree "copy") is run again in the same view, built in the sandbox: the base's files staged in /work
// under the seed commit, the candidate's own files gone and the files it deleted back.
func TestLandingStepBaselineViewInASandbox(t *testing.T) {
	r := newIntegrationRepo(t)
	r.write("drift.txt", "BAD\n")
	r.write("old.txt", "BAD\n")
	r.commit("base: two files already fail the check")
	r.push("main")
	baseSha := r.originRev("refs/heads/main")
	r.checkoutNew("orbit/task/sbx-red", "main")
	r.write("drift.txt", "BAD\nedited by the candidate\n")
	mustGit(t, r.work, "rm", "-q", "old.txt")
	r.write("new.txt", "BAD\n")
	sha := r.commit("candidate")
	tree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", sha+"^{tree}"))
	ref := "refs/heads/orbit/candidate/cand-sbx-red"
	mustGit(t, r.work, "push", "origin", sha+":"+ref)
	r.checkout("main")

	sb := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
	res := runIntegrationJob(IntegrationJobCommand{
		JobID: "job-sbx-red", Kind: "LANDING_STEP_SHELL", WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
		CandidateID: "cand-sbx-red", CandidateRef: ref, CandidateCommitSha: sha, CandidateTreeSha: tree,
		BaselineSha: baseSha, PlanStepID: "step-sbx-red",
		ShellStep: &IntegrationShellStepSpec{
			Name:    "no BAD files",
			Command: "grep -l BAD *.txt | sort; ! grep -q BAD *.txt",
			Sandbox: &IntegrationShellStepSandbox{},
		},
		scratchRoot: t.TempDir(), stepSandbox: sb, sandboxPoll: time.Millisecond,
	}, silent)
	if res.State != "CHECK_FAILED" || len(res.Checks) != 1 || res.Checks[0].ExitCode == nil || *res.Checks[0].ExitCode != 1 {
		t.Fatalf("result = %s %s %+v, want CHECK_FAILED with exit 1", res.State, res.ErrorCode, res.Checks)
	}
	if got := strings.Fields(res.Checks[0].OutputTail); strings.Join(got, ",") != "drift.txt,new.txt" {
		t.Fatalf("candidate output = %q, want drift.txt and new.txt", got)
	}
	b := res.Checks[0].Baseline
	if b == nil || b.Error != "" || b.ExitCode == nil || *b.ExitCode != 1 {
		t.Fatalf("baseline = %+v, want a run that exited 1", b)
	}
	if got := strings.Fields(b.OutputTail); strings.Join(got, ",") != "drift.txt,old.txt" {
		t.Fatalf("baseline output = %q, want the base's drift.txt and old.txt (new.txt gone, old.txt back)", got)
	}

	// The same step with its tree served over a mount: the view is staged in the runner's checkout, read back through
	// the mount, and the command runs there again.
	mount := &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}
	res = runIntegrationJob(IntegrationJobCommand{
		JobID: "job-sbx-red-mount", Kind: "LANDING_STEP_SHELL", WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
		CandidateID: "cand-sbx-red", CandidateRef: ref, CandidateCommitSha: sha, CandidateTreeSha: tree,
		BaselineSha: baseSha, PlanStepID: "step-sbx-red",
		ShellStep: &IntegrationShellStepSpec{
			Name:    "no BAD files",
			Command: "grep -l BAD *.txt | sort; ! grep -q BAD *.txt",
			Sandbox: &IntegrationShellStepSandbox{Tree: landingStepTreeMount},
		},
		scratchRoot: t.TempDir(), stepSandbox: mount, sandboxPoll: time.Millisecond,
	}, silent)
	if res.State != "CHECK_FAILED" || len(res.Checks) != 1 || strings.Join(strings.Fields(res.Checks[0].OutputTail), ",") != "drift.txt,new.txt" {
		t.Fatalf("mount: result = %s %s %+v, want CHECK_FAILED naming drift.txt and new.txt", res.State, res.ErrorCode, res.Checks)
	}
	if b := res.Checks[0].Baseline; b == nil || b.Error != "" || b.ExitCode == nil || *b.ExitCode != 1 ||
		strings.Join(strings.Fields(b.OutputTail), ",") != "drift.txt,old.txt" {
		t.Fatalf("mount: baseline = %+v, want exit 1 naming the base's drift.txt and old.txt", b)
	}

	// A base the runner does not have is reported, not run.
	res = runIntegrationJob(IntegrationJobCommand{
		JobID: "job-sbx-red-2", Kind: "LANDING_STEP_SHELL", WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
		CandidateID: "cand-sbx-red", CandidateRef: ref, CandidateCommitSha: sha, CandidateTreeSha: tree,
		BaselineSha: strings.Repeat("cd", 20), PlanStepID: "step-sbx-red",
		ShellStep: &IntegrationShellStepSpec{
			Name: "no BAD files", Command: "! grep -q BAD *.txt", Sandbox: &IntegrationShellStepSandbox{},
		},
		scratchRoot: t.TempDir(), stepSandbox: &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}, sandboxPoll: time.Millisecond,
	}, silent)
	if b := res.Checks[0].Baseline; b == nil || b.Error == "" || b.ExitCode != nil {
		t.Fatalf("unknown base: baseline = %+v, want an error and no run", b)
	}
}

// staleMountSandbox is a sandbox whose mount never shows the runner's later changes: every read-back of the baseline
// view answers what the candidate had.
type staleMountSandbox struct {
	*fakeStepSandbox
	commands int
}

func (s *staleMountSandbox) run(ctx context.Context, id string, argv []string, dir string, stdout, stderr io.Writer) (int, error) {
	if len(argv) > 2 && argv[2] == landingStepMountFreshScript {
		_, _ = io.WriteString(stdout, "0000  drift.txt\n")
		return 0, nil
	}
	s.commands++
	return s.fakeStepSandbox.run(ctx, id, argv, dir, stdout, stderr)
}

// A mount the sandbox does not read the baseline view through is never compared: running the command there would run
// the candidate's files again and call the red pre-existing.
func TestLandingStepBaselineStaleMountIsNotComparable(t *testing.T) {
	previous := landingStepMountFreshWait
	landingStepMountFreshWait = 200 * time.Millisecond
	t.Cleanup(func() { landingStepMountFreshWait = previous })

	r := newIntegrationRepo(t)
	r.write("drift.txt", "BAD\n")
	r.commit("base")
	r.push("main")
	baseSha := r.originRev("refs/heads/main")
	r.checkoutNew("orbit/task/stale", "main")
	r.write("drift.txt", "BAD\nedited\n")
	sha := r.commit("candidate")
	tree := strings.TrimSpace(mustGit(t, r.work, "rev-parse", sha+"^{tree}"))
	ref := "refs/heads/orbit/candidate/cand-stale"
	mustGit(t, r.work, "push", "origin", sha+":"+ref)
	r.checkout("main")

	sb := &staleMountSandbox{fakeStepSandbox: &fakeStepSandbox{root: t.TempDir(), states: []string{"RUNNING"}}}
	res := runIntegrationJob(IntegrationJobCommand{
		JobID: "job-stale", Kind: "LANDING_STEP_SHELL", WorkDir: r.work, RemoteName: "origin", RefAuthority: "REMOTE",
		CandidateID: "cand-stale", CandidateRef: ref, CandidateCommitSha: sha, CandidateTreeSha: tree,
		BaselineSha: baseSha, PlanStepID: "step-stale",
		ShellStep: &IntegrationShellStepSpec{
			Name: "no BAD files", Command: "! grep -q BAD *.txt", Sandbox: &IntegrationShellStepSandbox{Tree: landingStepTreeMount},
		},
		scratchRoot: t.TempDir(), stepSandbox: sb, sandboxPoll: time.Millisecond,
	}, silent)
	if res.State != "CHECK_FAILED" || len(res.Checks) != 1 {
		t.Fatalf("result = %s %s %+v, want CHECK_FAILED", res.State, res.ErrorCode, res.Checks)
	}
	b := res.Checks[0].Baseline
	if b == nil || !strings.Contains(b.Error, "did not read the baseline view") || b.ExitCode != nil {
		t.Fatalf("baseline = %+v, want an error and no run", b)
	}
	if sb.commands != 1 {
		t.Fatalf("the step's command ran %d times, want once (the candidate's run only)", sb.commands)
	}
}
