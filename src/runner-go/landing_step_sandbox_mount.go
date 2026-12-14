package main

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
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
		result.State, result.Phase = "CHECK_FAILED", "CHECK"
		return result
	}
	result.State, result.Phase = "READY", "CHECK"
	return result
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
	cfg := mountfs.Config{Root: root, RunnerID: registration.RunnerID, Runner: runnerMountLimits,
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
