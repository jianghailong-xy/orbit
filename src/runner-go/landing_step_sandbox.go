package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// A sandboxed LANDING_STEP_SHELL (docs/design/agent-first-landing.md §6.4.1): the plan asked for the step's command to
// run in a Linux Orbit Sandbox instead of on this host. The runner
//
//  1. asks the control plane for this claim's sandbox (POST /runner/integration-jobs/:id/sandbox) and waits for it to
//     be RUNNING, at most landingStepSandboxProvisionCap, giving a sandbox that failed to start one fresh retry;
//  2. seeds it with the candidate commit's bare tree: `git archive` of the commit this host verified, copied into
//     /work, then committed there so a later `git status` has something to compare with. Nothing else goes in — no
//     host overlay, no installed dependencies — and nothing of this host's checkout is read;
//  3. runs the command in /work[/cwd], its output through the same integrationOutput, idle-output kill and wall-clock
//     ceiling as a host step, killing the command by its id on every way the step ends early;
//  4. checks that the command left /work's HEAD and tracked files as the seed made them (CHECK_MUTATED_TREE).
//
// The control plane deletes the sandbox when the result arrives, so nothing here deletes it. A sandbox that cannot be
// had, or a seed that cannot be copied, ends the step ERROR with SANDBOX_PROVISION_FAILED or SANDBOX_SEED_FAILED: the
// command never ran, and the control plane routes the failure to the Coordinator, never to the change's author.

// landingStepSandboxCapabilityV1 says this runner runs a sandboxed SHELL step in its sandbox. A runner without it is
// never handed one (integration-job-relay.ts claimOne), so an older runner never runs such a step on its host.
const landingStepSandboxCapabilityV1 = "landing-step-sandbox/v1"

const (
	// landingStepSandboxProvisionCap bounds the wait for a RUNNING sandbox: a queued sandbox has no deadline of its
	// own (S35), and resolve, provision, unpack and start can take a quarter of an hour.
	landingStepSandboxProvisionCap = 25 * time.Minute
	landingStepSandboxPoll         = 5 * time.Second
	// landingStepSandboxAskErrors is how many asks in a row may fail before the provision is given up.
	landingStepSandboxAskErrors = 5
	// landingStepSandboxWorkDir is where the tree is seeded and the command runs.
	landingStepSandboxWorkDir = "/work"

	sandboxProvisionFailedCode = "SANDBOX_PROVISION_FAILED"
	sandboxSeedFailedCode      = "SANDBOX_SEED_FAILED"
)

// landingStepSandbox is what a sandboxed step needs of the control plane and of its sandbox.
type landingStepSandbox interface {
	// provision asks for this claim's sandbox; fresh deletes the claim's sandbox and makes another.
	provision(ctx context.Context, fresh bool) (*LandingStepSandboxResponse, error)
	// copyIn extracts the tar write produces into dir in the sandbox.
	copyIn(ctx context.Context, sandboxID, dir string, write func(io.Writer) error) error
	// run runs argv in dir and answers its exit status. Ended by ctx, it kills the command in the sandbox and answers
	// ctx's error.
	run(ctx context.Context, sandboxID string, argv []string, dir string, stdout, stderr io.Writer) (int, error)
	// mount serves root, read-write, at landingStepSandboxMountDir in the sandbox (tree "mount"), and answers once
	// the sandbox sees it.
	mount(ctx context.Context, sandboxID, root string) (landingStepMount, error)
}

// transportLandingStepSandbox is the runner's: the control plane's door, and the sandbox's exec socket reached with
// the runner's own credential and no session, which is what a landing step's sandbox lets in.
type transportLandingStepSandbox struct {
	t   *Transport
	job IntegrationJobCommand
}

func (s transportLandingStepSandbox) provision(ctx context.Context, fresh bool) (*LandingStepSandboxResponse, error) {
	var out LandingStepSandboxResponse
	err := s.t.do(ctx, "POST", "/runner/integration-jobs/"+s.job.JobID+"/sandbox", LandingStepSandboxRequest{
		ClaimGeneration: s.job.ClaimGeneration,
		LeaseOwner:      s.job.LeaseOwner,
		Fresh:           fresh,
	}, &out, 60*time.Second)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (s transportLandingStepSandbox) client(sandboxID string, stdout, stderr io.Writer) *sandboxExecClient {
	return newSandboxExecClientFor(s.t, sandboxID, "", strings.NewReader(""), stdout, stderr)
}

func (s transportLandingStepSandbox) copyIn(ctx context.Context, sandboxID, dir string, write func(io.Writer) error) error {
	var notes bytes.Buffer
	if err := streamIntoSandbox(ctx, s.client(sandboxID, io.Discard, &notes), dir, write); err != nil {
		if n := strings.TrimSpace(notes.String()); n != "" {
			return fmt.Errorf("%w (%s)", err, clip(n, 500))
		}
		return err
	}
	return nil
}

func (s transportLandingStepSandbox) run(ctx context.Context, sandboxID string, argv []string, dir string, stdout, stderr io.Writer) (int, error) {
	c := s.client(sandboxID, stdout, stderr)
	var mu sync.Mutex
	commandID := ""
	c.onCommandID = func(id string) {
		mu.Lock()
		commandID = id
		mu.Unlock()
	}
	code := runSandboxExecUntil(ctx, c, sandboxExecOptions{id: sandboxID, argv: argv, cwd: dir})
	if ctx.Err() == nil {
		return code, nil
	}
	mu.Lock()
	id := commandID
	mu.Unlock()
	if id != "" {
		kctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := killSandboxCommand(kctx, s.client(sandboxID, io.Discard, io.Discard), id); err != nil {
			logln("landing step: could not kill command", id, "in sandbox", sandboxID, ":", err)
		}
	}
	return code, ctx.Err()
}

// landingStepShellInSandbox runs a sandboxed step after the FETCH that verified its commit and tree (result).
func landingStepShellInSandbox(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch string, result integrationResult, report integrationReporter, progress *integrationProgress) integrationResult {
	step := cmd.ShellStep
	infra := func(code, detail string) integrationResult {
		result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", code
		result.ErrorDetail = map[string]any{"planStepId": cmd.PlanStepID, "stepName": step.Name, "detail": detail}
		return result
	}
	report("CHECK", nil)

	// The cwd is checked against the commit here, where git has it, rather than by the command failing to start.
	workDir := landingStepSandboxWorkDir
	if cwd := strings.Trim(strings.TrimSpace(step.Cwd), "/"); cwd != "" && cwd != "." {
		clean := path.Clean(cwd)
		if clean == ".." || strings.HasPrefix(clean, "../") || path.IsAbs(cwd) {
			result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", "CHECK_TREE_UNPREPARED"
			result.ErrorDetail = map[string]any{"planStepId": cmd.PlanStepID, "cwd": step.Cwd, "detail": "shellStep.cwd escapes the candidate tree"}
			return result
		}
		if kind, err := git(repoRoot, "cat-file", "-t", result.TestedSha+":"+clean); err != nil || strings.TrimSpace(kind) != "tree" {
			result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", "CHECK_TREE_UNPREPARED"
			result.ErrorDetail = map[string]any{"planStepId": cmd.PlanStepID, "cwd": step.Cwd, "detail": fmt.Sprintf("shellStep.cwd %q is not a directory in the candidate commit", step.Cwd)}
			return result
		}
		workDir = landingStepSandboxWorkDir + "/" + clean
	}

	guest := step.Sandbox.Kind != "" && step.Sandbox.Kind != "linux"
	if guest && landingStepGuestWorkDirs[step.Sandbox.Kind] == "" {
		return infra(sandboxProvisionFailedCode, fmt.Sprintf("this runner does not know the sandbox kind %q", step.Sandbox.Kind))
	}
	sb := cmd.stepSandbox
	if sb == nil {
		return infra(sandboxProvisionFailedCode, "this runner has no way to reach a sandbox")
	}
	sandboxID, failure := awaitLandingStepSandbox(stop, sb, cmd.sandboxPoll)
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	if failure != "" {
		return infra(sandboxProvisionFailedCode, failure)
	}

	if guest {
		rel := strings.TrimPrefix(strings.TrimPrefix(workDir, landingStepSandboxWorkDir), "/")
		return landingStepShellInGuest(stop, cmd, repoRoot, sandboxID, rel, result, progress, infra)
	}
	if step.Sandbox.Tree == landingStepTreeMount {
		return landingStepShellOnMount(stop, cmd, repoRoot, scratch, sandboxID, workDir, result, progress, infra)
	}

	// ── seed: the commit's bare tree (sparse-filtered when .orbit/checkout-exclude is present), committed in /work
	// so its state after the command can be compared ────────────────────────────────────────────────────────────
	changedPaths := landingStepCandidateChangedPaths(stop, repoRoot, cmd.BaselineSha, result.TestedSha)
	candArchive, err := prepareLandingStepArchive(stop, repoRoot, result.TestedSha, changedPaths)
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	if err != nil {
		return infra(sandboxSeedFailedCode, "preparing the candidate tree for the sandbox: "+err.Error())
	}
	seedErr := copyLandingStepTree(stop, sb, sandboxID, landingStepSandboxWorkDir, candArchive.write)
	candArchive.cleanup()
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	if seedErr != nil {
		return infra(sandboxSeedFailedCode, "copying the candidate tree into the sandbox: "+seedErr.Error())
	}
	var seedOut, seedErrOut bytes.Buffer
	code, err := sb.run(stop, sandboxID, []string{"sh", "-c", landingStepSeedScript}, landingStepSandboxWorkDir, &seedOut, &seedErrOut)
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	seedHead := strings.TrimSpace(seedOut.String())
	if err != nil || code != 0 || !fullSha.MatchString(seedHead) {
		detail := strings.TrimSpace(seedErrOut.String() + "\n" + seedOut.String())
		if code == 127 {
			detail = "the sandbox's image has no git, which the step's tree check needs: " + detail
		}
		return infra(sandboxSeedFailedCode, fmt.Sprintf("recording the seeded tree in the sandbox (exit %d): %s", code, clip(detail, 1000)))
	}

	outcome, ended, ok := runLandingStepCommand(stop, cmd, sb, sandboxID, workDir, result, progress)
	if !ok {
		return ended
	}
	result.Checks = []IntegrationCheckResult{outcome}

	// CHECK_MUTATED_TREE, in the sandbox: the seed's commit still checked out, and no tracked file changed.
	var after, afterErr bytes.Buffer
	code, err = sb.run(stop, sandboxID, []string{"sh", "-c", landingStepMutationScript}, landingStepSandboxWorkDir, &after, &afterErr)
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	lines := strings.SplitN(after.String(), "\n", 2)
	head := strings.TrimSpace(lines[0])
	dirty := ""
	if len(lines) > 1 {
		dirty = strings.TrimSpace(lines[1])
	}
	if err != nil || code != 0 {
		return infra(sandboxSeedFailedCode, fmt.Sprintf("reading the tree's state after the step (exit %d): %s", code, clip(strings.TrimSpace(afterErr.String()), 1000)))
	}
	if head != seedHead || dirty != "" {
		return landingStepMutatedTree(cmd, result, head, seedHead, dirty)
	}

	if outcome.ExitCode == nil || *outcome.ExitCode != outcome.ExpectedExitCode {
		if outcome.ExitCode != nil && strings.TrimSpace(cmd.BaselineSha) != "" {
			baseline, ended, ok := landingStepSandboxBaselineRun(stop, cmd, repoRoot, sb, sandboxID, workDir, result, progress)
			if !ok {
				return ended
			}
			result.Checks[0].Baseline = baseline
		}
		result.State, result.Phase = "CHECK_FAILED", "CHECK"
		return result
	}
	result.State, result.Phase = "READY", "CHECK"
	return result
}

// landingStepSandboxBaselineDir is where the base commit's tree is copied before it is staged into /work.
const landingStepSandboxBaselineDir = "/work.baseline"

// landingStepBaselineStageScript turns /work into the baseline view, run in /work: the candidate's tracked files go,
// the base's files take their place and are staged, and the seed commit stays HEAD, as the candidate commit stays HEAD
// on the host. Untracked output the command left stays, as it does on the host. It prints the staged tree, which the
// runner compares with the base tree, and fails if a tracked file differs from what is staged.
const landingStepBaselineStageScript = `set -e
git ls-files -z | xargs -0 rm -f --
cp -a ../work.baseline/. .
git add -u
(cd ../work.baseline && find . \( -type f -o -type l \) -print0) | xargs -0 git add -f --
git diff --quiet
git write-tree`

// landingStepBaselineViewScript prints the staged tree, and fails if a tracked file differs from it.
const landingStepBaselineViewScript = `set -e
git diff --quiet
git write-tree`

// landingStepSandboxBaselineRun is landingStepBaseline in a copy-mode sandbox: the base commit's tree is copied in and
// staged over the seed, the command runs again in the same directory under the same limits, and the view is checked
// before and after. ok is false only when the job itself ended (stopped, cancelled, its claim lost), with ended its
// result.
func landingStepSandboxBaselineRun(stop context.Context, cmd IntegrationJobCommand, repoRoot string, sb landingStepSandbox, sandboxID, workDir string, result integrationResult, progress *integrationProgress) (baseline *IntegrationCheckBaseline, ended integrationResult, ok bool) {
	baseSha := strings.ToLower(strings.TrimSpace(cmd.BaselineSha))
	baseline = &IntegrationCheckBaseline{BaseSha: baseSha}
	notComparable := func(detail string) (*IntegrationCheckBaseline, integrationResult, bool) {
		baseline.Error = clip(detail, 1000)
		return baseline, result, true
	}
	if !fullSha.MatchString(baseSha) {
		return notComparable("baselineSha is not an exact 40-hex commit")
	}
	if _, err := git(repoRoot, "rev-parse", "--verify", "--quiet", baseSha+"^{tree}"); err != nil {
		return notComparable("base commit " + baseSha + " is not in this runner's repository")
	}
	changedPaths := landingStepCandidateChangedPaths(stop, repoRoot, baseSha, result.TestedSha)
	baseArchive, err := prepareLandingStepArchive(stop, repoRoot, baseSha, changedPaths)
	if stop.Err() != nil {
		return nil, integrationStoppedResult(stop, "CHECK"), false
	}
	if err != nil {
		return notComparable("preparing the base tree for the sandbox: " + err.Error())
	}
	baseTree := baseArchive.treeSha
	viewDrift := func(script string) (string, bool) {
		var out, errOut bytes.Buffer
		code, err := sb.run(stop, sandboxID, []string{"sh", "-c", script}, landingStepSandboxWorkDir, &out, &errOut)
		if stop.Err() != nil {
			return "", false
		}
		if got := strings.ToLower(strings.TrimSpace(out.String())); err != nil || code != 0 || got != baseTree {
			return fmt.Sprintf("exit %d, staged tree %q, want the base tree %s: %s", code, clip(got, 100), baseTree, clip(strings.TrimSpace(errOut.String()), 500)), true
		}
		return "", true
	}

	copyErr := copyLandingStepTree(stop, sb, sandboxID, landingStepSandboxBaselineDir, baseArchive.write)
	baseArchive.cleanup()
	if copyErr != nil {
		if stop.Err() != nil {
			return nil, integrationStoppedResult(stop, "CHECK"), false
		}
		return notComparable("copying the base tree into the sandbox: " + copyErr.Error())
	}
	if drift, alive := viewDrift(landingStepBaselineStageScript); !alive {
		return nil, integrationStoppedResult(stop, "CHECK"), false
	} else if drift != "" {
		return notComparable("staging the base tree in the sandbox: " + drift)
	}
	if rel := strings.TrimPrefix(workDir, landingStepSandboxWorkDir); rel != "" {
		code, err := sb.run(stop, sandboxID, []string{"test", "-d", "." + rel}, landingStepSandboxWorkDir, io.Discard, io.Discard)
		if stop.Err() != nil {
			return nil, integrationStoppedResult(stop, "CHECK"), false
		}
		if err != nil || code != 0 {
			return notComparable("in the base tree, shellStep.cwd " + cmd.ShellStep.Cwd + " is not a directory")
		}
	}

	started := time.Now()
	uploadBaselineHeading(progress, baseSha)
	run, ended, ok := runLandingStepCommand(stop, cmd, sb, sandboxID, workDir, result, progress)
	if !ok {
		if ended.ErrorCode == stepOutputStalledCode || ended.ErrorCode == stepWallTimeoutCode {
			return notComparable("the baseline run was killed: " + ended.ErrorCode)
		}
		return nil, ended, false
	}
	if run.ExitCode == nil {
		return notComparable("the baseline run produced no exit code")
	}
	if drift, alive := viewDrift(landingStepBaselineViewScript); !alive {
		return nil, integrationStoppedResult(stop, "CHECK"), false
	} else if drift != "" {
		return notComparable("the command changed the baseline view: " + drift)
	}
	baseline.ExitCode = run.ExitCode
	baseline.DurationMs = time.Since(started).Milliseconds()
	baseline.OutputTail = run.OutputTail
	return baseline, result, true
}

// landingStepArchive is a commit's tree prepared for copying into a sandbox: either the commit's full tree (when
// .orbit/checkout-exclude is absent or leaves nothing out at commitSha) or a filtered tree built in a throwaway bare
// repository that borrows repoRoot's objects via alternates.
type landingStepArchive struct {
	treeSha string
	// repo is the repository that holds treeSha's objects.
	repo    string
	write   func(io.Writer) error
	cleanup func()
}

// landingStepCandidateChangedPaths returns every path added, modified, deleted, or renamed between baseSha and
// candidateSha. Passing --no-renames reports both the old and new paths of a rename so the candidate archive keeps the
// new path and the baseline archive keeps the old path. Returns nil when baseSha is absent, invalid, equal to
// candidateSha, or not present in repoRoot.
func landingStepCandidateChangedPaths(ctx context.Context, repoRoot, baseSha, candidateSha string) []string {
	baseSha = strings.ToLower(strings.TrimSpace(baseSha))
	candidateSha = strings.ToLower(strings.TrimSpace(candidateSha))
	if !fullSha.MatchString(baseSha) || !fullSha.MatchString(candidateSha) || baseSha == candidateSha {
		return nil
	}
	cmd := exec.CommandContext(ctx, "git", "-C", repoRoot, "diff", "--name-only", "-z", "--no-renames", baseSha, candidateSha)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSuffix(string(out), "\x00")
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "\x00")
}

// prepareLandingStepArchive prepares the tar archive writer and expected git tree SHA for commitSha. When
// .orbit/checkout-exclude exists at commitSha, paths are filtered with `git sparse-checkout check-rules --no-cone`
// (honoring all `!` re-inclusion patterns) unioned with extraKeep (candidate changed paths), and a filtered tree
// object is built in a throwaway bare repo sharing repoRoot's objects via alternates. When .orbit/checkout-exclude is
// absent (or excludes no paths), the full commit tree is archived unchanged.
func prepareLandingStepArchive(stop context.Context, repoRoot, commitSha string, extraKeep []string) (*landingStepArchive, error) {
	fullTree, err := gitCtx(stop, repoRoot, "rev-parse", "--verify", "--quiet", commitSha+"^{tree}")
	if err != nil {
		return nil, fmt.Errorf("reading tree of %s: %w", commitSha, err)
	}
	fullTree = strings.ToLower(strings.TrimSpace(fullTree))
	unfiltered := &landingStepArchive{
		treeSha: fullTree,
		repo:    repoRoot,
		write:   gitArchiveOf(stop, repoRoot, commitSha),
		cleanup: func() {},
	}

	declared := checkoutExclusions(repoRoot, commitSha)
	if len(declared) == 0 {
		return unfiltered, nil
	}

	listCmd := exec.CommandContext(stop, "git", "-C", repoRoot, "ls-tree", "-r", "-z", "--name-only", commitSha)
	listCmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_OPTIONAL_LOCKS=0")
	listOut, err := listCmd.Output()
	if err != nil {
		return nil, fmt.Errorf("listing tree of %s: %w", commitSha, gitFailure(err))
	}
	trimmed := strings.TrimSuffix(string(listOut), "\x00")
	if trimmed == "" {
		return unfiltered, nil
	}
	allPaths := strings.Split(trimmed, "\x00")

	kept, err := sparseCheckoutKeepsCtx(stop, repoRoot, declared, allPaths)
	if err != nil {
		if stop.Err() != nil {
			return nil, stop.Err()
		}
		logln(fmt.Sprintf("landing step: sparse-checkout check-rules failed for %s (%v); archiving full tree", shortSha(commitSha), err))
		return unfiltered, nil
	}

	keepSet := make(map[string]struct{}, len(kept)+len(extraKeep))
	for _, p := range kept {
		if p != "" {
			keepSet[p] = struct{}{}
		}
	}
	for _, p := range extraKeep {
		if p != "" {
			keepSet[p] = struct{}{}
		}
	}

	var removeBuf bytes.Buffer
	removed := 0
	for _, p := range allPaths {
		if _, ok := keepSet[p]; !ok {
			removeBuf.WriteString(p)
			removeBuf.WriteByte(0)
			removed++
		}
	}
	if removed == 0 {
		return unfiltered, nil
	}

	objectsDir, err := gitCtx(stop, repoRoot, "rev-parse", "--path-format=absolute", "--git-path", "objects")
	if err != nil {
		return nil, fmt.Errorf("locating git objects for %s: %w", commitSha, err)
	}
	tmp, err := os.MkdirTemp("", "orbit-landing-sparse-*")
	if err != nil {
		return nil, err
	}
	cleanup := func() { _ = os.RemoveAll(tmp) }
	ok := false
	defer func() {
		if !ok {
			cleanup()
		}
	}()

	bareRepo := filepath.Join(tmp, "repo")
	indexFile := filepath.Join(tmp, "index")
	emptyDir := filepath.Join(tmp, "empty")
	if err := os.MkdirAll(emptyDir, 0o700); err != nil {
		return nil, err
	}
	if _, err := seedGit(stop, tmp, nil, "-c", "gc.auto=0", "-c", "maintenance.auto=false", "init", "-q", "--bare", bareRepo); err != nil {
		return nil, fmt.Errorf("initializing sparse tree repo: %w", err)
	}
	if err := os.WriteFile(filepath.Join(bareRepo, "objects", "info", "alternates"), []byte(strings.TrimSpace(objectsDir)+"\n"), 0o600); err != nil {
		return nil, err
	}
	indexEnv := []string{"GIT_INDEX_FILE=" + indexFile}
	if _, err := seedGit(stop, tmp, indexEnv, "--git-dir="+bareRepo, "--work-tree="+emptyDir, "read-tree", commitSha); err != nil {
		return nil, fmt.Errorf("reading %s into sparse index: %w", commitSha, err)
	}
	rmCmd := seedGitCmd(stop, tmp, indexEnv, "--git-dir="+bareRepo, "--work-tree="+emptyDir, "update-index", "--force-remove", "-z", "--stdin")
	rmCmd.Stdin = &removeBuf
	if out, err := rmCmd.CombinedOutput(); err != nil {
		return nil, fmt.Errorf("filtering sparse index for %s: %v: %s", commitSha, err, lastLine(string(out)))
	}
	filteredTree, err := seedGit(stop, tmp, indexEnv, "--git-dir="+bareRepo, "--work-tree="+emptyDir, "write-tree")
	if err != nil {
		return nil, fmt.Errorf("writing filtered tree for %s: %w", commitSha, err)
	}
	filteredTree = strings.ToLower(strings.TrimSpace(filteredTree))
	if !fullSha.MatchString(filteredTree) {
		return nil, fmt.Errorf("unexpected filtered tree sha %q for %s", filteredTree, commitSha)
	}

	ok = true
	return &landingStepArchive{
		treeSha: filteredTree,
		repo:    bareRepo,
		write:   gitArchiveTreeOf(stop, bareRepo, filteredTree),
		cleanup: cleanup,
	}, nil
}

// gitArchiveOf writes the commit's tree as a tar, as a sandbox is seeded with it.
func gitArchiveOf(stop context.Context, repoRoot, sha string) func(io.Writer) error {
	return func(w io.Writer) error {
		archive := exec.CommandContext(stop, "git", "-C", repoRoot, "archive", "--format=tar", sha)
		var stderr bytes.Buffer
		archive.Stdout, archive.Stderr = w, &stderr
		if err := archive.Run(); err != nil {
			return fmt.Errorf("git archive %s: %v %s", sha, err, strings.TrimSpace(stderr.String()))
		}
		return nil
	}
}

// gitArchiveTreeOf writes a tree object from gitDir as a tar.
func gitArchiveTreeOf(stop context.Context, gitDir, treeSha string) func(io.Writer) error {
	return func(w io.Writer) error {
		archive := exec.CommandContext(stop, "git", "--git-dir="+gitDir, "archive", "--format=tar", treeSha)
		var stderr bytes.Buffer
		archive.Stdout, archive.Stderr = w, &stderr
		if err := archive.Run(); err != nil {
			return fmt.Errorf("git archive %s: %v %s", treeSha, err, strings.TrimSpace(stderr.String()))
		}
		return nil
	}
}

// runLandingStepCommand runs the step's command in the sandbox under the same limits as on the host. ok is false when
// the step ended there (stopped, or past a limit), with ended its result.
func runLandingStepCommand(stop context.Context, cmd IntegrationJobCommand, sb landingStepSandbox, sandboxID, workDir string, result integrationResult, progress *integrationProgress) (outcome IntegrationCheckResult, ended integrationResult, ok bool) {
	step := cmd.ShellStep
	// ── the command, under the same limits as on the host ────────────────────────────────────────────────────
	expectedExit := 0
	if step.ExpectedExitCode != nil {
		expectedExit = *step.ExpectedExitCode
	}
	idleLimit := cmd.idleOutputTimeout
	if idleLimit <= 0 {
		idleLimit = landingStepIdleOutputTimeout
	}
	hardCeiling := landingStepWallCeiling(cmd)
	started := time.Now()
	const wireCheckName = "LANDING_CHECK"
	currentCheck := &IntegrationJobCurrentCheck{
		Name:          wireCheckName,
		Index:         1,
		Count:         1,
		BudgetSeconds: int(hardCeiling / time.Second),
		StartedAt:     started.UTC().Format(time.RFC3339Nano),
	}
	var exitCode int
	output, runErr, stopErr, limitCause := runStepWithIdleLimit(stop, idleLimit, hardCeiling,
		func(out *integrationOutput) {
			if progress != nil {
				progress.beginStep("CHECK", "", currentCheck, out)
				progress.uploadOutput(out, IntegrationJobOutputCheck{Name: wireCheckName, Index: 1})
			}
		},
		func(ctx context.Context, onStart func(*integrationOutput)) (*integrationOutput, error, error) {
			out := newIntegrationOutput()
			onStart(out)
			code, err := sb.run(ctx, sandboxID, landingStepCommandArgv(step.Sandbox.Kind, step.Command), workDir, out, out)
			out.closeSink()
			exitCode = code
			switch cause := integrationCauseOutcome(ctx); cause {
			case errIntegrationCancelled, errIntegrationClaimLost, errIntegrationInterrupted:
				return out, err, cause
			}
			return out, err, nil
		},
	)
	if progress != nil {
		progress.endStep()
	}
	outcome = IntegrationCheckResult{
		Name:             wireCheckName,
		Command:          step.Command,
		ExpectedExitCode: expectedExit,
		DurationMs:       time.Since(started).Milliseconds(),
		OutputTail:       output.text(progress.redactor()),
	}
	if stopErr != nil {
		return outcome, integrationStepEnded(stopErr, "CHECK"), false
	}
	if limited, ok := landingStepLimitResult(cmd, result, &outcome, output, limitCause, idleLimit, hardCeiling, progress); ok {
		return outcome, limited, false
	}
	if runErr != nil {
		outcome.OutputTail = tailOf(outcome.OutputTail+"\n"+runErr.Error(), integrationOutputTail)
	} else {
		outcome.ExitCode = &exitCode
	}
	addFailureLines(&outcome, output, 1, progress)
	return outcome, result, true
}

// copyLandingStepTree copies the tree into /work, starting over when the copy's connection drops mid-stream, as a
// session's seed does (sandboxSeeder.copy): every attempt sends the same archive, which the sandbox extracts over
// what a cut attempt left, by name. A refusal, a non-zero exit in the sandbox or a failing `git archive` is not a
// dropped connection and ends the seed at once.
func copyLandingStepTree(stop context.Context, sb landingStepSandbox, sandboxID, dir string, write func(io.Writer) error) error {
	for attempt := 1; ; attempt++ {
		err := sb.copyIn(stop, sandboxID, dir, write)
		var lost *copyConnectionLost
		if err == nil || !errors.As(err, &lost) || attempt >= sandboxSeedCopyAttempts {
			if err != nil && attempt > 1 {
				return fmt.Errorf("%w (after %d attempts)", err, attempt)
			}
			return err
		}
		wait := sandboxSeedRetryWait(attempt - 1)
		logln(fmt.Sprintf("landing step: the copy into sandbox %s lost its connection (%v); copying it again in %s (attempt %d of %d)",
			sandboxID, lost, wait, attempt+1, sandboxSeedCopyAttempts))
		select {
		case <-stop.Done():
			return err
		case <-time.After(wait):
		}
	}
}

// awaitLandingStepSandbox asks for the claim's sandbox until it is RUNNING. It answers the sandbox, or why there is
// none. A sandbox that FAILED to start is given one fresh retry.
func awaitLandingStepSandbox(stop context.Context, sb landingStepSandbox, poll time.Duration) (string, string) {
	if poll <= 0 {
		poll = landingStepSandboxPoll
	}
	deadline := time.Now().Add(landingStepSandboxProvisionCap)
	fresh, retried, errs := false, false, 0
	lastState := ""
	for {
		resp, err := sb.provision(stop, fresh)
		fresh = false
		switch {
		case stop.Err() != nil:
			return "", ""
		case err != nil:
			// A 4xx is an answer, not a hiccup: the claim moved on (409, 404, and the job's stop follows), sandboxes
			// are off for the account, or the step is no sandbox step. Asking again changes none of them.
			var refused *transportHTTPError
			if errors.As(err, &refused) && (refused.permanent || (refused.statusCode >= 400 && refused.statusCode < 500 && refused.statusCode != 408 && refused.statusCode != 429)) {
				return "", "the control plane refused the sandbox: " + err.Error()
			}
			if errs++; errs >= landingStepSandboxAskErrors {
				return "", "asking for the sandbox failed " + fmt.Sprint(errs) + " times: " + err.Error()
			}
		case resp.State == "RUNNING":
			return resp.SandboxID, ""
		case resp.State == "FAILED":
			if retried {
				return "", "the sandbox failed to start twice: " + resp.Failure
			}
			retried, fresh, errs = true, true, 0
			logln("landing step: sandbox", resp.SandboxID, "failed to start (", resp.Failure, "); asking for another")
			continue
		case resp.State == "CANCELLED":
			return "", "the sandbox was cancelled before it started"
		default:
			errs, lastState = 0, resp.State
		}
		if time.Now().After(deadline) {
			return "", fmt.Sprintf("the sandbox was not running after %s (last %s)", landingStepSandboxProvisionCap, lastState)
		}
		select {
		case <-stop.Done():
			return "", ""
		case <-time.After(poll):
		}
	}
}

// landingStepSeedScript turns the copied tree into one commit and prints it: the state the step's command must leave
// as it found it. `add -f`, because a tracked file a .gitignore matches is still the commit's. gc.auto=0 and
// maintenance.auto=false are passed on every git command and persisted in .git/config so neither the seed commit nor
// later git commands in /work spawn a detached `git gc` / `git repack` alongside the step command.
const landingStepSeedScript = `set -e
git -c gc.auto=0 -c maintenance.auto=false init -q .
git config gc.auto 0
git config maintenance.auto false
git -c gc.auto=0 -c maintenance.auto=false add -A -f .
git -c gc.auto=0 -c maintenance.auto=false -c user.name=orbit -c user.email=orbit@localhost -c commit.gpgsign=false commit -q --no-verify --allow-empty -m "landing candidate"
git rev-parse HEAD`

// landingStepMutationScript prints HEAD, then every tracked file that differs from it.
const landingStepMutationScript = `set -e
git rev-parse HEAD
git status --porcelain --untracked-files=no`

// landingStepCommandArgv runs the command as the host does, under `bash -lc`, or `sh -c` in an image without bash,
// with the image's PATH kept over the login profile's (sandboxCommandScript).
// On macOS it is bash as a login shell, and on Windows PowerShell 7, as bg_run {sandbox} runs a command there.
func landingStepCommandArgv(kind, command string) []string {
	switch kind {
	case landingStepKindMacos:
		return append(append([]string{}, macosBash...), command)
	case landingStepKindWindows:
		return append(append([]string{}, windowsPwsh...), windowsCommandScript(command))
	}
	return []string{"sh", "-c", sandboxCommandScript, "landing-step", command}
}
