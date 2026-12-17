package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"orbit/mountfs"
)

// A sandboxed LANDING_STEP_SHELL whose plan chose `tree: "mount"` (docs/design/agent-first-landing.md §6.4.1): nothing
// is copied into the sandbox. The runner checks the candidate commit out here, serves that checkout read-write at
// /mnt/worktree over the sandbox's worktree mount (the same mountfs a session's mount runs), and runs the command
// there. Once it ends, every change it made is drained back to the checkout, and the tree check reads the checkout
// with this host's own git. The checkout is the job's scratch worktree, which the job removes as it ends.

// landingStepSandboxMountCapabilityV1 says this runner serves a sandboxed step's tree over a mount. A runner without it
// is never handed such a step (integration-job-relay.ts claimOne).
const landingStepSandboxMountCapabilityV1 = "landing-step-sandbox-mount/v1"

const (
	landingStepTreeMount = "mount"
	// landingStepSandboxMountDir is where a sandbox sees a mount (sandbox-init's worktreeTarget).
	landingStepSandboxMountDir = "/mnt/worktree"
	// landingStepMountDrainWait bounds the wait for the command's last writes to reach the checkout.
	landingStepMountDrainWait = 2 * time.Minute
)

// landingStepMount is a step's mount while it serves.
type landingStepMount interface {
	// drain waits until every change the sandbox made has reached the checkout, and says which did not.
	drain(ctx context.Context) error
	// end stops serving and unmounts. It may be called more than once.
	end()
}

// landingStepShellOnMount runs a `tree: "mount"` step in its RUNNING sandbox. workDir is the command's directory as
// /work[/cwd]; on the mount it is /mnt/worktree[/cwd].
func landingStepShellOnMount(stop context.Context, cmd IntegrationJobCommand, repoRoot, scratch, sandboxID, workDir string,
	result integrationResult, progress *integrationProgress, infra func(code, detail string) integrationResult) integrationResult {
	sb := cmd.stepSandbox
	if _, err := git(repoRoot, "worktree", "add", "--detach", scratch, result.TestedSha); err != nil {
		return infra(sandboxSeedFailedCode, "checking the candidate out on the runner for the mount: "+gitStderr(err))
	}
	mounted, err := sb.mount(stop, sandboxID, scratch)
	if stop.Err() != nil {
		if mounted != nil {
			mounted.end()
		}
		return integrationStoppedResult(stop, "CHECK")
	}
	if err != nil {
		return infra(sandboxSeedFailedCode, "serving the candidate tree to the sandbox over a mount: "+err.Error())
	}
	defer mounted.end()

	dir := landingStepSandboxMountDir + strings.TrimPrefix(workDir, landingStepSandboxWorkDir)
	outcome, ended, ok := runLandingStepCommand(stop, cmd, sb, sandboxID, dir, result, progress)
	if !ok {
		return ended
	}
	result.Checks = []IntegrationCheckResult{outcome}

	// CHECK_MUTATED_TREE, on this host: once the command's writes are all here, the commit is still checked out and
	// no tracked file changed.
	if err := mounted.drain(stop); err != nil {
		if stop.Err() != nil {
			return integrationStoppedResult(stop, "CHECK")
		}
		return infra(sandboxSeedFailedCode, "bringing the command's changes back over the mount: "+err.Error())
	}
	head, err := git(scratch, "rev-parse", "HEAD")
	if err != nil {
		return infra(sandboxSeedFailedCode, "reading the tree's state after the step: "+gitStderr(err))
	}
	dirty, err := git(scratch, "status", "--porcelain", "--untracked-files=no")
	if err != nil {
		return infra(sandboxSeedFailedCode, "reading the tree's state after the step: "+gitStderr(err))
	}
	if head != result.TestedSha || dirty != "" {
		return landingStepMutatedTree(cmd, result, head, result.TestedSha, dirty)
	}
	if outcome.ExitCode == nil || *outcome.ExitCode != outcome.ExpectedExitCode {
		if outcome.ExitCode != nil && strings.TrimSpace(cmd.BaselineSha) != "" {
			baseline, ended, ok := landingStepMountBaselineRun(stop, cmd, scratch, sb, sandboxID, dir, mounted, result, progress)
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

// landingStepMountFreshPaths bounds how many of the paths the baseline view changed are read back through the mount.
const landingStepMountFreshPaths = 200

// landingStepMountFreshWait is how long the sandbox is given to see the baseline view through its mount. A variable
// only so a test can shorten it.
var landingStepMountFreshWait = 15 * time.Second

// landingStepMountFreshScript prints, for each path it is given (relative to the mount, where it runs), the file's
// sha256 or that it is absent, so the runner can tell the sandbox reads the files it staged. It writes the path itself:
// some sha256sum builds mark the name they print (" *path" for a binary read, Git for Windows' default).
const landingStepMountFreshScript = `for p; do if [ -e "$p" ]; then s=$(sha256sum < "$p") || exit 1; echo "${s%% *}  $p"; else echo "absent  $p"; fi; done`

// landingStepMountBaselineRun is landingStepBaseline for a `tree: "mount"` step: the view is staged in the runner's
// checkout as on the host, and the command runs again in the sandbox through the same mount. A sandbox that read what
// its mount last served would run the candidate's files again and call the red pre-existing, so before it runs, the
// sandbox must read back, for the paths the view changed, the base's content (or their absence); the view is not
// compared otherwise. ok is false only when the job itself ended, with ended its result.
func landingStepMountBaselineRun(stop context.Context, cmd IntegrationJobCommand, scratch string, sb landingStepSandbox, sandboxID, dir string,
	mounted landingStepMount, result integrationResult, progress *integrationProgress) (baseline *IntegrationCheckBaseline, ended integrationResult, ok bool) {
	baseSha := strings.ToLower(strings.TrimSpace(cmd.BaselineSha))
	baseline = &IntegrationCheckBaseline{BaseSha: baseSha}
	notComparable := func(detail string) (*IntegrationCheckBaseline, integrationResult, bool) {
		baseline.Error = clip(detail, 1000)
		return baseline, result, true
	}
	stopped := func() (*IntegrationCheckBaseline, integrationResult, bool) {
		return nil, integrationStoppedResult(stop, "CHECK"), false
	}
	if !fullSha.MatchString(baseSha) {
		return notComparable("baselineSha is not an exact 40-hex commit")
	}
	baseTree, err := git(scratch, "rev-parse", "--verify", "--quiet", baseSha+"^{tree}")
	if err != nil {
		return notComparable("base commit " + baseSha + " is not in this runner's repository")
	}
	baseTree = strings.ToLower(strings.TrimSpace(baseTree))
	changed, err := git(scratch, "diff-tree", "-r", "--no-renames", "--name-only", result.TestedSha, baseTree)
	if err != nil {
		return notComparable("listing what the baseline view changes: " + gitStderr(err))
	}
	if _, err := git(scratch, "read-tree", "--reset", "-u", baseTree); err != nil {
		return notComparable("could not stage the base tree under the candidate HEAD: " + gitStderr(err))
	}
	if detail := landingBaselineViewDrift(scratch, result.TestedSha, baseTree); detail != "" {
		return notComparable("the baseline view does not hold the base tree: " + detail)
	}
	if _, err := resolveCandidateStepCwd(scratch, cmd.ShellStep.Cwd); err != nil {
		return notComparable("in the base tree, " + err.Error())
	}

	// What the sandbox must read back: each changed path's sha256 in the view, or that it is gone.
	var paths, want []string
	for _, p := range strings.Split(changed, "\n") {
		if p = strings.TrimSpace(p); p == "" || len(paths) == landingStepMountFreshPaths {
			continue
		}
		data, err := os.ReadFile(filepath.Join(scratch, filepath.FromSlash(p)))
		switch {
		case err == nil:
			sum := sha256.Sum256(data)
			want = append(want, hex.EncodeToString(sum[:])+"  "+p)
		case errors.Is(err, fs.ErrNotExist):
			want = append(want, "absent  "+p)
		default:
			continue // a symlink to a directory, say: not read back
		}
		paths = append(paths, p)
	}
	if len(paths) > 0 {
		deadline := time.Now().Add(landingStepMountFreshWait)
		for {
			var out bytes.Buffer
			code, err := sb.run(stop, sandboxID, append([]string{"sh", "-c", landingStepMountFreshScript, "sh"}, paths...), landingStepSandboxMountDir, &out, io.Discard)
			if stop.Err() != nil {
				return stopped()
			}
			if err == nil && code == 0 && strings.Join(strings.Fields(out.String()), " ") == strings.Join(strings.Fields(strings.Join(want, "\n")), " ") {
				break
			}
			if time.Now().After(deadline) {
				return notComparable(fmt.Sprintf("the sandbox did not read the baseline view through its mount within %s (exit %d)", landingStepMountFreshWait, code))
			}
			select {
			case <-stop.Done():
				return stopped()
			case <-time.After(500 * time.Millisecond):
			}
		}
	}

	started := time.Now()
	uploadBaselineHeading(progress, baseSha)
	run, ended, ok := runLandingStepCommand(stop, cmd, sb, sandboxID, dir, result, progress)
	if !ok {
		if ended.ErrorCode == stepOutputStalledCode || ended.ErrorCode == stepWallTimeoutCode {
			return notComparable("the baseline run was killed: " + ended.ErrorCode)
		}
		return nil, ended, false
	}
	if run.ExitCode == nil {
		return notComparable("the baseline run produced no exit code")
	}
	if err := mounted.drain(stop); err != nil {
		if stop.Err() != nil {
			return stopped()
		}
		return notComparable("bringing the baseline run's changes back over the mount: " + err.Error())
	}
	if detail := landingBaselineViewDrift(scratch, result.TestedSha, baseTree); detail != "" {
		return notComparable("the command changed the baseline view: " + detail)
	}
	baseline.ExitCode = run.ExitCode
	baseline.DurationMs = time.Since(started).Milliseconds()
	baseline.OutputTail = run.OutputTail
	return baseline, result, true
}

// landingStepMutatedTree is a step that left a tracked file, or HEAD, other than it found them.
func landingStepMutatedTree(cmd IntegrationJobCommand, result integrationResult, head, expected, dirty string) integrationResult {
	result.State, result.Phase, result.ErrorCode = "ERROR", "CHECK", checkMutatedTreeCode
	result.ErrorDetail = map[string]any{
		"planStepId": cmd.PlanStepID,
		"head":       head,
		"expected":   expected,
		"dirty":      clip(dirty, 2000),
	}
	return result
}

// transportStepMount is the runner's mount of a step's checkout: mountfs serving it, and the client that carries it to
// the sandbox through the apiserver's relay, with this runner's credential and no session.
type transportStepMount struct {
	s         transportLandingStepSandbox
	sandboxID string
	client    *mountClient
	server    *mountfs.Server
	cancel    context.CancelFunc
	done      chan struct{}
	err       error
	once      sync.Once
}

func (s transportLandingStepSandbox) mount(ctx context.Context, sandboxID, root string) (landingStepMount, error) {
	registration, err := readRunnerConfig()
	if err != nil {
		return nil, err
	}
	cfg := mountfs.Config{Root: root, RunnerID: registration.RunnerID, Runner: runnerMountLimits, Space: mountSpace,
		Logf: func(f string, a ...any) { logln(fmt.Sprintf(f, a...)) }}
	rand.Read(cfg.MountID[:])
	rand.Read(cfg.K[:])
	server, err := mountfs.New(cfg)
	if err != nil {
		return nil, err
	}
	runCtx, cancel := context.WithCancel(context.Background())
	m := &transportStepMount{s: s, sandboxID: sandboxID, client: newMountClient(s.client(sandboxID, io.Discard, io.Discard), server, cfg),
		server: server, cancel: cancel, done: make(chan struct{})}
	go func() {
		m.err = m.client.run(runCtx)
		server.Close()
		close(m.done)
	}()
	select {
	case <-m.client.ready:
		return m, nil
	case <-m.done:
		cancel()
		if m.err == nil {
			return nil, errors.New("the mount ended before the sandbox saw it")
		}
		return nil, m.err
	case <-ctx.Done():
		m.end()
		return nil, ctx.Err()
	}
}

func (m *transportStepMount) drain(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, landingStepMountDrainWait)
	defer cancel()
	dr := m.server.Drain(ctx, 0)
	if dr.Drained {
		return nil
	}
	dr.Refused = nil // each refusal was the command's own write failing, which its output shows
	notes := mountfs.FormatDrainNotes(dr)
	select {
	case <-m.server.Done():
		notes = append([]string{m.lost()}, notes...)
	default:
		if ctx.Err() != nil {
			why := fmt.Sprintf("the sandbox did not confirm the command's changes within %s", landingStepMountDrainWait)
			if r := m.server.LossReason(); r != "" {
				why += " while the mount was reattaching (its stream was lost: " + r + ")"
			}
			notes = append([]string{why + "."}, notes...)
		}
	}
	if len(notes) > 0 {
		return errors.New(strings.Join(notes, " "))
	}
	return errors.New("not every change the command made reached the runner")
}

// lost says that the mount was lost and why: what ended the mount client, and what took its last stream.
func (m *transportStepMount) lost() string {
	select {
	case <-m.done: // the client ends at once with the server
	case <-time.After(5 * time.Second):
	}
	why := "the mount to the sandbox was lost"
	select {
	case <-m.done:
		if m.err != nil {
			why += ": " + strings.TrimSuffix(m.err.Error(), ".")
		}
	default:
	}
	if r := m.server.LossReason(); r != "" {
		why += " (its stream was lost: " + r + ")"
	}
	return why + ", so the command's changes may not all have reached the runner."
}

func (m *transportStepMount) end() {
	m.once.Do(func() {
		m.cancel()
		<-m.done
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if _, _, err := unmountSandbox(ctx, m.s.client(m.sandboxID, io.Discard, io.Discard), m.client.id); err != nil && !mountAlreadyGone(err) {
			logln("landing step: could not unmount", m.client.id, "from sandbox", m.sandboxID, ":", err)
		}
	})
}
