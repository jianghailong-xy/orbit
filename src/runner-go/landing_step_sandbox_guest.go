package main

import (
	"archive/tar"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// A sandboxed LANDING_STEP_SHELL whose plan chose `kind: "macos"` or `kind: "windows"`
// (docs/design/agent-first-landing.md §6.4.1). The tree goes in as a git bundle of one commit and is checked out by
// the sandbox's own git: a tar into Windows drops symbolic links and file modes, so its tree could not be compared.
// Every step around the command is a plain `git` argv, so nothing here depends on the sandbox's shell.

// landingStepSandboxKindsCapabilityV1 says this runner runs a sandboxed step on macOS and Windows. A runner without it
// is never handed such a step (integration-job-relay.ts claimOne): it would treat the sandbox as Linux.
const landingStepSandboxKindsCapabilityV1 = "landing-step-sandbox-kinds/v1"

const (
	landingStepKindMacos   = "macos"
	landingStepKindWindows = "windows"

	// landingStepGuestBundle and landingStepGuestBranch name the one file a bundle's directory holds and its one branch.
	landingStepGuestBundle = "tree.bundle"
	landingStepGuestBranch = "orbit-landing"
)

// landingStepGuestWorkDirs is where each kind's tree is checked out. The bundles go beside it, in <work>.seed and
// <work>.baseline, so git reaches everything by a relative path.
var landingStepGuestWorkDirs = map[string]string{
	landingStepKindMacos:   macosWorkDir,
	landingStepKindWindows: windowsWorkDir,
}

// landingStepGuestConfig keeps the checkout byte for byte the commit's, on a system whose git rewrites line ends or
// refuses long paths, and keeps git from starting a repack beside the command.
var landingStepGuestConfig = [][2]string{
	{"core.autocrlf", "false"}, {"core.longpaths", "true"}, {"gc.auto", "0"}, {"maintenance.auto", "false"},
}

// landingStepGuestGit runs git in the sandbox and answers its trimmed output, or why it failed.
func landingStepGuestGit(ctx context.Context, sb landingStepSandbox, sandboxID, dir string, args ...string) (string, error) {
	var out, errOut bytes.Buffer
	code, err := sb.run(ctx, sandboxID, append([]string{"git"}, args...), dir, &out, &errOut)
	if err != nil || code != 0 {
		return "", fmt.Errorf("git %s in the sandbox (exit %d): %s", args[0], code, clip(strings.TrimSpace(errOut.String()+"\n"+out.String()), 1000))
	}
	return strings.TrimSpace(out.String()), nil
}

// copyLandingStepBundle bundles archive's tree as one commit and copies the bundle into dir in the sandbox.
func copyLandingStepBundle(stop context.Context, sb landingStepSandbox, sandboxID, dir string, archive *landingStepArchive) (commit string, err error) {
	tmp, err := os.MkdirTemp("", "orbit-landing-bundle-*")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	repo, bundle := filepath.Join(tmp, "repo"), filepath.Join(tmp, landingStepGuestBundle)
	objects, err := gitCtx(stop, archive.repo, "rev-parse", "--path-format=absolute", "--git-path", "objects")
	if err != nil {
		return "", fmt.Errorf("locating git objects: %w", err)
	}
	if _, err := seedGit(stop, tmp, nil, "init", "-q", "--bare", repo); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(repo, "objects", "info", "alternates"), []byte(strings.TrimSpace(objects)+"\n"), 0o600); err != nil {
		return "", err
	}
	identity := []string{"GIT_AUTHOR_NAME=orbit", "GIT_AUTHOR_EMAIL=orbit@localhost", "GIT_COMMITTER_NAME=orbit", "GIT_COMMITTER_EMAIL=orbit@localhost"}
	commit, err = seedGit(stop, tmp, identity, "--git-dir="+repo, "commit-tree", archive.treeSha, "-m", "landing candidate")
	if err != nil {
		return "", err
	}
	commit = strings.TrimSpace(commit)
	ref := "refs/heads/" + landingStepGuestBranch
	if _, err := seedGit(stop, tmp, nil, "--git-dir="+repo, "update-ref", ref, commit); err != nil {
		return "", err
	}
	if _, err := seedGit(stop, tmp, nil, "--git-dir="+repo, "bundle", "create", "-q", bundle, ref); err != nil {
		return "", err
	}
	return commit, copyLandingStepTree(stop, sb, sandboxID, dir, func(w io.Writer) error {
		f, err := os.Open(bundle)
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		tw := tar.NewWriter(w)
		if err := tw.WriteHeader(&tar.Header{Name: landingStepGuestBundle, Mode: 0o600, Size: info.Size(), Typeflag: tar.TypeReg, ModTime: info.ModTime()}); err != nil {
			return err
		}
		if _, err := io.Copy(tw, f); err != nil {
			return err
		}
		return tw.Close()
	})
}

// landingStepShellInGuest runs a macOS or Windows step in its RUNNING sandbox. rel is the command's directory in the
// tree, "" for its root.
func landingStepShellInGuest(stop context.Context, cmd IntegrationJobCommand, repoRoot, sandboxID, rel string,
	result integrationResult, progress *integrationProgress, infra func(code, detail string) integrationResult) integrationResult {
	sb := cmd.stepSandbox
	root := landingStepGuestWorkDirs[cmd.ShellStep.Sandbox.Kind]
	workDir := root
	if rel != "" {
		workDir += "/" + rel
	}
	guestGit := func(args ...string) (string, error) {
		return landingStepGuestGit(stop, sb, sandboxID, root, args...)
	}

	archive, err := prepareLandingStepArchive(stop, repoRoot, result.TestedSha, landingStepCandidateChangedPaths(stop, repoRoot, cmd.BaselineSha, result.TestedSha))
	var seed string
	if err == nil {
		seed, err = copyLandingStepBundle(stop, sb, sandboxID, root+".seed", archive)
		archive.cleanup()
	}
	if err == nil {
		// init, not clone: the macOS image keeps a file of its own in the work directory, and clone wants it empty.
		_, err = landingStepGuestGit(stop, sb, sandboxID, root+".seed", "init", "-q", "../"+filepath.Base(root))
	}
	for _, kv := range landingStepGuestConfig {
		if err == nil {
			_, err = guestGit("config", kv[0], kv[1])
		}
	}
	if err == nil {
		_, err = guestGit("fetch", "-q", "../"+filepath.Base(root)+".seed/"+landingStepGuestBundle, "refs/heads/"+landingStepGuestBranch)
	}
	if err == nil {
		_, err = guestGit("checkout", "-q", "-f", "-B", landingStepGuestBranch, "FETCH_HEAD")
	}
	state := func() (head, dirty string, err error) {
		if head, err = guestGit("rev-parse", "HEAD"); err == nil {
			dirty, err = guestGit("status", "--porcelain", "--untracked-files=no")
		}
		return head, dirty, err
	}
	if err == nil {
		// Names that differ only in case share one file on these systems, so such a tree is dirty before the command runs.
		var head, dirty string
		if head, dirty, err = state(); err == nil && (head != seed || dirty != "") {
			err = fmt.Errorf("the checkout does not match the candidate's tree: %s", clip(dirty, 500))
		}
	}
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	if err != nil {
		return infra(sandboxSeedFailedCode, "placing the candidate tree in the sandbox: "+err.Error())
	}

	outcome, ended, ok := runLandingStepCommand(stop, cmd, sb, sandboxID, workDir, result, progress)
	if !ok {
		return ended
	}
	result.Checks = []IntegrationCheckResult{outcome}

	head, dirty, err := state()
	if stop.Err() != nil {
		return integrationStoppedResult(stop, "CHECK")
	}
	if err != nil {
		return infra(sandboxSeedFailedCode, "reading the tree's state after the step: "+err.Error())
	}
	if head != seed || dirty != "" {
		return landingStepMutatedTree(cmd, result, head, seed, dirty)
	}
	if outcome.ExitCode == nil || *outcome.ExitCode != outcome.ExpectedExitCode {
		if outcome.ExitCode != nil && strings.TrimSpace(cmd.BaselineSha) != "" {
			baseline, ended, ok := landingStepGuestBaselineRun(stop, cmd, repoRoot, sandboxID, root, rel, result, progress)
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

// landingStepGuestBaselineRun is landingStepSandboxBaselineRun for a macOS or Windows sandbox: the base's tree replaces
// the candidate's in the index and on disk, HEAD stays, and untracked output the command left stays.
func landingStepGuestBaselineRun(stop context.Context, cmd IntegrationJobCommand, repoRoot, sandboxID, root, rel string,
	result integrationResult, progress *integrationProgress) (baseline *IntegrationCheckBaseline, ended integrationResult, ok bool) {
	sb := cmd.stepSandbox
	baseSha := strings.ToLower(strings.TrimSpace(cmd.BaselineSha))
	baseline = &IntegrationCheckBaseline{BaseSha: baseSha}
	notComparable := func(detail string) (*IntegrationCheckBaseline, integrationResult, bool) {
		if stop.Err() != nil {
			return nil, integrationStoppedResult(stop, "CHECK"), false
		}
		baseline.Error = clip(detail, 1000)
		return baseline, result, true
	}
	if !fullSha.MatchString(baseSha) {
		return notComparable("baselineSha is not an exact 40-hex commit")
	}
	if rel != "" {
		if kind, err := git(repoRoot, "cat-file", "-t", baseSha+":"+rel); err != nil || strings.TrimSpace(kind) != "tree" {
			return notComparable("in the base tree, shellStep.cwd " + cmd.ShellStep.Cwd + " is not a directory")
		}
	}
	archive, err := prepareLandingStepArchive(stop, repoRoot, baseSha, landingStepCandidateChangedPaths(stop, repoRoot, baseSha, result.TestedSha))
	if err != nil {
		return notComparable("preparing the base tree for the sandbox: " + err.Error())
	}
	_, err = copyLandingStepBundle(stop, sb, sandboxID, root+".baseline", archive)
	archive.cleanup()
	guestGit := func(args ...string) {
		if err == nil {
			_, err = landingStepGuestGit(stop, sb, sandboxID, root, args...)
		}
	}
	// viewDrift is why the tree is not the base's, or nil.
	viewDrift := func() error {
		if _, err := landingStepGuestGit(stop, sb, sandboxID, root, "diff", "--quiet"); err != nil {
			return err
		}
		tree, err := landingStepGuestGit(stop, sb, sandboxID, root, "write-tree")
		if err == nil && tree != archive.treeSha {
			err = fmt.Errorf("staged tree %q, want the base tree %s", clip(tree, 100), archive.treeSha)
		}
		return err
	}
	guestGit("fetch", "-q", "../"+filepath.Base(root)+".baseline/"+landingStepGuestBundle, "refs/heads/"+landingStepGuestBranch)
	guestGit("read-tree", "-u", "--reset", "FETCH_HEAD")
	if err == nil {
		err = viewDrift()
	}
	if err != nil {
		return notComparable("placing the base tree in the sandbox: " + err.Error())
	}

	started := time.Now()
	uploadBaselineHeading(progress, baseSha)
	workDir := root
	if rel != "" {
		workDir += "/" + rel
	}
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
	if err := viewDrift(); err != nil {
		return notComparable("the command changed the baseline view: " + err.Error())
	}
	baseline.ExitCode = run.ExitCode
	baseline.DurationMs = time.Since(started).Milliseconds()
	baseline.OutputTail = run.OutputTail
	return baseline, result, true
}
