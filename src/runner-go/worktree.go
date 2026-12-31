package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"orbit/mountfs"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const workspaceFreshBaseCapabilityV1 = "workspace-fresh-base/v1"
const workspaceFreshBaseTimeout = 30 * time.Second

// Isolation outcomes reported back on /complete (Session.isolationStatus): the session
// ran in its own git worktree, or fell back to the shared workDir because it wasn't a
// git repo (the case the UI nudges the user to fix with `git init`). isoShared (no branch
// at all) is internal and not reported.
const (
	isoWorktree    = "worktree"
	isoSharedNoGit = "shared-nogit"
	isoShared      = "shared"
)

// Worktree is a per-session git worktree the runner created for isolation. It lets
// concurrent sessions on the same agent edit files without clobbering each other: each
// runs claude in its own checkout on its own branch, forked from the workDir HEAD at
// claim, or from the pinned commit when its SOURCE is pinned. On terminal completion the
// runner commits the work to Branch — after which the branch stays behind for a manual
// merge in the UI, and the checkout outlives the session until gcWorktrees reclaims it.
type Worktree struct {
	Path    string // the worktree checkout dir
	Branch  string // orbit/<slug>-<hash>
	BaseSha string // commit Branch forked from (workDir HEAD at claim, or the pinned SOURCE commit)
	RepoDir string // the git repo root, for `git -C RepoDir worktree ...`
	Session string // session id (names the checkout dir + base ref)

	// BaseSha can be healed while a turn is being finalized. Heartbeat telemetry
	// snapshots it concurrently, so keep that one mutable field synchronized.
	baseMu sync.RWMutex
}

func (wt *Worktree) baseSha() string {
	if wt == nil {
		return ""
	}
	wt.baseMu.RLock()
	defer wt.baseMu.RUnlock()
	return wt.BaseSha
}

func (wt *Worktree) setBaseSha(baseSha string) {
	if wt == nil {
		return
	}
	wt.baseMu.Lock()
	wt.BaseSha = baseSha
	wt.baseMu.Unlock()
}

// heartbeatCopy returns an immutable worktree DTO for one best-effort telemetry
// scan. Copy fields explicitly: copying a Worktree after its mutex has been used
// would copy lock state, and reading BaseSha without the lock would race finalization.
func (wt *Worktree) heartbeatCopy() *Worktree {
	if wt == nil {
		return nil
	}
	return &Worktree{
		Path:    wt.Path,
		Branch:  wt.Branch,
		BaseSha: wt.baseSha(),
		RepoDir: wt.RepoDir,
		Session: wt.Session,
	}
}

// git runs `git -C dir <args...>` and returns trimmed stdout. On a non-zero exit the returned
// error carries git's message in its text (see gitError) and still unwraps to the *exec.ExitError
// whose .Stderr holds it verbatim.
func git(dir string, args ...string) (string, error) {
	out, err := exec.Command("git", append([]string{"-C", dir}, args...)...).Output()
	return strings.TrimSpace(string(out)), gitFailure(err)
}

// gitError makes git's stderr part of what a failed git call *says*. Output() parks it on
// exec.ExitError.Stderr, which nothing that merely logs the error ever reads, so a failure is
// reported as a bare "exit status 128" — a code that cannot distinguish an index.lock from a
// pruned admin dir from a full disk, and leaves the next occurrence just as untraceable as the
// last one. The ExitError stays reachable through Unwrap, so gitStderr and any exit-code
// inspection keep seeing exactly what they saw before.
type gitError struct{ err error }

func (e *gitError) Error() string {
	if detail := gitStderr(e.err); detail != "" && detail != e.err.Error() {
		return e.err.Error() + ": " + clip(detail, 1000)
	}
	return e.err.Error()
}

func (e *gitError) Unwrap() error { return e.err }

func gitFailure(err error) error {
	if err == nil {
		return nil
	}
	return &gitError{err: err}
}

// gitCtx is reserved for bounded, best-effort probes such as heartbeat telemetry.
// Mutating worktree operations deliberately keep using git(): a repository commit,
// rebase, or push may legitimately take longer than a telemetry budget.
func gitCtx(ctx context.Context, dir string, args ...string) (string, error) {
	return gitEnvCtx(ctx, dir, os.Environ(), args...)
}

type worktreeGitOps struct {
	run            func(string, ...string) (string, error)
	runEnv         func(string, []string, ...string) (string, error)
	ctx            context.Context
	persistBaseRef bool
}

var unboundedWorktreeGitOps = worktreeGitOps{run: git, runEnv: gitEnv, persistBaseRef: true}

func contextWorktreeGitOps(ctx context.Context) worktreeGitOps {
	return worktreeGitOps{
		ctx: ctx,
		run: func(dir string, args ...string) (string, error) {
			return gitCtx(ctx, dir, args...)
		},
		runEnv: func(dir string, env []string, args ...string) (string, error) {
			return gitEnvCtx(ctx, dir, env, args...)
		},
	}
}

func (ops worktreeGitOps) cancelled() bool { return ops.ctx != nil && ops.ctx.Err() != nil }

// isGitRepo reports whether dir is inside a git work tree.
func isGitRepo(dir string) bool {
	out, err := git(dir, "rev-parse", "--is-inside-work-tree")
	return err == nil && out == "true"
}

// worktreePresence classifies what stands at a session checkout root path.
type worktreePresence int

const (
	Absent worktreePresence = iota
	NonGitResidue
	ValidWorktree
)

func (s worktreePresence) String() string {
	switch s {
	case Absent:
		return "absent"
	case NonGitResidue:
		return "non-git-residue"
	case ValidWorktree:
		return "valid-worktree"
	default:
		return fmt.Sprintf("worktreePresence(%d)", int(s))
	}
}

func sameRealPath(a, b string) bool {
	ca, cb := filepath.Clean(a), filepath.Clean(b)
	if ca == cb {
		return true
	}
	ra, errA := filepath.EvalSymlinks(ca)
	rb, errB := filepath.EvalSymlinks(cb)
	if errA == nil && errB == nil {
		return filepath.Clean(ra) == filepath.Clean(rb)
	}
	return false
}

// worktreeState classifies a session checkout root path as ValidWorktree, NonGitResidue,
// or Absent. It inspects os.Lstat(wtPath) and os.Lstat(filepath.Join(wtPath, ".git"))
// directly and caps git discovery with GIT_CEILING_DIRECTORIES plus a --show-toplevel
// root comparison so an enclosing parent repository's .git can never make a plain
// directory look like a valid checkout.
func worktreeState(wtPath string) worktreePresence {
	if wtPath == "" {
		return Absent
	}
	clean := filepath.Clean(wtPath)
	info, err := os.Lstat(clean)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return Absent
		}
		return NonGitResidue
	}
	if !info.IsDir() {
		return NonGitResidue
	}
	if _, err := os.Lstat(filepath.Join(clean, ".git")); err != nil {
		return NonGitResidue
	}
	parent := filepath.Dir(clean)
	ceiling := parent
	if resolved, err := filepath.EvalSymlinks(parent); err == nil && resolved != parent {
		ceiling = parent + string(os.PathListSeparator) + resolved
	}
	env := append(os.Environ(), "GIT_CEILING_DIRECTORIES="+ceiling)
	out, err := gitEnv(clean, env, "rev-parse", "--is-inside-work-tree", "--show-toplevel")
	if err != nil {
		return NonGitResidue
	}
	lines := strings.Split(out, "\n")
	if len(lines) < 2 || strings.TrimSpace(lines[0]) != "true" {
		return NonGitResidue
	}
	top, err := gitPathOut(strings.TrimSpace(lines[1]), nil)
	if err != nil || top == "" || !sameRealPath(top, clean) {
		return NonGitResidue
	}
	return ValidWorktree
}

// isDisposableResidue reports whether non-git residue at wtPath contains only empty
// directories and/or entries matching checkoutDependencyDirs or checkoutBuildOutput,
// without ever following symlinks. Any unknown file, symlink, malformed .git entry, or
// walk error returns false so the caller quarantines the directory instead of deleting it.
func isDisposableResidue(wtPath string) bool {
	clean := filepath.Clean(wtPath)
	info, err := os.Lstat(clean)
	if err != nil || !info.IsDir() {
		return false
	}
	errUnknown := errors.New("non-disposable residue")
	err = filepath.WalkDir(clean, func(entry string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry == clean {
			return nil
		}
		mode := d.Type()
		if mode&os.ModeSymlink != 0 {
			return errUnknown
		}
		name := d.Name()
		if name == ".git" {
			return errUnknown
		}
		rel, relErr := filepath.Rel(clean, entry)
		if relErr != nil {
			return relErr
		}
		if mode.IsDir() {
			if checkoutDependencyDirs[name] || checkoutIgnoredEntryIsDisposable(rel) {
				return fs.SkipDir
			}
			return nil
		}
		if mode.IsRegular() && checkoutIgnoredEntryIsDisposable(rel) {
			return nil
		}
		return errUnknown
	})
	return err == nil
}

func retiredAsidePath(wtPath string) (string, error) {
	clean := filepath.Clean(wtPath)
	parent := filepath.Dir(clean)
	if clean == "" || clean == "." || clean == parent {
		return "", fmt.Errorf("invalid worktree path %q", wtPath)
	}
	aside := filepath.Join(parent, retiredCheckoutPrefix+filepath.Base(clean)+"-"+time.Now().UTC().Format("20060102-150405.000000000"))
	if _, err := os.Lstat(aside); err == nil {
		aside += "-" + nextReclaimNonce()
	}
	return aside, nil
}

// moveAsideNonGitResidue atomically vacates NonGitResidue at wtPath before checkout creation:
//   - Tier 1 (disposable): empty directories and dependency/build outputs are renamed to
//     _reclaiming-<id>-<nonce> and enqueued on the async worktree deleter.
//   - Tier 2 (unknown): anything else is quarantined to _retired-<id>-<timestamp> and logged.
func moveAsideNonGitResidue(sessionID, wtPath, repoRoot string) error {
	clean := filepath.Clean(wtPath)
	if _, err := os.Lstat(clean); errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if isDisposableResidue(clean) {
		aside, err := vacateWorktreeForDeletion(clean, worktreeDeleteOptions{
			repoDir: repoRoot,
		})
		if err != nil {
			return err
		}
		if aside != "" {
			logln(fmt.Sprintf("session %s — non-git disposable residue at %s moved aside to %s for async removal", sessionID, clean, aside))
		}
		return nil
	}
	aside, err := retiredAsidePath(clean)
	if err != nil {
		return err
	}
	if err := moveCheckoutAsideFn(clean, aside); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	if repoRoot != "" {
		_, _ = git(repoRoot, "worktree", "prune")
	}
	logln(fmt.Sprintf("session %s — non-git residue at %s contains unknown files; quarantined to %s", sessionID, clean, aside))
	return nil
}

func branchExists(repoRoot, branch string) bool {
	return unboundedWorktreeGitOps.branchExists(repoRoot, branch)
}

func (ops worktreeGitOps) branchExists(repoRoot, branch string) bool {
	_, err := ops.run(repoRoot, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch)
	return err == nil
}

// listMergeTargets returns the repo's local branches that make sense as merge targets for the
// status bar's "Merge to…" dropdown: every refs/heads/* except Orbit's own per-session branches
// (orbit/*), which you merge FROM, never INTO. Best-effort — nil on any git error / empty repo.
func listMergeTargets(repoRoot string) []string {
	return unboundedWorktreeGitOps.listMergeTargets(repoRoot)
}

func (ops worktreeGitOps) listMergeTargets(repoRoot string) []string {
	out, err := ops.run(repoRoot, "for-each-ref", "--format=%(refname:short)", "refs/heads/")
	if err != nil || out == "" {
		return nil
	}
	var targets []string
	for _, b := range strings.Split(out, "\n") {
		b = strings.TrimSpace(b)
		if b == "" || strings.HasPrefix(b, "orbit/") {
			continue
		}
		targets = append(targets, b)
	}
	return targets
}

// defaultMergeTarget is the branch a merge that names no target goes into: main, else master, else "" when the
// repository has neither. mergeToMain and recoverMerge resolve it here, and the worktree reports name it, so the
// control plane knows which branch such a merge would move before it hands one out.
func defaultMergeTarget(repoRoot string) string {
	return unboundedWorktreeGitOps.defaultMergeTarget(repoRoot)
}

func (ops worktreeGitOps) defaultMergeTarget(repoRoot string) string {
	for _, b := range []string{"main", "master"} {
		if ops.branchExists(repoRoot, b) {
			return b
		}
	}
	return ""
}

// defaultMergeTargetForWT is defaultMergeTarget for a worktree's repository; "" for a nil worktree.
func defaultMergeTargetForWT(wt *Worktree) string {
	return unboundedWorktreeGitOps.defaultMergeTargetForWT(wt)
}

func (ops worktreeGitOps) defaultMergeTargetForWT(wt *Worktree) string {
	if wt == nil {
		return ""
	}
	return ops.defaultMergeTarget(wt.RepoDir)
}

// mergeTargetsForWT lists a worktree's repo branches usable as merge targets; nil for a nil
// worktree (a shared-dir session — nothing to merge into).
func mergeTargetsForWT(wt *Worktree) []string {
	return unboundedWorktreeGitOps.mergeTargetsForWT(wt)
}

func (ops worktreeGitOps) mergeTargetsForWT(wt *Worktree) []string {
	if wt == nil {
		return nil
	}
	return ops.listMergeTargets(wt.RepoDir)
}

// mergeTargetBySession records the branch each session's work is merged INTO, so
// branchMergedInto judges the same branch the UI's Merge button names: an agent whose default
// target is `develop` merges there, and checking main would report "not merged" for work that
// did land. Seeded from the claim/reclaim payload (the session's recorded merge target, so a
// runner restart doesn't forget) and refreshed by every merge this runner runs.
var (
	mergeTargetMu        sync.Mutex
	mergeTargetBySession = map[string]string{}
)

// rememberMergeTarget records the branch a session merges into. An empty target means the
// auto-detected default (main/master), so any stale entry is dropped rather than kept.
func rememberMergeTarget(sessionID, target string) {
	mergeTargetMu.Lock()
	defer mergeTargetMu.Unlock()
	if target == "" {
		delete(mergeTargetBySession, sessionID)
		return
	}
	mergeTargetBySession[sessionID] = target
}

// forgetMergeTarget drops a finished session's remembered target (called as it leaves `active`).
func forgetMergeTarget(sessionID string) {
	mergeTargetMu.Lock()
	defer mergeTargetMu.Unlock()
	delete(mergeTargetBySession, sessionID)
}

func mergeTargetFor(sessionID string) string {
	mergeTargetMu.Lock()
	defer mergeTargetMu.Unlock()
	return mergeTargetBySession[sessionID]
}

// currentBranch returns the worktree's actual checked-out branch (git symbolic-ref --short HEAD),
// or "" when HEAD is detached or git errors. This is the branch the agent is really on right now —
// it diverges from wt.Branch (the branch Orbit forked at claim) when the agent runs `git checkout
// -b` inside the worktree, moving the work onto a branch Orbit isn't tracking. Reported each
// heartbeat as WorktreeBranch so the server can flag the divergence and offer "Adopt".
func currentBranch(wt *Worktree) string {
	return unboundedWorktreeGitOps.currentBranch(wt)
}

func (ops worktreeGitOps) currentBranch(wt *Worktree) string {
	b, err := ops.checkedOutBranch(wt)
	if err != nil {
		return ""
	}
	return b
}

// checkedOutBranch distinguishes a detached HEAD (empty branch) from an unreadable checkout.
func (ops worktreeGitOps) checkedOutBranch(wt *Worktree) (string, error) {
	if wt == nil || wt.Path == "" {
		return "", errors.New("worktree path is missing")
	}
	b, err := ops.run(wt.Path, "symbolic-ref", "--quiet", "--short", "HEAD")
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return "", nil
	}
	return strings.TrimSpace(b), err
}

// effectiveBranch is the branch every live worktree computation (diff base, "already merged")
// judges: the worktree's real HEAD if it's on a branch, else the recorded fork branch. Following
// the real HEAD keeps the status bar honest after an in-worktree `git checkout -b` — the bar then
// reports the NEW branch's merge state, not the stale (often already-merged) branch Orbit forked at
// claim, which is exactly the "still shows ✓ In main / unmergeable" bug. Equal to wt.Branch in the
// common case (no checkout), so it's a no-op there.
func effectiveBranch(wt *Worktree) string {
	return unboundedWorktreeGitOps.effectiveBranch(wt)
}

func (ops worktreeGitOps) effectiveBranch(wt *Worktree) string {
	if cur := ops.currentBranch(wt); cur != "" {
		return cur
	}
	if wt != nil {
		return wt.Branch
	}
	return ""
}

// effectiveBranchSha returns the current tip of effectiveBranch. Resolving the ref instead of
// the worktree's HEAD preserves effectiveBranch's detached-HEAD fallback while still following
// an in-worktree checkout to a different branch. Empty means there is no isolated branch or git
// could not resolve its tip; callers omit the optional wire field in that case.
func effectiveBranchSha(wt *Worktree) string {
	return unboundedWorktreeGitOps.effectiveBranchSha(wt)
}

func (ops worktreeGitOps) effectiveBranchSha(wt *Worktree) string {
	if wt == nil || wt.RepoDir == "" {
		return ""
	}
	return ops.localBranchSha(wt.RepoDir, ops.effectiveBranch(wt))
}

func (ops worktreeGitOps) localBranchSha(repoDir, branch string) string {
	if repoDir == "" || branch == "" {
		return ""
	}
	sha, err := ops.run(repoDir, "rev-parse", "--verify", "refs/heads/"+branch)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(sha)
}

// branchMergedInto reports whether the worktree's branch has already landed in its merge target
// (the session's remembered target, else main, else master), so the status bar shows a "✓ In
// main" chip instead of a redundant Merge button. Two ways it can already be there: the branch
// tip is an ancestor of the
// target (a fast-forward or a command-line push), OR every commit since the fork has an equivalent
// patch in the target (a squash/rebase merge — including Orbit's own "Merge to main", which rebases
// the branch onto the target and so replays its commits under fresh SHAs that is-ancestor can't
// match). Judges the same target the Merge button names (see mergeTargetBySession), falling back
// to mergeToMain's auto-detected default. False when nothing's isolated, no target exists, the
// branch is the target, or git can't decide — a conservative default that keeps the actionable
// Merge button.
func branchMergedInto(wt *Worktree) bool {
	return unboundedWorktreeGitOps.branchMergedInto(wt)
}

func (ops worktreeGitOps) branchMergedInto(wt *Worktree) bool {
	if wt == nil {
		return false
	}
	// Judge the branch the worktree is ACTUALLY on (effectiveBranch), not the frozen fork branch —
	// so after an in-worktree `git checkout -b` the verdict tracks the new branch's work instead of
	// the (often already-merged) branch Orbit forked at claim.
	branch := ops.effectiveBranch(wt)
	if branch == "" {
		return false
	}
	var target string
	for _, b := range []string{mergeTargetFor(wt.Session), "main", "master"} {
		if b != "" && ops.branchExists(wt.RepoDir, b) {
			target = b
			break
		}
	}
	if target == "" || target == branch {
		return false
	}
	// A branch that never committed past its fork point still has its tip sitting at BaseSha,
	// which is by construction already in main's history — so is-ancestor would trivially say
	// "merged" for a session that did no work. Require ≥1 commit past the fork before claiming
	// the work landed; otherwise there was nothing to merge. (Genuinely merged branches keep
	// their commits ahead of the old fork point, so they still count as ahead here.)
	if baseSha := wt.baseSha(); baseSha != "" {
		ahead, err := ops.run(wt.RepoDir, "rev-list", "--count", baseSha+".."+branch)
		if err == nil && strings.TrimSpace(ahead) == "0" {
			return false
		}
	}
	// Fast path — the branch tip is literally contained in the target (a fast-forward, or a
	// command-line `push origin HEAD:main`). `merge-base --is-ancestor A B` exits 0 when A is an
	// ancestor of B, non-zero otherwise; git() returns a non-nil error for any non-zero exit, so
	// err == nil ⇔ already merged.
	if _, err := ops.run(wt.RepoDir, "merge-base", "--is-ancestor", branch, target); err == nil {
		return true
	}
	// Slow path — the branch's work landed in the target under NEW commit hashes, so is-ancestor
	// can't see it: a squash-merge, a rebase, or Orbit's own "Merge to main" (which rebases the
	// branch onto the target, replaying its commits with fresh SHAs). Fall back to patch-id
	// equivalence: `git cherry <target> <branch>` lists each of the branch's post-fork commits,
	// prefixed '-' when an equivalent patch already exists in the target, '+' when it doesn't. Every
	// commit accounted for ('-', none '+') ⇒ the work is in the target under a different identity —
	// still merged. Any '+' (or a git error / empty output) stays conservatively false, keeping the
	// actionable Merge button.
	//
	// The fork point goes in as `cherry`'s third argument (the limit) so the question asked is
	// "did THIS SESSION's commits land", over the same range the merge itself replays (see
	// replayAnchor). Without it the range is `<target>..<branch>`, which for a branch forked
	// outside the target also contains the fork branch's own commits — commits this session never
	// wrote and the merge deliberately leaves behind, each of them a '+' that reads as unmerged
	// work forever. A base that isn't on the branch's history only widens the range, so the
	// verdict stays conservative.
	cherry := []string{"cherry", target, branch}
	if baseSha := wt.baseSha(); baseSha != "" {
		cherry = append(cherry, baseSha)
	}
	out, err := ops.run(wt.RepoDir, cherry...)
	if err != nil {
		return false
	}
	merged := false
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "+") {
			return false // a post-fork commit has no equivalent in the target yet
		}
		merged = true // a '-' line: this commit's patch already exists in the target
	}
	return merged
}

// defaultGitignore is written into a non-git workDir before its baseline commit (only when
// the dir has no .gitignore of its own), so auto-init doesn't sweep dependencies, build
// output, or secrets into version control.
const defaultGitignore = `# Auto-generated by Orbit when enabling worktree isolation.
node_modules/
dist/
build/
out/
.next/
.turbo/
target/
__pycache__/
*.pyc
.venv/
venv/
.env
.env.*
*.log
.DS_Store
.idea/
.vscode/
`

// initGitRepo turns a non-git workDir into a git repo so its sessions can be isolated:
// writes a conservative .gitignore (only if absent), `git init`, stages everything, and
// makes a baseline commit. Triggered only when the agent opted in (autoInitGit). Returns an
// error if the repo isn't usable afterward — no baseline commit means no HEAD to fork from.
func initGitRepo(dir string) error {
	// No baseline under an identity git does not have, and nothing written before that is known.
	if err := requireGitIdentity(dir); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(dir, ".gitignore")); os.IsNotExist(err) {
		_ = os.WriteFile(filepath.Join(dir, ".gitignore"), []byte(defaultGitignore), 0o644)
	}
	if _, err := git(dir, "init"); err != nil {
		return err
	}
	if _, err := git(dir, "add", "-A"); err != nil {
		return err
	}
	// A file holding an owner-request secret stays out of the baseline (secret_git.go).
	unstageHeldSecrets(dir, nil, "")
	// Use the user's git identity; --no-verify keeps hooks from blocking the baseline,
	// and --allow-empty gives even an empty dir a HEAD to fork.
	_, err := git(dir, "commit", "--no-verify", "--allow-empty", "-m", "orbit: baseline")
	return classifyGitIdentity(dir, err)
}

// worktreesDir holds per-session checkouts, outside any repo so they're easy to GC and
// never nest inside an agent's tree. Sibling of the runner's scratch `runs` dir.
func worktreesDir() string {
	d := filepath.Join(machineHome(), "worktrees")
	_ = os.MkdirAll(d, 0o755)
	return d
}

// uploadsRootDir holds per-session attachment scratch (writeUpload), a sibling of worktreesDir
// kept outside any repo so uploads are never swept into a session's git history. Reaped by
// gcUploads when the session is no longer live.
func uploadsRootDir() string { return filepath.Join(machineHome(), "uploads") }

// uploadsDir is one session's attachment scratch dir.
//
// Normalized, like every on-disk key here: the server is moving to base62 public ids on the wire
// (docs/public-id-migration-design.md), so the id in a claim payload is a moving target. Keying
// the filesystem by whatever spelling happened to arrive would strand a live session's uploads
// the moment the server switched — the dir would still be on disk under the other name, which is
// the kind of bug that looks like data loss and reads like nothing at all in the logs.
func uploadsDir(sessionID string) string {
	return filepath.Join(uploadsRootDir(), decodeSessionID(sessionID))
}

// baseRefName is the git ref a session's diff is computed against. Same normalization, and it
// matters more here than for a scratch dir: an orphaned base ref does not fail, it silently
// re-bases every diff on the wrong commit.
func baseRefName(sessionID string) string {
	return "refs/orbit-base/" + decodeSessionID(sessionID)
}

// resolveBaseSha returns the base commit every session diff is computed against, healing a
// recorded base that has gone wrong two ways:
//
//   - DRIFT (not an ancestor of the branch any more): a checkout re-created after GC stamped the
//     repo's CURRENT HEAD, which had moved past the branch's fork — every diff then counts other
//     people's commits as this session's deletions.
//   - SLACK (a real ancestor, but looser than the true fork): the branch was rebased forward
//     mid-session, so the old fork is still in its history yet the diff now counts the target's
//     replayed commits as this session's additions.
//
// The candidate fork is merge-base(target, branch), where target is the branch this session merges
// INTO (mergeTargetFor — a project task's integration line, project/<id>) when that branch exists
// here, else the shared checkout's HEAD. Against HEAD alone, a branch forked off a project line and
// rebased onto newer tips of it never tightened: the project line carries commits main lacks, so
// the recorded fork was never an ancestor of merge-base(main, branch), and every main merge the
// project line took in since the fork counted as this session's change. A valid recorded base is only tightened TOWARD
// it (persisted must be an ancestor of the candidate), never loosened — a branch forked off a
// non-HEAD branch (e.g. develop while the root sits on main) keeps its tighter recorded fork.
// And it is never tightened all the way TO the branch tip: a fully-merged branch keeps its old
// fork (or, when it was rebased before landing, that rebase's onto point), so the bar still shows the session's cumulative work and branchMergedInto's ≥1-commit
// guard keeps reading "✓ In main" (tip==base would read as a session that never worked). The
// moment new work lands past the merge, the candidate falls behind the tip again and the base
// snaps to it — diffs then show only the new work. Healed values are re-persisted to the base
// ref. Best-effort: on any git failure the persisted value is returned unchanged.
func resolveBaseSha(repoRoot, sessionID, branch, persisted string) string {
	return unboundedWorktreeGitOps.resolveBaseSha(repoRoot, sessionID, branch, persisted)
}

func (ops worktreeGitOps) resolveBaseSha(repoRoot, sessionID, branch, persisted string) string {
	return ops.resolveBaseShaAgainst(repoRoot, sessionID, branch, persisted, ops.baseRefAgainst(repoRoot, sessionID, branch))
}

// baseRefAgainst is the ref resolveBaseSha compares a session's branch with.
func (ops worktreeGitOps) baseRefAgainst(repoRoot, sessionID, branch string) string {
	if target := mergeTargetFor(sessionID); target != "" && target != branch && ops.branchExists(repoRoot, target) {
		return "refs/heads/" + target
	}
	return "HEAD"
}

func (ops worktreeGitOps) resolveBaseShaAgainst(repoRoot, sessionID, branch, persisted, against string) string {
	tip, err := ops.run(repoRoot, "rev-parse", "refs/heads/"+branch)
	if ops.cancelled() {
		return persisted
	}
	if err != nil || tip == "" {
		return persisted
	}
	mb, err := ops.run(repoRoot, "merge-base", against, branch)
	if ops.cancelled() {
		return persisted
	}
	if err != nil || mb == "" {
		return persisted
	}
	valid := false
	if persisted != "" {
		if _, err := ops.run(repoRoot, "merge-base", "--is-ancestor", persisted, branch); err == nil {
			valid = true
		}
		if ops.cancelled() {
			return persisted
		}
	}
	if valid {
		if mb == tip {
			// Fully landed. Keep the old fork — unless the branch was rebased before it landed: then
			// the old fork also spans the target commits that rebase brought in, and the bar counts
			// them as this session's work. The last rebase's onto point is the tighter fork, as long
			// as it still sits strictly between the old fork and the tip (≥1 commit stays ahead).
			if onto := ops.lastRebaseOnto(repoRoot, branch); onto != "" && onto != persisted && onto != tip &&
				ops.isAncestor(repoRoot, persisted, onto) && ops.isAncestor(repoRoot, onto, tip) {
				if ops.persistBaseRef {
					_, _ = ops.run(repoRoot, "update-ref", baseRefName(sessionID), onto)
				}
				return onto
			}
			return persisted
		}
		if persisted == mb {
			return persisted
		}
		// Tighten a slack fork (rebase moved it forward); keep a fork the candidate can't see
		// (forked off a non-HEAD branch — persisted is NOT an ancestor of the candidate).
		_, err := ops.run(repoRoot, "merge-base", "--is-ancestor", persisted, mb)
		if ops.cancelled() {
			return persisted
		}
		if err != nil {
			return persisted
		}
	}
	if ops.persistBaseRef {
		_, _ = ops.run(repoRoot, "update-ref", baseRefName(sessionID), mb)
	}
	return mb
}

// lastRebaseOnto is the commit the branch's newest rebase put it onto, from the branch's reflog
// ("rebase (finish): refs/heads/<branch> onto <sha>"), or "" when its newest rebase can't be read.
func (ops worktreeGitOps) lastRebaseOnto(repoRoot, branch string) string {
	out, err := ops.run(repoRoot, "reflog", "show", "--format=%gs", "-n", "50", "refs/heads/"+branch, "--")
	if err != nil || ops.cancelled() {
		return ""
	}
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(line, "rebase (finish): ") {
			continue
		}
		if i := strings.LastIndex(line, " onto "); i >= 0 {
			return strings.TrimSpace(line[i+len(" onto "):])
		}
		return ""
	}
	return ""
}

// isAncestor reports whether a is an ancestor of (or equal to) b.
func (ops worktreeGitOps) isAncestor(repoRoot, a, b string) bool {
	_, err := ops.run(repoRoot, "merge-base", "--is-ancestor", a, b)
	return err == nil && !ops.cancelled()
}

// freshenBaseSha re-validates wt.BaseSha before a diff is computed: a branch rebased mid-session
// leaves the recorded fork outside its history, mis-basing every diff until the next re-attach.
// One is-ancestor check when healthy; self-healing (and ref-re-persisting) when not.
func freshenBaseSha(wt *Worktree) {
	_ = unboundedWorktreeGitOps.freshenBaseSha(wt)
}

func (ops worktreeGitOps) freshenBaseSha(wt *Worktree) string {
	if wt == nil {
		return ""
	}
	persisted := wt.baseSha()
	if persisted == "" || wt.Branch == "" {
		return persisted
	}
	// Resolve against the worktree's real HEAD (effectiveBranch): after an in-worktree checkout -b
	// the diff should be based on the new branch's fork point, so it shows the new branch's delta
	// rather than mis-basing on the branch Orbit forked at claim.
	baseSha := ops.resolveBaseSha(wt.RepoDir, wt.Session, ops.effectiveBranch(wt), persisted)
	if ops.cancelled() {
		return persisted
	}
	// Bounded telemetry passes a private worktree copy: update it even though
	// persistBaseRef is false so every later calculation in this scan uses the
	// healed fork. Unbounded callers update the live Worktree as before.
	wt.setBaseSha(baseSha)

	// A fully-landed branch deliberately keeps its old fork while it is clean: that preserves the
	// session's cumulative diff and lets branchMergedInto continue to report “✓ In <target>”. There
	// is one importantly different state, though. A shell `git rebase <target>` can drop every
	// already-landed commit and leave the branch tip exactly on the target, with the session's new
	// work present only as uncommitted files. In that state merge-base == tip, so resolveBaseSha's
	// clean-merged guard retains the old fork and the live diff counts every upstream commit since
	// it (the “309 files changed” phantom diff).
	//
	// Tightening to the current tip is safe only after proving, against this session's REMEMBERED
	// merge target, that all committed work since the old base has already landed. Looking only at
	// repoRoot HEAD is insufficient: the root may be on main while this session merges to develop,
	// and advancing the replay anchor then would silently omit work develop still needs. Dirty is
	// the boundary between the two meanings: a clean merged branch keeps its cumulative history;
	// a dirty merged branch shows and later replays only the new working-tree delta.
	if baseSha == "" || !ops.worktreeIsDirty(wt) || ops.cancelled() {
		return baseSha
	}
	// A normal checkout has a symbolic branch. During a rebase HEAD is detached (and during a
	// conflicted rebase it is both detached and dirty); effectiveBranch deliberately falls back to
	// wt.Branch for read-only status, but that fallback is not enough authority to advance a durable
	// replay boundary.
	branchBefore := ops.currentBranch(wt)
	if branchBefore == "" || ops.cancelled() {
		return baseSha
	}
	tipBefore, err := ops.run(wt.RepoDir, "rev-parse", "--verify", "refs/heads/"+branchBefore)
	if err != nil || tipBefore == "" || tipBefore == baseSha || ops.cancelled() || !ops.branchMergedInto(wt) {
		return baseSha
	}
	// The live runtime may still be running git while bounded heartbeat/on-demand telemetry probes
	// it. Freeze both branch and tip around the landed-work proof: if either changed meanwhile,
	// retaining the older base is conservative; adopting the newer, unproved tip could drop a
	// fresh commit.
	branchAfter := ops.currentBranch(wt)
	if ops.cancelled() || branchAfter == "" || branchAfter != branchBefore {
		return baseSha
	}
	tipAfter, err := ops.run(wt.RepoDir, "rev-parse", "--verify", "refs/heads/"+branchAfter)
	if err != nil || ops.cancelled() || tipAfter == "" || tipAfter != tipBefore {
		return baseSha
	}
	baseSha = tipBefore
	if ops.persistBaseRef {
		_, _ = ops.run(wt.RepoDir, "update-ref", baseRefName(wt.Session), baseSha)
		if ops.cancelled() {
			return wt.baseSha()
		}
	}
	wt.setBaseSha(baseSha)
	return baseSha
}

func shortSha(sha string) string {
	if len(sha) > 8 {
		return sha[:8]
	}
	return sha
}

// setupSourceWorktree is setupWorktree for a session whose SOURCE is pinned
// (docs/project-integration-line-contract.md §1.5 L10): the checkout forks from the pinned commit —
// for a project code task, the tip its integration line had when the run started — and the shared
// checkout's HEAD is not an input. Its only outcomes are that checkout, or "" with job.SourceRefusal
// set: it never creates or `git init`s the workDir and never falls back to HEAD or to running in the
// workDir (PSC SR33). Minimal on purpose: repository identity (gate G1) is not checked, and a pinned
// commit this repository lacks is refused rather than fetched. atRest as in setupCheckout.
func (j *ClaimedSession) checkoutContext() context.Context {
	if j != nil && j.startCtx != nil {
		return j.startCtx
	}
	return context.Background()
}

// setupSourceWorktree checks out a pinned commit (docs/project-source-contract.md §6.3).
// Unlike setupWorktree, it never falls back to HEAD or to running in the workDir itself: when the
// pin is missing or unreachable it records job.SourceRefusal and returns "".
func setupSourceWorktree(job *ClaimedSession, baseDir string, atRest bool) string {
	src := job.Source
	pin := src.BaseSha
	if src.State != sourceStatePinned || !fullSha.MatchString(pin) {
		return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
			fmt.Sprintf("the run reached its checkout with SOURCE %s and no pinned commit", src.State))
	}
	if src.Kind == sourceKindCandidateCommit {
		return setupCandidateCommitWorktree(job, baseDir, atRest)
	}
	if job.Branch == "" {
		return refuseSourceWorktree(job, sourceRefusalWorktreeRequired,
			"the session has no branch to isolate on, and a pinned run may not run in the workDir itself")
	}
	repoRoot, err := gitPathOut(git(baseDir, "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		return refuseSourceWorktree(job, sourceRefusalWorktreeRequired,
			fmt.Sprintf("workDir %q is not a git checkout", baseDir))
	}
	wtPath := filepath.Join(worktreesDir(), job.SessionID)
	rel, _ := filepath.Rel(repoRoot, baseDir)
	if rel == "" || rel == "." || strings.HasPrefix(rel, "..") {
		rel = "."
	}
	execDir := filepath.Join(wtPath, rel)

	state := worktreeState(wtPath)

	// A checkout that is not this run's to re-attach is retired first (checkoutBelongsTo).
	if state == ValidWorktree && !checkoutBelongsTo(wtPath, repoRoot, job.Branch) {
		if err := retireCheckout(job.SessionID, wtPath); err != nil {
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
				fmt.Sprintf("the checkout at %s is not this run's and could not be retired: %v", wtPath, err))
		}
		state = worktreeState(wtPath)
	}

	// Re-attach after a restart. The fork point comes from the base ref, else the pin — never from
	// merge-base with HEAD, which for a checkout forked off a project branch is main's fork point.
	if state == ValidWorktree {
		base := pin
		if persisted, err := git(repoRoot, "rev-parse", "--verify", "--quiet", baseRefName(job.SessionID)); err == nil && persisted != "" {
			base = persisted
		}
		base = resolveBaseSha(repoRoot, job.SessionID, job.Branch, base)
		job.WT = &Worktree{Path: wtPath, Branch: job.Branch, BaseSha: base, RepoDir: repoRoot, Session: job.SessionID}
		job.IsolationStatus = isoWorktree
		logln(fmt.Sprintf("session %s — re-attached worktree %s (branch %s, pinned %s)", job.SessionID, wtPath, job.Branch, shortSha(pin)))
		return execDir
	}

	if src.Kind == sourceKindSessionFork {
		// A fork's snapshot exists only in the forking session's repository on its machine (SR55): the
		// authority is this machine's checkout, and nothing is fetched. Any other authority is not one
		// this build can honour for a snapshot, and guessing would start the task from something else.
		if src.RefAuthority != refAuthorityRunnerLocal {
			return refuseSourceWorktree(job, sourceRefusalAuthorityUnreachable,
				fmt.Sprintf("a forked run's snapshot is %s-authoritative, and only a RUNNER_LOCAL snapshot can be checked out", src.RefAuthority))
		}
		if _, err := git(repoRoot, "cat-file", "-e", pin+"^{commit}"); err != nil {
			return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
				fmt.Sprintf("the session snapshot %s this task was forked from is not in the repository at %s: "+
					"the task must run in a workspace whose workDir is the forking session's repository", pin, repoRoot))
		}
	}
	if _, err := git(repoRoot, "cat-file", "-e", pin+"^{commit}"); err != nil {
		// A commit the remote has may simply not have been fetched here yet (SR41, G4). The object is
		// what is asked for, never whatever a ref points at now.
		where := "the repository at " + repoRoot
		if src.RefAuthority == refAuthorityRemote {
			defer func() { _, _ = git(repoRoot, "update-ref", "-d", sourcePinRefName(job.SessionID)) }()
			if refusal := fetchMissingPin(job, repoRoot, pin); refusal != nil {
				return refuseSourceWorktree(job, refusal.Code,
					fmt.Sprintf("pinned commit %s is not in %s, and it could not be fetched: %v", pin, where, refusal.Detail["stderr"]))
			}
			where += " or on its remote"
		}
		if _, err := git(repoRoot, "cat-file", "-e", pin+"^{commit}"); err != nil {
			return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
				fmt.Sprintf("pinned commit %s is not in %s", pin, where))
		}
	}
	var missing []string
	for _, sha := range src.RequiredContains {
		if _, err := git(repoRoot, "merge-base", "--is-ancestor", sha, pin); err != nil {
			missing = append(missing, sha)
		}
	}
	if len(missing) > 0 {
		return refuseSourceWorktree(job, sourceRefusalDependencyNotLanded,
			fmt.Sprintf("pinned commit %s does not contain prerequisite commit(s) %s", pin, strings.Join(missing, ", ")))
	}

	base := pin
	add := []string{"-b", job.Branch, wtPath, pin}
	restoreBranchOfAbsentCheckout(repoRoot, job.SessionID, job.Branch)
	revived := branchExists(repoRoot, job.Branch)
	hadBaseRef := false
	if revived {
		// A revived session whose checkout went away: the branch already holds its work, and its fork
		// point heals like any other checkout's (see resolveBaseSha), from the base ref when that is in
		// the branch's history, else from the pin.
		if persisted, err := git(repoRoot, "rev-parse", "--verify", "--quiet", baseRefName(job.SessionID)); err == nil && persisted != "" {
			hadBaseRef = true
			if _, err := git(repoRoot, "merge-base", "--is-ancestor", persisted, job.Branch); err == nil {
				base = persisted
			}
		}
		base = resolveBaseSha(repoRoot, job.SessionID, job.Branch, base)
		if atRest && state != ValidWorktree {
			return leaveCheckoutAbsent(job, repoRoot, wtPath, execDir, base)
		}
		if state == NonGitResidue {
			if err := moveAsideNonGitResidue(job.SessionID, wtPath, repoRoot); err != nil {
				return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
					fmt.Sprintf("non-git residue at %s could not be moved aside: %v", wtPath, err))
			}
		}
		// Whatever took the checkout may have left git believing it is still there.
		_, _ = git(repoRoot, "worktree", "prune")
		add = []string{wtPath, job.Branch}
	} else if state == NonGitResidue {
		if err := moveAsideNonGitResidue(job.SessionID, wtPath, repoRoot); err != nil {
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
				fmt.Sprintf("non-git residue at %s could not be moved aside: %v", wtPath, err))
		}
		_, _ = git(repoRoot, "worktree", "prune")
	}
	_, _ = git(repoRoot, "update-ref", baseRefName(job.SessionID), base)
	cloned, err := addSessionCheckoutCtx(job.checkoutContext(), job.SessionID, repoRoot, wtPath, base, add...)
	if err != nil {
		if !hadBaseRef {
			_, _ = git(repoRoot, "update-ref", "-d", baseRefName(job.SessionID))
		}
		if job.checkoutContext().Err() != nil {
			return ""
		}
		return refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("`git worktree add` failed: %v", err))
	}
	if revived {
		_, _ = git(repoRoot, "update-ref", "-d", absentRefName(job.SessionID))
	}
	job.WT = &Worktree{Path: wtPath, Branch: job.Branch, BaseSha: base, RepoDir: repoRoot, Session: job.SessionID}
	job.IsolationStatus = isoWorktree
	job.CheckoutCreation = checkoutCreation(cloned)
	logln(fmt.Sprintf("session %s — isolated in worktree %s (branch %s @ pinned %s)", job.SessionID, wtPath, job.Branch, shortSha(base)))
	return execDir
}

// refuseSourceWorktree records why a pinned run may not start and returns the "" that says it has
// nowhere to run; runSessionProcess reports the refusal as the run's error.
func refuseSourceWorktree(job *ClaimedSession, code, reason string) string {
	job.SourceRefusal = &SourcePinRefusal{Code: code, Detail: map[string]interface{}{"reason": reason}}
	logln(fmt.Sprintf("session %s — not starting: %s: %s", job.SessionID, code, reason))
	return ""
}

// setupCandidateCommitWorktree checks out a CANDIDATE_COMMIT selector (agent-first-landing.md §10.2)
// into an isolated detached worktree pinned to exact 40-hex candidateCommitSha. Used for read-only
// POLICY_GATE and LANDING_VERIFIER sessions: no session branch is created, and post-turn
// CHECK_MUTATED_TREE verifies HEAD and `git status --porcelain` remain untouched. atRest as in
// setupCheckout: a checkout that is not on disk is left to the session's next claim.
func setupCandidateCommitWorktree(job *ClaimedSession, baseDir string, atRest bool) string {
	src := job.Source
	pin := strings.ToLower(strings.TrimSpace(src.BaseSha))
	if src.RevisionSha != "" {
		rev := strings.ToLower(strings.TrimSpace(src.RevisionSha))
		if !fullSha.MatchString(rev) || rev != pin {
			return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
				fmt.Sprintf("CANDIDATE_COMMIT pinned SHA %s does not match revisionSha %q", pin, src.RevisionSha))
		}
	}
	if !strings.HasPrefix(src.Ref, candidateHoldingRefPrefix) || len(src.Ref) <= len(candidateHoldingRefPrefix) {
		return refuseSourceWorktree(job, sourceRefusalRefNotFound,
			fmt.Sprintf("CANDIDATE_COMMIT holding ref %q is invalid", src.Ref))
	}
	repoRoot, err := gitPathOut(git(baseDir, "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		return refuseSourceWorktree(job, sourceRefusalWorktreeRequired,
			fmt.Sprintf("workDir %q is not a git checkout", baseDir))
	}
	// If the pinned commit is not yet in this runner's object store (e.g. already PINNED on another
	// runner before Turn 2 or takeover), fetch the holding ref into a session-private ref first.
	if _, err := git(repoRoot, "cat-file", "-e", pin+"^{commit}"); err != nil {
		if src.RefAuthority == refAuthorityRemote {
			remote := src.RemoteName
			if remote == "" {
				remote = "origin"
			}
			if remoteErr := checkSourceRemoteExists(repoRoot, remote); remoteErr != nil {
				return refuseSourceWorktree(job, sourceRefusalRemoteMissing,
					fmt.Sprintf("checkout at %s has no %q remote: %s", repoRoot, remote, gitStderr(remoteErr)))
			}
			pinRef := sourcePinRefName(job.SessionID)
			defer func() { _, _ = git(repoRoot, "update-ref", "-d", pinRef) }()
			if fetchErr := fetchSourcePin(repoRoot, remote, src.Ref, pinRef); fetchErr != nil {
				refusal := classifySourceFetchRefusal(repoRoot, remote, src.Ref, src.RefAuthority, fetchErr)
				return refuseSourceWorktree(job, refusal.Code,
					fmt.Sprintf("could not fetch candidate holding ref %s from %s: %s", src.Ref, remote, gitStderr(fetchErr)))
			}
			fetched, revErr := git(repoRoot, "rev-parse", "--verify", pinRef+"^{commit}")
			if revErr != nil || strings.ToLower(strings.TrimSpace(fetched)) != pin {
				return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
					fmt.Sprintf("candidate holding ref %s resolved to %q, want %s", src.Ref, strings.TrimSpace(fetched), pin))
			}
		}
		if _, err := git(repoRoot, "cat-file", "-e", pin+"^{commit}"); err != nil {
			return refuseSourceWorktree(job, sourceRefusalShaUnavailable,
				fmt.Sprintf("candidate commit %s is not in the repository at %s", pin, repoRoot))
		}
	}

	wtPath := filepath.Join(worktreesDir(), job.SessionID)
	rel, _ := filepath.Rel(repoRoot, baseDir)
	if rel == "" || rel == "." || strings.HasPrefix(rel, "..") {
		rel = "."
	}
	execDir := filepath.Join(wtPath, rel)

	if atRest && checkoutAbsent(wtPath) {
		// Unmarked, its end would read as a mutated tree (finalizeCandidateCheckout), so then it is made after all.
		if _, err := git(repoRoot, "update-ref", absentRefName(job.SessionID), pin); err == nil {
			job.Detached = &Worktree{Path: wtPath, BaseSha: pin, RepoDir: repoRoot, Session: job.SessionID}
			job.IsolationStatus = isoWorktree
			logln(fmt.Sprintf("session %s — its candidate checkout is not on disk and stays away until its next turn (%s)", job.SessionID, shortSha(pin)))
			return execDir
		}
	}
	switch worktreeState(wtPath) {
	case ValidWorktree:
		_, symErr := git(wtPath, "symbolic-ref", "--quiet", "HEAD")
		head, headErr := git(wtPath, "rev-parse", "HEAD")
		if gitCommonDir(wtPath) == gitCommonDir(repoRoot) && symErr != nil && headErr == nil && strings.EqualFold(strings.TrimSpace(head), pin) {
			job.Detached = &Worktree{Path: wtPath, BaseSha: pin, RepoDir: repoRoot, Session: job.SessionID}
			job.IsolationStatus = isoWorktree
			logln(fmt.Sprintf("session %s — re-attached detached candidate worktree %s @ %s", job.SessionID, wtPath, shortSha(pin)))
			return execDir
		}
		if err := retireCheckout(job.SessionID, wtPath); err != nil {
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
				fmt.Sprintf("the checkout at %s is not this candidate run's and could not be retired: %v", wtPath, err))
		}
	case NonGitResidue:
		if err := moveAsideNonGitResidue(job.SessionID, wtPath, repoRoot); err != nil {
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
				fmt.Sprintf("non-git residue at %s could not be moved aside: %v", wtPath, err))
		}
		_, _ = git(repoRoot, "worktree", "prune")
	}

	_, _ = git(repoRoot, "update-ref", baseRefName(job.SessionID), pin)
	cloned, err := addSessionCheckoutCtx(job.checkoutContext(), job.SessionID, repoRoot, wtPath, pin, "--detach", wtPath, pin)
	if err != nil {
		_, _ = git(repoRoot, "update-ref", "-d", baseRefName(job.SessionID))
		if job.checkoutContext().Err() != nil {
			return ""
		}
		return refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("`git worktree add --detach` failed: %v", err))
	}
	_, _ = git(repoRoot, "update-ref", "-d", absentRefName(job.SessionID))
	job.Detached = &Worktree{Path: wtPath, BaseSha: pin, RepoDir: repoRoot, Session: job.SessionID}
	job.IsolationStatus = isoWorktree
	job.CheckoutCreation = checkoutCreation(cloned)
	logln(fmt.Sprintf("session %s — isolated in detached candidate worktree %s @ %s (%s)",
		job.SessionID, wtPath, shortSha(pin), src.Ref))
	return execDir
}

const checkMutatedTreeCode = "CHECK_MUTATED_TREE"

// mutatedTreeViolation describes why a read-only candidate worktree failed CHECK_MUTATED_TREE.
type mutatedTreeViolation struct {
	Head     string
	Expected string
	Dirty    string
	Detail   string
}

func (v *mutatedTreeViolation) Error() string {
	if v == nil {
		return ""
	}
	if v.Detail != "" {
		return v.Detail
	}
	var parts []string
	if v.Head != "" && v.Expected != "" && !strings.EqualFold(v.Head, v.Expected) {
		parts = append(parts, fmt.Sprintf("HEAD moved from %s to %s", shortSha(v.Expected), shortSha(v.Head)))
	}
	if v.Dirty != "" {
		parts = append(parts, "working tree dirty: "+clip(v.Dirty, 500))
	}
	if len(parts) == 0 {
		return "candidate working tree was mutated"
	}
	return strings.Join(parts, "; ")
}

// checkCandidateTreeClean enforces CHECK_MUTATED_TREE (agent-first-landing.md §6.4, §9.2):
// verifies `git status --porcelain` is completely clean and `HEAD == expectedSha`.
func checkCandidateTreeClean(dir, expectedSha string) *mutatedTreeViolation {
	expected := strings.ToLower(strings.TrimSpace(expectedSha))
	head, err := git(dir, "rev-parse", "HEAD")
	if err != nil || strings.TrimSpace(head) == "" {
		return &mutatedTreeViolation{
			Expected: expected,
			Detail:   "could not read candidate worktree HEAD: " + errText(err),
		}
	}
	head = strings.ToLower(strings.TrimSpace(head))
	dirty, err := git(dir, "status", "--porcelain")
	if err != nil {
		return &mutatedTreeViolation{
			Head:     head,
			Expected: expected,
			Detail:   "could not read candidate worktree git status: " + errText(err),
		}
	}
	dirty = strings.TrimSpace(dirty)
	if head != expected || dirty != "" {
		return &mutatedTreeViolation{
			Head:     head,
			Expected: expected,
			Dirty:    clip(dirty, 2000),
		}
	}
	return nil
}

// expectedCandidateSha returns the immutable commit SHA a CANDIDATE_COMMIT / read-only landing
// session must remain pinned to.
func expectedCandidateSha(job *ClaimedSession) string {
	if job == nil {
		return ""
	}
	if job.Source != nil {
		if sha := strings.ToLower(strings.TrimSpace(job.Source.BaseSha)); fullSha.MatchString(sha) {
			return sha
		}
		if sha := strings.ToLower(strings.TrimSpace(job.Source.RevisionSha)); fullSha.MatchString(sha) {
			return sha
		}
	}
	if job.Detached != nil && fullSha.MatchString(strings.ToLower(strings.TrimSpace(job.Detached.BaseSha))) {
		return strings.ToLower(strings.TrimSpace(job.Detached.BaseSha))
	}
	if job.WT != nil && fullSha.MatchString(strings.ToLower(strings.TrimSpace(job.WT.BaseSha))) {
		return strings.ToLower(strings.TrimSpace(job.WT.BaseSha))
	}
	return ""
}

func candidateWorktreeOf(job *ClaimedSession) *Worktree {
	if job == nil {
		return nil
	}
	if job.Detached != nil {
		return job.Detached
	}
	return job.WT
}

// enforceCandidatePostTurnClean verifies post-turn CHECK_MUTATED_TREE after POLICY_GATE and
// LANDING_VERIFIER turns (agent-first-landing.md §6.4, §9.2). If the checkout mutated files or
// moved HEAD away from candidateCommitSha, req is turned into a FAILED turn carrying
// CHECK_MUTATED_TREE.
func enforceCandidatePostTurnClean(job *ClaimedSession, req *TurnCompleteRequest) *mutatedTreeViolation {
	if job == nil || req == nil || (!isLandingReadOnlySession(job) && !isCandidateCommit(job)) {
		return nil
	}
	wt := candidateWorktreeOf(job)
	expected := expectedCandidateSha(job)
	if wt == nil || expected == "" {
		return nil
	}
	v := checkCandidateTreeClean(wt.Path, expected)
	if v == nil {
		req.WorktreeDirty = false
		return nil
	}
	logln(fmt.Sprintf("session %s (%s) — %s: %s", job.SessionID, job.OpenedBy, checkMutatedTreeCode, v.Error()))
	req.Status = stFailed
	req.Subtype = checkMutatedTreeCode
	req.Error = checkMutatedTreeCode + ": " + v.Error()
	req.WorktreeDirty = true
	return v
}

// finalizeCandidateCheckout settles a CANDIDATE_COMMIT / read-only landing session's detached
// worktree at run end without ever creating a branch or committing mutations.
func finalizeCandidateCheckout(job *ClaimedSession, req *RunFinalizeRequest) *mutatedTreeViolation {
	wt := candidateWorktreeOf(job)
	expected := expectedCandidateSha(job)
	if wt == nil || expected == "" {
		return nil
	}
	req.BaseSha = expected
	req.WorktreeDetached = true
	if checkoutAbsent(wt.Path) {
		if _, err := git(wt.RepoDir, "rev-parse", "--verify", "--quiet", absentRefName(wt.Session)); err == nil {
			// Never made for this run (setupCandidateCommitWorktree at rest): there is no tree it could have mutated.
			_, _ = git(wt.RepoDir, "update-ref", "-d", absentRefName(wt.Session))
			req.WorktreeDirty = false
			return nil
		}
	}
	v := checkCandidateTreeClean(wt.Path, expected)
	if v == nil {
		req.WorktreeDirty = false
		return nil
	}
	logln(fmt.Sprintf("session %s (%s) — finalize %s: %s", job.SessionID, job.OpenedBy, checkMutatedTreeCode, v.Error()))
	req.Status = stFailed
	req.Subtype = checkMutatedTreeCode
	req.CaptureErrorCode = checkMutatedTreeCode
	req.CaptureError = v.Error()
	req.WorktreeDirty = true
	if req.Error == "" {
		req.Error = checkMutatedTreeCode + ": " + v.Error()
	}
	return v
}

// setupWorktree ensures a per-session git worktree exists for job and returns the dir
// claude should run in, creating baseDir first when it isn't there yet. When job has no
// branch, baseDir isn't a git repo, or the repo has no commits, it returns baseDir
// unchanged (shared-dir fallback) and records why on job.IsolationStatus. Otherwise it
// sets job.WT and returns the checkout's exec dir, or, when that checkout cannot be made, ""
// with job.SourceRefusal set: it never runs an isolated session in the shared checkout. A session whose SOURCE is resolved takes
// setupSourceWorktree instead, and none of those fallbacks.
func setupWorktree(job *ClaimedSession, baseDir string) string {
	return setupCheckout(job, baseDir, false)
}

// setupSupervisorCheckout is setupWorktree for a supervisor about to be registered. One registered cold
// for a session at rest does not make a checkout that is not on disk (leaveCheckoutAbsent); the session's
// next claim does. Jobs adopted across a self-update are at work now, whatever the session is doing, and
// their supervisor starts at once, so that session is not at rest.
func (p *sessionPool) setupSupervisorCheckout(job *ClaimedSession, baseDir string, initiallyActive bool) string {
	return setupCheckout(job, baseDir, !initiallyActive && !p.hasAdoptedJobs(job.SessionID))
}

// setupCheckout is both of those. atRest differs from setupWorktree in one place only: where the
// session's branch exists and nothing stands at its checkout's path, so that every refusal, fallback and
// re-attachment before that place goes on as it does for any other session.
func setupCheckout(job *ClaimedSession, baseDir string, atRest bool) string {
	// Not while a managed runner's startup volume check may still repair the session's repository or its
	// own checkout (managed_repo_recovery.go): the session would be refused for a branch about to be
	// restored, or run Git beside a stale lock. Only that part of the check is waited for, and made now if
	// the scan has not come to it; the rest of the volume is checked behind the session. The rest of the
	// startup volume work is not this checkout's: the handed-on jobs are adopted before the startup reclaim
	// and every claim (startStartupReads), and the emptying of /tmp only removes what it moved aside at
	// start.
	awaitVolumeCheck("session "+job.SessionID+"'s checkout", baseDir, filepath.Join(worktreesDir(), job.SessionID))
	// A managed runner does not work in a repository its volume brought back broken from an unclean
	// stop. The fallbacks below would run the session in the workDir without a checkout, or start a
	// new repository over the broken one, and say nothing (managed_repo_recovery.go).
	if reason := managedCheckoutDamage(baseDir, job.SessionID); reason != "" {
		return refuseSourceWorktree(job, repositoryDamagedRefusal, reason+repositoryDamagedAdvice)
	}
	if job.MoveSyncRef != "" || job.MoveSyncSha != "" {
		dir, err := setupMovedCheckout(context.Background(), job, baseDir, false)
		if err != nil {
			return refuseSourceWorktree(job, "SESSION_MOVE_SYNC_FAILED", err.Error())
		}
		return dir
	}
	if needsSourcePin(job) {
		return setupSourceWorktree(job, baseDir, atRest)
	}
	// An agent's workDir is a path the user typed against a machine the control plane
	// cannot see, so it may simply not be there yet: a fresh runner, a reinstalled box, or
	// a project the session is meant to start ("create the dir if it doesn't exist" is a
	// thing people write in their very first prompt). Create it rather than fail over it —
	// every isolation decision below reads that dir, and the runtime spawned afterwards
	// chdirs into it. A dir we cannot create is left for startSessionProcess to report,
	// which names the workDir instead of blaming the engine binary.
	//
	// A folder Orbit named itself (createWorkDir) is made only inside this machine's repos
	// root; one that resolves anywhere else is left missing (create_workdir.go).
	if job.CreateWorkDir {
		createOrbitWorkDir(job.SessionID, baseDir)
	} else if _, err := os.Stat(baseDir); os.IsNotExist(err) {
		if mkErr := os.MkdirAll(baseDir, 0o755); mkErr != nil {
			logln(fmt.Sprintf("session %s — cannot create workDir %q: %v", job.SessionID, baseDir, mkErr))
		} else {
			logln(fmt.Sprintf("session %s — created missing workDir %q", job.SessionID, baseDir))
		}
	}
	if job.Branch == "" && job.CodelessCheckout && isGitRepo(baseDir) {
		return setupCodelessCheckout(job, baseDir)
	}
	if job.Branch == "" {
		if job.WorkSubdir != "" {
			return workSubdirExecDir(job, baseDir)
		}
		job.IsolationStatus = isoShared
		return baseDir
	}
	if !isGitRepo(baseDir) {
		// Not a git repo. If the agent opted in (autoInitGit, set by the web "Enable
		// isolation" action), initialize one so the session can still be isolated;
		// otherwise run shared and nudge the user via isolationStatus=shared-nogit.
		if !job.AutoInitGit {
			job.IsolationStatus = isoSharedNoGit
			logln(fmt.Sprintf("session %s — workDir %q is not a git repo; running shared (no isolation)", job.SessionID, baseDir))
			return baseDir
		}
		if err := initGitRepo(baseDir); err != nil {
			job.IsolationStatus = isoSharedNoGit
			logln(fmt.Sprintf("session %s — auto git init of %q failed (%v); running shared", job.SessionID, baseDir, err))
			return baseDir
		}
		logln(fmt.Sprintf("session %s — auto-initialized git repo at %q (autoInitGit)", job.SessionID, baseDir))
		// Fall through: baseDir is now a git repo with a baseline commit.
	}
	repoRoot, err := gitPathOut(git(baseDir, "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		job.IsolationStatus = isoSharedNoGit
		return baseDir
	}
	wtPath := filepath.Join(worktreesDir(), job.SessionID)
	// Land claude at the same spot inside the checkout that baseDir is inside the repo,
	// so a workDir that is a subdir of the repo still resolves correctly.
	rel, _ := filepath.Rel(repoRoot, baseDir)
	if rel == "" || rel == "." || strings.HasPrefix(rel, "..") {
		rel = "."
	}
	execDir := filepath.Join(wtPath, rel)

	state := worktreeState(wtPath)

	// A checkout that is not this session's to re-attach — one a workspace on another repository
	// left here before the session was moved — is retired first (checkoutBelongsTo), and a new one
	// made below.
	if state == ValidWorktree && !checkoutBelongsTo(wtPath, repoRoot, job.Branch) {
		if err := retireCheckout(job.SessionID, wtPath); err != nil {
			// Never the shared checkout instead: an isolated session writing there is writing in
			// everybody's main checkout (docs/main-checkout-git-contract.md). The run fails, saying why.
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
				fmt.Sprintf("the checkout at %s is not this session's and could not be retired: %v", wtPath, err))
		}
		state = worktreeState(wtPath)
	}

	// Reuse an existing checkout (reclaim/resume after a restart): the dir survives with
	// any uncommitted in-flight work intact. Recover BaseSha from the persisted base ref.
	if state == ValidWorktree {
		base, _ := git(repoRoot, "rev-parse", baseRefName(job.SessionID))
		// Heal a drifted/missing base ref (see resolveBaseSha) so a reclaim never resumes
		// with a fork point that isn't actually in the branch's history.
		base = resolveBaseSha(repoRoot, job.SessionID, job.Branch, base)
		job.WT = &Worktree{Path: wtPath, Branch: job.Branch, BaseSha: base, RepoDir: repoRoot, Session: job.SessionID}
		job.IsolationStatus = isoWorktree
		logln(fmt.Sprintf("session %s — re-attached worktree %s (branch %s)", job.SessionID, wtPath, job.Branch))
		return execDir
	}

	// The default base is the workDir's HEAD, not the session's merge target. mergeToMain
	// writes defaultMergeTarget back on every explicit "Merge to…" pick, so basing the checkout
	// on it would let one one-off merge silently re-base every later session of that agent.
	// Sessions follow the shared checkout; move it with `git checkout` to move them.
	base, err := git(baseDir, "rev-parse", "HEAD")
	if err != nil || base == "" {
		// An empty repo (no commits) has no HEAD to fork from — run shared instead.
		job.IsolationStatus = isoSharedNoGit
		logln(fmt.Sprintf("session %s — repo has no HEAD; running shared (no isolation)", job.SessionID))
		return baseDir
	}
	// Record the fork point as a ref so it survives a runner restart (the in-memory
	// BaseSha would be lost on reclaim), then create the worktree on the session's branch.
	var cloned bool
	restoreBranchOfAbsentCheckout(repoRoot, job.SessionID, job.Branch)
	if branchExists(repoRoot, job.Branch) {
		// Re-creating a checkout for a branch that already exists (GC'd after a park, revived
		// later): the repo HEAD has moved past the branch's fork by now, so stamping it as the
		// base mis-bases every diff (other people's commits read as this session's deletions).
		// The base ref goes in first when there is one: it knows a fork off a branch that is not HEAD,
		// which the merge-base with the branch, the fork point otherwise, does not. resolveBaseSha
		// heals the one, works out the other, and persists what it changed.
		kept, _ := git(repoRoot, "rev-parse", "--verify", "--quiet", baseRefName(job.SessionID))
		base = resolveBaseSha(repoRoot, job.SessionID, job.Branch, kept)
		if atRest && state != ValidWorktree {
			return leaveCheckoutAbsent(job, repoRoot, wtPath, execDir, base)
		}
		if state == NonGitResidue {
			if err := moveAsideNonGitResidue(job.SessionID, wtPath, repoRoot); err != nil {
				return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
					fmt.Sprintf("non-git residue at %s could not be moved aside: %v", wtPath, err))
			}
		}
		// Whatever took the checkout may have left git believing it is still there.
		_, _ = git(repoRoot, "worktree", "prune")
		cloned, err = addSessionCheckoutCtx(job.checkoutContext(), job.SessionID, repoRoot, wtPath, base, wtPath, job.Branch)
		if err != nil && job.checkoutContext().Err() != nil {
			return ""
		}
		if err != nil && kept != "" {
			// This session has had a checkout, its base ref says so, and that is where it goes on. A disk
			// too full to hold it, or the branch checked out somewhere else, is why it did not come back,
			// and running in the shared directory instead has the agent writing in somebody else's checkout.
			// A session with no base ref has nothing to restore: a run taking over the branch of the run
			// before it, while that run's checkout still holds it, is refused below like any other.
			return refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("the session's checkout could not be restored from %s: %v", job.Branch, err))
		}
		_, _ = git(repoRoot, "update-ref", "-d", absentRefName(job.SessionID))
	} else {
		if state == NonGitResidue {
			if err := moveAsideNonGitResidue(job.SessionID, wtPath, repoRoot); err != nil {
				return refuseSourceWorktree(job, sourceRefusalCheckoutFailed,
					fmt.Sprintf("non-git residue at %s could not be moved aside: %v", wtPath, err))
			}
			_, _ = git(repoRoot, "worktree", "prune")
		}
		if job.WorkspaceFreshBase {
			ctx, cancel := context.WithTimeout(context.Background(), workspaceFreshBaseTimeout)
			base, job.FreshBaseNotice = freshWorkspaceBase(ctx, repoRoot, job.MergeTarget, base)
			cancel()
		}
		_, _ = git(repoRoot, "update-ref", baseRefName(job.SessionID), base)
		cloned, err = addSessionCheckoutCtx(job.checkoutContext(), job.SessionID, repoRoot, wtPath, base, "-b", job.Branch, wtPath, base)
	}
	if err != nil {
		_, _ = git(repoRoot, "update-ref", "-d", baseRefName(job.SessionID))
		if job.checkoutContext().Err() != nil {
			return ""
		}
		// A session that asked for isolation and cannot get its checkout does not run, rather than
		// run in the shared checkout: a disk too full, a path in the way, or the branch held by
		// another run's checkout all end the run with the reason.
		return refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("`git worktree add` failed: %v", err))
	}
	job.WT = &Worktree{Path: wtPath, Branch: job.Branch, BaseSha: base, RepoDir: repoRoot, Session: job.SessionID}
	job.IsolationStatus = isoWorktree
	job.CheckoutCreation = checkoutCreation(cloned)
	logln(fmt.Sprintf("session %s — isolated in worktree %s (branch %s @ %s)", job.SessionID, wtPath, job.Branch, shortSha(base)))
	return execDir
}

// freshWorkspaceBase captures this fetch's FETCH_HEAD in a private ref. Another session
// or the user can fetch concurrently and overwrite the shared FETCH_HEAD. An empty refmap
// also stops origin's configured mappings from updating any local branch.
func freshWorkspaceBase(ctx context.Context, repo, target, localHead string) (base, notice string) {
	if target == "" {
		target = "main"
		if !branchExists(repo, target) && branchExists(repo, "master") {
			target = "master"
		}
	}
	localRef := "refs/heads/" + target
	if _, err := gitCtx(ctx, repo, "check-ref-format", localRef); err != nil {
		return localHead, freshWorkspaceBaseFailure(target, localHead)
	}
	fetchedRef := "refs/orbit/fresh-base/" + rand.Text()
	defer func() { _, _ = git(repo, "update-ref", "-d", fetchedRef) }()
	if err := fetchWorkspaceBase(ctx, repo, localRef, fetchedRef); err != nil {
		return localHead, freshWorkspaceBaseFailure(target, localHead)
	}
	fetched, err := gitCtx(ctx, repo, "rev-parse", "--verify", fetchedRef+"^{commit}")
	if err != nil {
		return localHead, freshWorkspaceBaseFailure(target, localHead)
	}
	if _, err := gitCtx(ctx, repo, "merge-base", "--is-ancestor", localRef, fetched); err != nil {
		return localHead, ""
	}
	return fetched, ""
}

func freshWorkspaceBaseFailure(target, base string) string {
	return fmt.Sprintf("Could not fetch latest %s from GitHub; branched from local checkout %s.", target, shortSha(base))
}

func fetchWorkspaceBase(ctx context.Context, repo, localRef, fetchedRef string) error {
	_, err := networkGitContext(ctx, repo, "fetch", "--no-tags", "--refmap=", "origin", localRef+":"+fetchedRef)
	return err
}

// parkCheckpointTrailer marks a finalize commit as a *park checkpoint*: the snapshot taken when
// a still-resumable session (idle-recycled or user-ended, which the server settles CANCELLED under
// an `idle`/`ended` endReason) is torn down, so its in-progress work is durable on the branch even
// after the checkout is GC'd.
// It is NOT a real end. On the next resume, uncommitParkCheckpoint soft-resets it so the work
// returns to an uncommitted working tree and the agent continues without a stray checkpoint
// polluting the branch history. A genuine end (SUCCEEDED/FAILED) commits WITHOUT this trailer,
// so its commit is permanent.
const parkCheckpointTrailer = "Orbit-Park-Checkpoint"

// finalizeWorktree commits whatever the session changed onto its branch and returns the
// per-file diff stats plus the per-file unified-diff patches vs the base. Called once at
// terminal completion, before /complete, so the work is captured on the branch even though
// the checkout dir may then be removed. `checkpoint` tags the commit as an undo-on-resume park
// checkpoint (see parkCheckpointTrailer) rather than a permanent end commit.
//
// A non-nil error means finalization could not put all the work on the branch. A detached
// checkout can still report the branch's diff while its off-branch work is kept for recovery.
//
// The commit subject is derived from the diff, never the session title/prompt: a permanent end
// gets an LLM-summarized Conventional-Commits message (diffstat fallback, same as the manual
// Commit button), while a transient park checkpoint gets only the cheap deterministic diffstat
// (no LLM call on the frequent park path). This keeps a raw first prompt out of git history when
// session-naming produced no clean title.
func finalizeWorktree(wt *Worktree, checkpoint bool) ([]ChangedFile, []FilePatch, error) {
	if state := worktreeState(wt.Path); state != ValidWorktree {
		if _, err := git(wt.RepoDir, "rev-parse", "--verify", "--quiet", absentRefName(wt.Session)); err == nil {
			return reportAbsentCheckout(wt)
		}
		if state == NonGitResidue {
			return nil, nil, fmt.Errorf("reading the checkout of session %s failed: %s is not a git worktree", wt.Session, wt.Path)
		}
	}
	branch, err := unboundedWorktreeGitOps.checkedOutBranch(wt)
	if err != nil {
		return nil, nil, fmt.Errorf("reading the checkout of session %s failed: %w", wt.Session, err)
	}
	captureErr := commitForFinalize(wt, checkpoint && branch != "")
	if branch == "" {
		captureErr = errors.Join(captureErr, preserveDetachedHead(wt))
	} else if captureErr != nil {
		return nil, nil, captureErr
	}
	// A mid-session rebase moved the fork point — re-base the final diff on the new one.
	baseSha := unboundedWorktreeGitOps.freshenBaseSha(wt)
	recordWorktreeTaint(wt)
	tip := effectiveBranchSha(wt)
	files, patches := unboundedWorktreeGitOps.committedWorktreeDiff(wt, baseSha, tip, branch != "", true)
	return files, patches, captureErr
}

// A read-write mount marks the worktree before the first request is served.
// Keep the mark in runner-owned storage: what was written can outlive both the
// relay and the process. Serialize attachment with the automatic git commit.
type mountCommitState struct {
	mu     sync.Mutex
	active int
	nextID uint64
	drains map[uint64]func(context.Context) mountfs.DrainResult
}

var mountCommitStates sync.Map

func worktreeMountMark(session, path string) (*mountCommitState, string) {
	key := mountfs.LocalKey("", filepath.Clean(path))
	mark := filepath.Join(runDir(session), "worktree-rw-"+string(key[:]))
	state, _ := mountCommitStates.LoadOrStore(mark, new(mountCommitState))
	return state.(*mountCommitState), mark
}
func beginWorktreeMount(session, path string) (func(), error) {
	return beginWorktreeMountWithDrain(session, path, nil)
}
func beginWorktreeMountWithDrain(session, path string, drain func(context.Context) mountfs.DrainResult) (func(), error) {
	state, mark := worktreeMountMark(session, path)
	state.mu.Lock()
	defer state.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(mark), 0700); err != nil {
		return nil, err
	}
	if err := writeFileAtomically(mark, []byte("read-write\n"), 0600); err != nil {
		return nil, err
	}
	state.active++
	var id uint64
	if drain != nil {
		state.nextID++
		id = state.nextID
		if state.drains == nil {
			state.drains = make(map[uint64]func(context.Context) mountfs.DrainResult)
		}
		state.drains[id] = drain
	}
	return func() {
		state.mu.Lock()
		state.active--
		if id != 0 {
			delete(state.drains, id)
		}
		state.mu.Unlock()
	}, nil
}

// drainWorktreeMounts flushes every active read-write mount's write-behind journal for (session,
// path) before staging or committing the worktree.
func drainWorktreeMounts(session, path string) {
	state, _ := worktreeMountMark(session, path)
	state.mu.Lock()
	fns := make([]func(context.Context) mountfs.DrainResult, 0, len(state.drains))
	for _, fn := range state.drains {
		fns = append(fns, fn)
	}
	state.mu.Unlock()
	if len(fns) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for _, fn := range fns {
		dr := fn(ctx)
		for _, note := range mountfs.FormatDrainNotes(dr) {
			logln("turn-end mount drain:", note)
		}
	}
}
func automaticWorktreeCommit(path, session, msg string) error {
	state, mark := worktreeMountMark(session, path)
	state.mu.Lock()
	defer state.mu.Unlock()
	_, err := os.Stat(mark)
	marked := err == nil
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	args := []string{"commit", "--no-verify", "-m", msg}
	if marked {
		args = append([]string{"-c", "core.hooksPath=/dev/null"}, args...)
	}
	if _, err := git(path, args...); err != nil {
		return err
	}
	if marked && state.active == 0 {
		return os.Remove(mark)
	}
	return nil
}

func commitForFinalize(wt *Worktree, checkpoint bool) error {
	// Flush any active read-write sandbox mount's write-behind journal before staging.
	drainWorktreeMounts(wt.Session, wt.Path)
	// A failed stage can leave the index empty even while the checkout still holds work.
	// Report the failure before treating an empty index as nothing to commit.
	if err := stageForFinalize(wt.Path); err != nil {
		return fmt.Errorf("staging the work of session %s failed: %w", wt.Session, err)
	}
	// A file holding an owner-request secret is left out of the commit, and the session is told (secret_git.go).
	unstageHeldSecrets(wt.Path, nil, wt.Session)
	// Nor is what a SubAgent stopped with the session was writing (subagent.go holdSubagentPaths).
	unstageSubagentPaths(wt.Path, wt.Session)
	// `diff --cached --quiet` exits non-zero when something is staged → there's work to commit.
	if _, err := git(wt.Path, "diff", "--cached", "--quiet"); err != nil {
		var msg string
		if checkpoint {
			// Transient snapshot, undone on resume — keep it cheap and deterministic.
			msg = diffstatFallbackMessage(wt.Path, wt.Branch) + "\n\n" + parkCheckpointTrailer + ": " + wt.Session
		} else {
			// Permanent commit that stays on the branch and may merge to main — summarize the
			// diff into a real message, never the raw session title/prompt.
			msg = withOrbitSaved(sessionCommitMessage(wt.Session, wt.Path, wt.Branch), orbitSavedSessionEnd)
		}
		// Use the user's git identity, never an invented one; --no-verify keeps hooks from blocking finalization.
		if err := requireGitIdentity(wt.Path); err != nil {
			return err
		}
		if err := automaticWorktreeCommit(wt.Path, wt.Session, msg); err != nil {
			return fmt.Errorf("committing the work of session %s failed: %w", wt.Session, classifyGitIdentity(wt.Path, err))
		}
	}
	return nil
}

// saveReleasedWork WIP-commits the checkout of a session the control plane released for a replacement run
// (detachExpectedForRelease, session-released-v1) onto the branch it has checked out. It runs as the released
// supervisor returns, its engine stopped and its worktree fence still up, so nothing else is writing to the checkout.
// It is not finalization: nothing is reported, no diff is computed and no LLM is asked for a message — the session is
// already settled on the control plane, and a replacement run carries the task on in a checkout of its own. Its only
// job is that the work done while the runner was unreachable is on the branch rather than left loose in a checkout a
// later sweep may reclaim.
//
// The checkout is wt's when the supervisor had one, else the one this runner keys by the session's id. A session with
// no checkout of its own (it ran in a shared directory), or one whose HEAD is detached, is left as it is: there is no
// branch of the session's to put the work on. Returns the commit made, or "" when there was nothing to commit.
func saveReleasedWork(sessionID string, wt *Worktree) (string, error) {
	path := filepath.Join(worktreesDir(), sessionID)
	if wt != nil && wt.Path != "" {
		path = wt.Path
	}
	if worktreeState(path) != ValidWorktree {
		return "", nil
	}
	branch, err := git(path, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || branch == "" {
		return "", fmt.Errorf("the checkout of session %s is on no branch; its work is left uncommitted", sessionID)
	}
	drainWorktreeMounts(sessionID, path)
	if err := stageForFinalize(path); err != nil {
		return "", fmt.Errorf("staging the work of released session %s failed: %w", sessionID, err)
	}
	unstageHeldSecrets(path, nil, sessionID)
	unstageSubagentPaths(path, sessionID)
	if _, err := git(path, "diff", "--cached", "--quiet"); err == nil {
		return "", nil
	}
	msg := withOrbitSaved("WIP: "+diffstatFallbackMessage(path, branch), orbitSavedReleased)
	if err := requireGitIdentity(path); err != nil {
		return "", err
	}
	if err := automaticWorktreeCommit(path, sessionID, msg); err != nil {
		return "", fmt.Errorf("committing the work of released session %s failed: %w", sessionID, classifyGitIdentity(path, err))
	}
	return git(path, "rev-parse", "HEAD")
}

// saveReleasedWorkLogged is saveReleasedWork for a supervisor on its way out: what it did goes to the runner's log.
func saveReleasedWorkLogged(sessionID string, wt *Worktree) {
	sha, err := saveReleasedWork(sessionID, wt)
	switch {
	case err != nil:
		logln("released session", sessionID+":", err)
	case sha != "":
		logln(fmt.Sprintf("released session %s — work in progress committed as %s before detaching", sessionID, shortSha(sha)))
	}
}

// A named branch, remote-tracking branch or tag distinguishes a detached read of existing history
// from a commit held only by this checkout. Recovery refs do not count as capture on a branch.
func detachedHeadHasNamedRef(dir, head string) (bool, error) {
	refs, err := git(dir, "for-each-ref", "--count=1", "--contains="+head, "refs/heads/", "refs/remotes/", "refs/tags/")
	return refs != "", err
}

func preserveDetachedHead(wt *Worktree) error {
	head, err := git(wt.Path, "rev-parse", "--verify", "HEAD")
	if err != nil {
		return fmt.Errorf("reading detached HEAD: %w", err)
	}
	named, err := detachedHeadHasNamedRef(wt.Path, head)
	if err != nil {
		return fmt.Errorf("checking references to detached HEAD: %w", err)
	}
	if named {
		return nil
	}
	// A session can resume and detach again. Keep each distinct tip reachable.
	ref := detachedRecoveryRef(wt.Session, head)
	if _, err := git(wt.Path, "update-ref", ref, head); err != nil {
		return fmt.Errorf("saving detached HEAD at %s: %w", ref, err)
	}
	return fmt.Errorf("detached work was saved at %s and still needs to be brought onto %s", ref, wt.Branch)
}

func detachedRecoveryRef(sessionID, head string) string {
	return "refs/orbit/detached/" + decodeSessionID(sessionID) + "/" + head
}

// reportAbsentCheckout is finalizeWorktree for a session ended while its checkout was known to be away
// (absentRefName): nothing in it is left to capture, and git has nothing to say about a path that is not
// there, so the diff is read from the branch. There is no checkout to draw pictures from.
func reportAbsentCheckout(wt *Worktree) ([]ChangedFile, []FilePatch, error) {
	ops := unboundedWorktreeGitOps
	baseSha := ops.freshenBaseSha(wt)
	files, patches := ops.committedWorktreeDiff(wt, baseSha, ops.localBranchSha(wt.RepoDir, wt.Branch), false, true)
	return files, patches, nil
}

// finalizeWorktreeReport commits the work of an ending session (finalizeWorktree) and fills the
// worktree half of its finalize report from the checkout as finalization leaves it.
//
// Report capture failures separately from the branch snapshot. removeWorktree verifies capture
// independently before deleting the checkout.
func finalizeWorktreeReport(req *RunFinalizeRequest, sessionID string, wt *Worktree, status string) {
	req.Branch = wt.Branch
	var captureErr error
	req.ChangedFiles, req.ChangedDiff, captureErr = finalizeWorktree(wt, status == stCancelled)
	if worktreeState(wt.Path) == ValidWorktree {
		branch, branchErr := unboundedWorktreeGitOps.checkedOutBranch(wt)
		if branchErr == nil {
			req.WorktreeBranch = branch
			req.WorktreeDetached = branch == ""
		}
	}
	if captureErr != nil {
		logln("worktree finalization failed for", sessionID+":", captureErr)
		// Say it on the wire too. A log line on whichever machine happened to run this is not
		// somewhere anybody looks, and it is the only thing that distinguishes a session that
		// produced nothing from one whose entire output is still uncommitted in a checkout.
		req.CaptureError = clip(captureErr.Error(), 1000)
		if ie := asGitIdentityError(captureErr); ie != nil {
			req.CaptureErrorCode, req.CaptureErrorRoot = gitIdentityMissingCode, ie.Root
		}
	}
	// Pending files and saved detached commits both need further work to reach the branch.
	req.WorktreeDirty = worktreeIsDirty(wt) || (captureErr != nil && req.WorktreeDetached)
	// finalizeWorktree may heal a stale fork point while computing this snapshot.
	req.BaseSha = wt.baseSha()
	// Candidate merge targets for the ended session's "Merge to…" dropdown.
	req.MergeTargets = mergeTargetsForWT(wt)
	req.DefaultMergeTarget = defaultMergeTargetForWT(wt)
	// The tip the work ends on, the finalize commit included: what the control plane freezes as a
	// finished task's delivered commit (contract §10.5 O-L4). A park checkpoint is not part of it —
	// the next resume undoes it — so a cancelled run reports the commit under its checkpoint. It is
	// still reported: a run the control plane ends (a task its acceptance made DONE ends as
	// `task_done`, which the runner sees as a cancel) has no later report, and the last live one
	// may predate the run's own commits.
	if status != stCancelled || req.WorktreeDetached {
		req.BranchSha = effectiveBranchSha(wt)
	} else {
		req.BranchSha = tipUnderParkCheckpoint(wt)
	}
	if req.BaseSha != "" && req.BranchSha != "" {
		req.BranchCommits = branchCommitsBetween(wt.RepoDir, req.BaseSha, req.BranchSha)
	}
}

// tipUnderParkCheckpoint is the tip of the effective branch with this session's park checkpoint
// left out: its parent when the tip is that checkpoint, else the tip. Empty when either cannot be
// resolved, which leaves the tip the last live report gave.
func tipUnderParkCheckpoint(wt *Worktree) string {
	tip := effectiveBranchSha(wt)
	if tip == "" {
		return ""
	}
	msg, err := git(wt.RepoDir, "log", "-1", "--format=%B", tip)
	if err != nil {
		return ""
	}
	if !strings.Contains(msg, parkCheckpointTrailer+": "+wt.Session) || receivedMoveTip(wt.RepoDir, wt.Session) == tip {
		return tip
	}
	parent, err := git(wt.RepoDir, "rev-parse", "--verify", "--quiet", tip+"^")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(parent)
}

// uncommitParkCheckpoint undoes a park checkpoint (see parkCheckpointTrailer) at the start of a
// resumed session: if the worktree's HEAD is THIS session's checkpoint, soft-reset it so the
// snapshot returns to an uncommitted working tree and the agent continues where it left off, with
// no checkpoint commit left in the branch's history. A no-op when HEAD isn't our checkpoint —
// a fresh session, a permanent SUCCEEDED/FAILED end commit, or a branch merged/rebased since —
// so it's safe to call unconditionally before every isolated session start. --soft never touches
// the working tree or index, so the snapshot's content is preserved as a pending change.
func uncommitParkCheckpoint(wt *Worktree) {
	msg, err := git(wt.Path, "log", "-1", "--format=%B")
	if err != nil || !strings.Contains(msg, parkCheckpointTrailer+": "+wt.Session) {
		return
	}
	// A checkpoint received from another machine is the published branch tip.
	// Keep it in history, including across subsequent restarts of this runner.
	if received := receivedMoveTip(wt.RepoDir, wt.Session); received != "" && received == effectiveBranchSha(wt) {
		return
	}
	if _, err := git(wt.Path, "reset", "--soft", "HEAD~1"); err != nil {
		logln("park-checkpoint un-commit failed for", wt.Session+":", err)
		return
	}
	logln(fmt.Sprintf("session %s — undid park checkpoint (work restored to working tree)", wt.Session))
}

// gitEnv runs `git -C dir <args...>` with extra environment (e.g. GIT_INDEX_FILE).
func gitEnv(dir string, env []string, args ...string) (string, error) {
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	cmd.Env = env
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), gitFailure(err)
}

// gitEnvCtx is gitCtx with extra environment (e.g. GIT_INDEX_FILE).
func gitEnvCtx(ctx context.Context, dir string, env []string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-C", dir}, args...)...)
	// A probe that runs out of time is cut off with whatever git holds at that moment. `git
	// status` takes the checkout's index.lock whenever it can, to write back the stat data it
	// refreshed, and one cut off inside that window left an empty index.lock behind that refused
	// every add, commit and rebase in the checkout until somebody removed it by hand — under load
	// the heartbeat's budget ran out hundreds of times a day (2026-09-25). A probe only reads, so
	// it takes none of those optional locks.
	cmd.Env = append(env[:len(env):len(env)], "GIT_OPTIONAL_LOCKS=0")
	// And it is cut off with a signal git answers by removing the lock files it does hold (a
	// temporary index's, say) before it exits. Go's default is SIGKILL, which git never sees.
	cmd.Cancel = func() error { return interruptGit(cmd.Process) }
	// A clean/LFS filter may inherit Git's output pipe. Bound Wait even if that
	// descendant survives the direct Git process cancellation, and kill a git still
	// running this long after it was asked to stop.
	cmd.WaitDelay = 2 * time.Second
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), gitFailure(err)
}

// diffFiles returns the per-file change summary for the committed `git diff base..head`.
func diffFiles(dir, base, head string) []ChangedFile {
	return unboundedWorktreeGitOps.diffFiles(dir, base, head)
}

func (ops worktreeGitOps) diffFiles(dir, base, head string) []ChangedFile {
	rng := base + ".." + head
	numOut, err := ops.run(dir, "diff", "--numstat", rng)
	if err != nil {
		logln("worktree diff failed in", dir+":", err)
		return nil
	}
	statusOut, _ := ops.run(dir, "diff", "--name-status", rng)
	return parseNumstat(numOut, statusOut)
}

// A committed diff can also be read with the checkout detached or absent. Only read image
// previews from disk when the files there are the ones represented by the diff.
func (ops worktreeGitOps) committedWorktreeDiff(wt *Worktree, base, tip string, previews, withPatch bool) ([]ChangedFile, []FilePatch) {
	if base == "" || tip == "" || base == tip {
		return nil, nil
	}
	files := ops.diffFiles(wt.RepoDir, base, tip)
	if len(files) > maxChangedFiles {
		if withPatch {
			logln(fmt.Sprintf("committed diff for %s spans %d files — reporting the first %d, without patches",
				wt.Session, len(files), maxChangedFiles))
		}
		return files[:maxChangedFiles], nil
	}
	if !withPatch || len(files) == 0 {
		return files, nil
	}
	patchOut, _ := ops.run(wt.RepoDir, "diff", "--full-index", base+".."+tip)
	patches := buildFilePatches(files, splitPatch(patchOut))
	if previews {
		patches = withImagePreviews(wt.Path, files, patches)
	}
	return files, withoutSecretPatches(patches, wt.Session)
}

// liveDiff returns the per-file stat summary AND the per-file unified-diff patches of the
// worktree's CURRENT state (uncommitted + untracked) vs its base — for the turn-boundary
// reports (turn-complete/complete) that drive the on-demand file diffs.
func liveDiff(wt *Worktree) ([]ChangedFile, []FilePatch) {
	// At the end of a turn, while the values are known: a commit of this session holding one is recorded, so it is
	// refused a merge or push after the grant has gone too (secret_taint.go).
	recordWorktreeTaint(wt)
	return stagedLiveDiff(wt, true)
}

// liveDiffStat is the stats-only counterpart, for the heartbeat's SessionLiveState: it carries
// the changed-file summary for the mid-turn status bar every ~30s, so it deliberately skips the
// (heavier) per-file patch text that would bloat the heartbeat payload — the diff *patches*
// refresh at turn boundaries via liveDiff instead.
func liveDiffStat(wt *Worktree) []ChangedFile {
	return unboundedWorktreeGitOps.liveDiffStat(wt)
}

func (ops worktreeGitOps) liveDiffStat(wt *Worktree) []ChangedFile {
	files, _ := ops.stagedLiveDiff(wt, false)
	return files
}

// stagedLiveDiff stages the worktree's current state into a throwaway temp index and computes
// the per-file stat summary vs base; with withPatch it also captures the per-file unified-diff
// patches (capped). The temp index (GIT_INDEX_FILE) never touches the real index claude may be
// using, and .gitignore is respected so node_modules/build output don't show. The index is
// pre-seeded from HEAD so a tracked-but-ignored file isn't misreported as deleted while a file
// HEAD intentionally stopped tracking stays deleted even if an ignored local copy remains.
func stagedLiveDiff(wt *Worktree, withPatch bool) ([]ChangedFile, []FilePatch) {
	return unboundedWorktreeGitOps.stagedLiveDiff(wt, withPatch)
}

func (ops worktreeGitOps) stagedLiveDiff(wt *Worktree, withPatch bool) ([]ChangedFile, []FilePatch) {
	// A mid-session rebase moved the fork point — heal before basing the live diff on it.
	baseSha := ops.freshenBaseSha(wt)
	if wt == nil || baseSha == "" {
		return nil, nil
	}
	branch, err := ops.checkedOutBranch(wt)
	if err != nil {
		return nil, nil
	}
	if branch == "" {
		tip := ops.localBranchSha(wt.RepoDir, wt.Branch)
		return ops.committedWorktreeDiff(wt, baseSha, tip, false, withPatch)
	}
	tmp, err := os.CreateTemp("", "orbit-idx-*")
	if err != nil {
		return nil, nil
	}
	idx := tmp.Name()
	_ = tmp.Close()
	// Remove the empty file first: git rejects a 0-byte index ("index file smaller than
	// expected") — it creates a fresh index at this path instead.
	_ = os.Remove(idx)
	defer os.Remove(idx)
	env := append(os.Environ(), "GIT_INDEX_FILE="+idx)
	// Seed the temp index from HEAD first: a file HEAD still tracks but that also matches a
	// .gitignore rule (force-committed with `git add -f`) would otherwise be dropped by
	// `add -A` — which honors .gitignore for paths it sees as untracked — and reported as a
	// phantom deletion vs base. Conversely, a path removed from HEAD is deliberately absent
	// from this index, so an ignored copy left on disk cannot erase that committed deletion.
	// `add -A` then layers the worktree's real uncommitted changes on top of committed HEAD.
	//
	// HEAD is read over a copy of the checkout's own index rather than into an empty one. The
	// entries come out the same, but each one HEAD still matches keeps the stat data git cached
	// for it, so `add -A` re-hashes only what changed on disk. From an empty index it re-hashed
	// every tracked file: 1.5–14 s per call on Orbit's own 18k-file checkout under load
	// (2026-10-09), and a turn's completion — the session leaving Running after a Stop — waited
	// on it.
	add := []string{"add", "-A"}
	if ops.seedIndexFromCheckout(wt.Path, idx, env) {
		// --sparse in a sparse checkout (addAllArgs), over this index only: it keeps the skip-worktree mark of
		// every path the checkout leaves out, and one read fresh from HEAD has none, so there --sparse would
		// stage the deletion of each of them. Without it git leaves those paths alone, and a new file under one
		// makes the live diff fail rather than lie.
		add = ops.addAllArgs(wt.Path)
	} else {
		_ = os.Remove(idx)
		if _, err := ops.runEnv(wt.Path, env, "read-tree", "HEAD"); err != nil {
			return nil, nil
		}
	}
	if _, err := ops.addAllBesideEmptyRepos(wt.Path, env, add); err != nil {
		return nil, nil
	}
	// The live diff's patches leave this machine: a file holding an owner-request secret is not in them.
	unstageHeldSecrets(wt.Path, env, wt.Session)
	numOut, err := ops.runEnv(wt.Path, env, "diff", "--cached", "--numstat", baseSha)
	if err != nil {
		return nil, nil
	}
	statusOut, _ := ops.runEnv(wt.Path, env, "diff", "--cached", "--name-status", baseSha)
	files := parseNumstat(numOut, statusOut)
	if len(files) > maxChangedFiles {
		// A diff this wide is a moved base rather than this session's work: ship the list and
		// skip the patches with it, whose `git diff` is hundreds of MB of output. Said out loud
		// once per turn (the stats-only heartbeat callers run every 30s and stay quiet).
		if withPatch {
			logln(fmt.Sprintf("live diff for %s spans %d files — reporting the first %d, without patches",
				wt.Session, len(files), maxChangedFiles))
		}
		return files[:maxChangedFiles], nil
	}
	if !withPatch {
		return files, nil
	}
	// Same staged index → the full patch matches the numstat exactly. Best-effort: a patch
	// failure just leaves the file list without diffs, the status bar still works.
	patchOut, _ := ops.runEnv(wt.Path, env, "diff", "--cached", "--full-index", baseSha)
	// A patch that leaves this machine holds no owner-request secret (secret_wire.go).
	return files, withoutSecretPatches(withImagePreviews(wt.Path, files, buildFilePatches(files, splitPatch(patchOut))), wt.Session)
}

// seedIndexFromCheckout fills the temp index at idx with HEAD's tree, as `read-tree HEAD` into an
// empty index would, but starting from a copy of the checkout's own index: `read-tree -m` with one
// tree keeps the stat data of every entry whose content HEAD still has. The copy carries the
// original's mtime too. Git re-checks the content of an entry written in the same instant as the
// index ("racily clean") by comparing the two times, and a copy stamped now would trust an entry
// the real index still re-checks. False when it can't be done — no index yet, or unmerged entries
// mid-conflict, which `read-tree -m` refuses — and idx is then the caller's to discard.
func (ops worktreeGitOps) seedIndexFromCheckout(dir, idx string, env []string) bool {
	own, err := ops.run(dir, "rev-parse", "--git-path", "index")
	if err != nil || own == "" {
		return false
	}
	// Relative to dir in a main checkout; a linked worktree's lives under the repo's .git.
	if !filepath.IsAbs(own) {
		own = filepath.Join(dir, own)
	}
	if copyIndexFile(own, idx) != nil {
		return false
	}
	_, err = ops.runEnv(dir, env, "read-tree", "-m", "HEAD")
	return err == nil
}

// copyIndexFile copies a git index to dst, mtime included. The mtime is read from the open file,
// not the path: git replaces an index by renaming a new one over it, and the time has to be the
// one these bytes were written at.
func copyIndexFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		_ = out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Chtimes(dst, info.ModTime(), info.ModTime())
}

// worktreeIsDirty reports whether the worktree has uncommitted changes right now — tracked
// or untracked, respecting .gitignore (`git status --porcelain` non-empty). Drives the
// status bar's Commit-vs-Merge action. False for a nil/missing worktree.
func worktreeIsDirty(wt *Worktree) bool {
	return unboundedWorktreeGitOps.worktreeIsDirty(wt)
}

func (ops worktreeGitOps) worktreeIsDirty(wt *Worktree) bool {
	if wt == nil {
		return false
	}
	out, err := ops.run(wt.Path, "status", "--porcelain")
	return err == nil && out != ""
}

// parseNumstat zips `git diff --numstat` (+/-/path) with `git diff --name-status` (the
// status letter, keyed by the new path for renames) into ChangedFile rows.
func parseNumstat(numOut, statusOut string) []ChangedFile {
	statusBy := map[string]string{}
	for _, line := range strings.Split(statusOut, "\n") {
		// `--name-status` is tab-delimited: "<status>\t<path>" (rename/copy add a trailing
		// "\t<newpath>"). Split on tab, not whitespace, so filenames containing spaces aren't
		// truncated and mis-keyed — which silently dropped them to the default "M".
		f := strings.Split(line, "\t")
		if len(f) >= 2 && f[0] != "" {
			statusBy[f[len(f)-1]] = string(f[0][0])
		}
	}
	var out []ChangedFile
	for _, line := range strings.Split(numOut, "\n") {
		parts := strings.SplitN(line, "\t", 3)
		if len(parts) != 3 || parts[2] == "" {
			continue
		}
		st := statusBy[parts[2]]
		if st == "" {
			st = "M"
		}
		out = append(out, ChangedFile{
			Path:      parts[2],
			Additions: parseStatInt(parts[0]),
			Deletions: parseStatInt(parts[1]),
			Status:    st,
		})
	}
	return out
}

// parseStatInt parses a numstat count; "-" marks a binary file → -1.
func parseStatInt(s string) int {
	if s == "-" {
		return -1
	}
	n, _ := strconv.Atoi(s)
	return n
}

// Patch-size caps keep the per-turn upload (and the stored diff) bounded: a single file's
// unified diff over maxFilePatchBytes, or any file once the running total passes
// maxTotalPatchBytes, is reported as Truncated (no text) instead of shipped in full.
const (
	maxFilePatchBytes  = 64 * 1024
	maxTotalPatchBytes = 512 * 1024
	// maxChangedFiles bounds how many ENTRIES that upload may carry, which is the other half
	// of the same bound: the caps above limit the text, not the number of objects. The list is
	// a diff against the session's fork point, so it is the session's own work only while that
	// fork is near its tree — a worktree that merged a long-moved upstream reports every file
	// the upstream gained (39,501 on 2026-10-08, project tip × main, dominated by
	// docs/evidence/**). One object per file pushed turn-complete past the control plane's
	// 10MB JSON body limit, every completion was answered 413, the turn was never ACKed, and
	// the inbox lease re-delivered it every five minutes — a session that looped for hours,
	// billing turns, with its acceptance shell turn never queued.
	maxChangedFiles = 2000
)

// splitPatch breaks a combined `git diff` into per-file unified-diff segments, keyed by each
// file's new path (the `+++ b/…` header, falling back to the `diff --git …` line). Binary and
// pure-rename sections carry no hunks and simply map to their header text.
func splitPatch(full string) map[string]string {
	out := map[string]string{}
	if full == "" {
		return out
	}
	var path string
	var buf []string
	flush := func() {
		if path != "" {
			out[path] = strings.Join(buf, "\n")
		}
		path, buf = "", nil
	}
	for _, ln := range strings.Split(full, "\n") {
		if strings.HasPrefix(ln, "diff --git ") {
			flush()
			path = gitDiffNewPath(ln)
			buf = []string{ln}
			continue
		}
		if path == "" {
			continue
		}
		// The `+++ b/<path>` header is the authoritative new name (handles renames); skip it
		// for a deletion, whose +++ is /dev/null.
		if strings.HasPrefix(ln, "+++ b/") {
			path = ln[len("+++ b/"):]
		}
		buf = append(buf, ln)
	}
	flush()
	return out
}

// gitDiffNewPath pulls the new path out of a `diff --git a/<old> b/<new>` header.
func gitDiffNewPath(ln string) string {
	if i := strings.Index(ln, " b/"); i >= 0 {
		return ln[i+3:]
	}
	return ""
}

// buildFilePatches pairs each (non-binary) changed file with its unified-diff segment under
// the per-file and running-total size caps. A file whose diff is too large — or that pushes
// the total over the cap — is marked Truncated with no text; binary files are omitted (the
// web shows "binary" from the ChangedFile stat), apart from a picture's placeholder, which
// withImagePreviews adds after.
func buildFilePatches(files []ChangedFile, byPath map[string]string) []FilePatch {
	var out []FilePatch
	total := 0
	for _, f := range files {
		if f.Additions < 0 || f.Deletions < 0 {
			continue // binary — no text preview
		}
		p := byPath[f.Path]
		if p == "" {
			continue
		}
		if len(p) > maxFilePatchBytes || total+len(p) > maxTotalPatchBytes {
			out = append(out, FilePatch{Path: f.Path, Truncated: true})
			continue
		}
		out = append(out, FilePatch{Path: f.Path, Patch: p})
		total += len(p)
	}
	return out
}

// removeWorktree tears down the session's checkout (the branch is kept) and drops the base
// ref. Called from gcWorktrees, which has asked the control plane whether this one may go, and
// from dropEmptyPinnedBranch for a pinned run that ended with nothing of its own; finalization
// otherwise leaves every checkout standing. Under a storage budget, storage counts the
// checkout's bytes once it is gone (checkoutStorage.removing); nil counts nothing.
func removeWorktree(wt *Worktree, storage *checkoutStorage) {
	// The checkout is dropped on the belief that finalizeWorktree already put its contents on the
	// branch. Confirm that belief instead of acting on it: staging or committing can fail, and
	// `worktree remove --force` is then the step that destroys the session's only copy of its
	// work. A status we cannot read counts as unconfirmed for exactly the same reason.
	if !checkoutWorkIsCaptured(wt) || !checkoutHeadIsCaptured(wt) {
		logln("worktree remove refused for", wt.Session+": work is not captured; keeping the checkout", wt.Path)
		return
	}
	baseRef := ""
	if wt.Session != "" {
		baseRef = baseRefName(wt.Session)
	}
	if _, err := vacateWorktreeForDeletion(wt.Path, worktreeDeleteOptions{
		repoDir:           wt.RepoDir,
		baseRef:           baseRef,
		storage:           storage,
		teardownProcesses: true,
	}); err != nil {
		logln("worktree remove failed for", wt.Session+":", err)
	}
}

// checkoutWorkIsCaptured reports whether the checkout has no pending file changes:
// `git status --porcelain` ran and came back empty (.gitignore'd build output and the runner's
// own scratch never counted as work, and still don't). A checkout that is already gone has
// nothing left to lose and counts as captured. Anything else — pending changes, or a status that
// could not be read at all — does not.
func checkoutWorkIsCaptured(wt *Worktree) bool {
	if _, err := os.Stat(wt.Path); os.IsNotExist(err) {
		return true
	}
	out, err := git(wt.Path, "status", "--porcelain")
	return err == nil && out == ""
}

// A clean detached checkout can be reclaimed if its HEAD is reachable from a named ref, or is still the commit
// the runner checked out for it (its base ref): the session made no commit there. A Policy Gate's checkout is
// the second kind: its candidate commit is fetched through a ref that goes at once, so no named ref ever has it.
// A recovery checkout stays unless we can prove its HEAD reached the session branch.
func checkoutHeadIsCaptured(wt *Worktree) bool {
	if checkoutAbsent(wt.Path) {
		return true
	}
	branch, err := unboundedWorktreeGitOps.checkedOutBranch(wt)
	if err != nil {
		return false
	}
	if branch != "" {
		return true
	}
	if wt.Branch != "" && unboundedWorktreeGitOps.isAncestor(wt.Path, "HEAD", "refs/heads/"+wt.Branch) {
		return true
	}
	head, err := git(wt.Path, "rev-parse", "--verify", "HEAD")
	if err != nil {
		return false
	}
	ref, err := git(wt.Path, "for-each-ref", "--count=1", detachedRecoveryRef(wt.Session, head))
	if err != nil || ref != "" {
		return false
	}
	named, err := detachedHeadHasNamedRef(wt.Path, head)
	if err != nil {
		return false
	}
	if named {
		return true
	}
	// A read-only CANDIDATE_COMMIT checkout is detached at the pin stored in
	// refs/orbit-base/<session>. After candidate settlement deletes the holding
	// refs, that pin is no longer reachable from refs/heads, refs/remotes or
	// refs/tags, but HEAD still names the same commit as the session base and
	// no new work sits on the detached tip. A commit past that base stays
	// protected: HEAD would no longer equal the recorded pin.
	return detachedHeadMatchesSessionBase(wt, head)
}

// detachedHeadMatchesSessionBase reports whether HEAD is exactly the commit
// recorded in refs/orbit-base/<session>. Equality, not ancestry: a checkout
// that moved off the pin has work this session may still need.
func detachedHeadMatchesSessionBase(wt *Worktree, head string) bool {
	if wt == nil || wt.Session == "" || head == "" {
		return false
	}
	repo := wt.RepoDir
	if repo == "" {
		repo = wt.Path
	}
	base, err := git(repo, "rev-parse", "--verify", "--quiet", baseRefName(wt.Session))
	return err == nil && base != "" && strings.EqualFold(strings.TrimSpace(head), strings.TrimSpace(base))
}

// dropsEmptyBranch reports whether job is a run whose branch goes when it ends with nothing on it: a
// wiki chat, or a task's run pinned to a commit of its project's code. Not a run forked from a session:
// its pin is that session's snapshot, which can hold work no other branch has, and once the task is
// closed the ref that kept it goes too (fork_snapshot.go). Its branch is then all that names it.
func dropsEmptyBranch(job *ClaimedSession) bool {
	if isWikiChat(job) {
		return true
	}
	return job != nil && job.Source != nil && job.TaskID != "" && !isLandingReadOnlySession(job) &&
		job.Source.Kind != sourceKindSessionFork && job.Source.Kind != sourceKindCandidateCommit
}

// dropEmptyPinnedBranch removes a pinned run's checkout and deletes its branch when the run ends with
// nothing of its own on either (wiki contract chat.branch, design §5.2): most chats, and tasks that
// only read or check, make no commit, and each would otherwise leave an unmerged branch at the pinned
// commit, which reads as work somebody abandoned. It reports whether the branch was deleted.
//
// Only when there is provably nothing to lose, and anything short of that keeps everything:
//   - the run is one whose empty branch goes (dropsEmptyBranch) and its SOURCE is pinned to a full commit;
//   - its branch is exactly at that pin, so no commit of the run's own is on it — a dirty checkout
//     was committed by finalizeWorktree a moment ago, so its tip is past the pin and it stays;
//   - its checkout is absent, or present with HEAD on that branch and nothing uncommitted: an agent
//     that switched the checkout to a branch of its own, or detached it, keeps its checkout.
//
// The branch is deleted by compare-and-set against the pin, so a branch something moved meanwhile
// is never deleted. Nothing is lost for a run that comes back either: its pin is frozen (SR29), so
// setupSourceWorktree re-creates the same branch on the same commit at its next claim.
func dropEmptyPinnedBranch(job *ClaimedSession) bool {
	if !dropsEmptyBranch(job) || job.WT == nil {
		return false
	}
	wt, pin := job.WT, job.Source.BaseSha
	if job.Source.State != sourceStatePinned || !fullSha.MatchString(pin) || wt.Branch == "" || wt.RepoDir == "" {
		return false
	}
	branchRef := "refs/heads/" + wt.Branch
	if tip, err := git(wt.RepoDir, "rev-parse", "--verify", "--quiet", branchRef); err != nil || tip != pin {
		return false
	}
	if checkoutAbsent(wt.Path) {
		// Away already (leaveCheckoutAbsent): git may still list it, and its base ref is all that is left.
		_, _ = git(wt.RepoDir, "worktree", "prune")
		_, _ = git(wt.RepoDir, "update-ref", "-d", baseRefName(wt.Session))
	} else {
		if currentBranch(wt) != wt.Branch || !checkoutWorkIsCaptured(wt) {
			return false
		}
		// removeWorktree checks again that the work is captured, and drops the base ref with the checkout.
		// Not the sweep's removal, so nothing counts its bytes (nil): under a storage budget the volume's
		// next measurement reads them, and until then the sweep only judges the volume a little fuller.
		removeWorktree(wt, nil)
		if !checkoutAbsent(wt.Path) {
			logln(fmt.Sprintf("session %s — checkout %s could not be removed; keeping its branch %s", wt.Session, wt.Path, wt.Branch))
			return false
		}
	}
	if _, err := git(wt.RepoDir, "update-ref", "-d", branchRef, pin); err != nil {
		logln(fmt.Sprintf("session %s — branch %s was not deleted: %v", wt.Session, wt.Branch, err))
		return false
	}
	_, _ = git(wt.RepoDir, "update-ref", "-d", absentRefName(wt.Session))
	logln(fmt.Sprintf("session %s — ended with nothing past its pinned %s: removed its checkout and branch %s",
		wt.Session, shortSha(pin), wt.Branch))
	return true
}

// rebaseScratchPrefix names the staging worktree rebaseFastForward puts beside the session
// checkouts. It is not a session checkout, and gcWorktrees skips it by this prefix: the sweep runs
// while merges do, and reclaiming one mid-rebase would delete the working tree a merge is
// replaying into and kill the git process doing it. Nothing else collects it either — one scratch
// serves a repository and is kept (see restageRebaseScratch), so there is no leftover to reclaim.
const rebaseScratchPrefix = "_rebase-"

// mergeLock serializes merges so two "merge to main" requests can't race on the same repo's
// working tree / main ref.
var mergeLock sync.Mutex

// mergeOutcome is what mergeToMain reports: "merged" advanced main (MergedSha = new HEAD and
// SourceSha = the immutable source tip that was replayed), "conflict" means the merge was aborted
// cleanly, "error" means a precondition failed. Message carries git's output / the failed
// precondition for the UI.
type mergeOutcome struct {
	Recovery  *MergeRecovery
	Status    string
	MergedSha string
	SourceSha string
	Message   string
	// What the control plane's merge RECEIPT (§13.7) needs in order to be re-checkable later: the
	// branch this advanced, the tip it had before, the base the source was replayed onto, and the
	// paths git refused on. Empty on the precondition failures that return before a target is even
	// resolved — the receipt then names what it knows rather than guessing.
	TargetBranch    string
	TargetShaBefore string
	RebaseBase      string
	Conflicts       []string
	// `[K6]` §7: the target already contained the frozen source, so this merge did nothing and
	// moved nothing. Reported alongside Status "merged" rather than as a status of its own, so an
	// older control plane — which validates that field against a closed set — still records the
	// landing instead of rejecting the report and leaving the runner retrying forever. A control
	// plane that knows the flag records §13.7 MR2's `ALREADY_MERGED`, which exists to keep "the
	// target moved" and "it was already there" different facts.
	AlreadyMerged bool
	// With Status "pull_request" (docs/design/protected-branch-landing.md §4.6): the commit the landing
	// branch holds after the push, and GitHub's words for the refused target push.
	PushedSha   string
	PushRefusal string
	// The command's landVia, echoed on "merged" and "pull_request" (mergeToMain), and with "merged" after a Push as
	// me push GitHub took (§5.2): PushedAs "OWNER" and the rules GitHub said it bypassed.
	LandVia       string
	PushedAs      string
	BypassedRules []string
	// Code and Root: GIT_IDENTITY_MISSING and the repository git has no name or email for, on an
	// "error" refused before anything was written.
	Code string
	Root string
}

// identityMergeOutcome is the "error" a merge that git has no identity for reports.
func identityMergeOutcome(ie *gitIdentityError) mergeOutcome {
	return mergeOutcome{Status: "error", Message: ie.Error(), Code: gitIdentityMissingCode, Root: ie.Root}
}

// mergeLanding is a merge's pull-request fallback (docs/design/protected-branch-landing.md §4.6): how the control
// plane said this merge reaches its target, the landing branch the replayed tip goes to when GitHub refuses the target
// because of its rules, what Orbit last pushed there, and whether the session's pull request is already open. The
// zero value is a merge with no fallback, which pushes the target as it always did.
type mergeLanding struct {
	landVia  string
	ref      string
	expected string
	open     bool
	// The merge operation this runner holds, which a Push as me request for the owner's token names (§5.2).
	sessionID   string
	operationID string
	leaseOwner  string
}

func mergeLandingOf(req MergeCommand) mergeLanding {
	return mergeLanding{
		landVia: req.LandVia, ref: req.LandingRef, expected: req.LandingRefSha, open: req.PullRequestOpen,
		sessionID: req.SessionID, operationID: req.OperationID, leaseOwner: req.LeaseOwner,
	}
}

// viaPullRequest reports whether a refused target push falls back to the landing branch.
func (l mergeLanding) viaPullRequest() bool {
	return landsThroughPullRequest(l.landVia, l.ref, false)
}

// pushesAsOwner reports whether this merge's target push carries the owner's own GitHub token (Push as me, §5.2).
func (l mergeLanding) pushesAsOwner() bool {
	return pushesAsOwner(l.landVia, l.viaPullRequest(), l.open)
}

// ownerCredential asks for the owner's token for this merge's target push, naming the merge operation. A refusal
// answers the sentence the landing branch's pull request says instead of GitHub's words.
func (l mergeLanding) ownerCredential(tmp string) (*orbitGitCredential, string) {
	credential, err := askOwnerGitCredential(tmp, "origin", RunnerGitCredentialRequest{
		SessionID: l.sessionID, MergeOperationID: l.operationID, LeaseOwner: l.leaseOwner,
	})
	if err != nil {
		logln("merge of session", l.sessionID, "could not have the owner's GitHub token for its push; pushing its landing branch:", err)
		return nil, pushAsMeUnavailablePrefix + err.Error()
	}
	return credential, ""
}

// toLandingBranch pushes the replayed tip in the staging checkout tmp to the landing branch and answers
// "pull_request" (§4.6 step 2). The local target and the root checkout are left where they are: the target on origin
// did not move, and this machine's copy of it catches up at its next fetch.
func (l mergeLanding) toLandingBranch(tmp, source, sourceSha, base, refusal string) mergeOutcome {
	tip, err := git(tmp, "rev-parse", "HEAD")
	if err != nil || tip == "" {
		return mergeOutcome{Status: "error", SourceSha: sourceSha, Message: clip(fmt.Sprintf("could not read the rebased result of %s: %s", source, gitStderr(err)), 1000)}
	}
	tree, err := git(tmp, "rev-parse", "HEAD^{tree}")
	if err != nil || tree == "" {
		return mergeOutcome{Status: "error", SourceSha: sourceSha, Message: clip(fmt.Sprintf("could not read the rebased tree of %s: %s", source, gitStderr(err)), 1000)}
	}
	pushed, err := landingBranchPush{
		dir: tmp, remote: "origin", landingRef: l.ref,
		tested: tip, treeSha: tree, baseSha: base, expected: l.expected, reuse: l.open,
	}.run()
	if err != nil {
		message := "could not push the landing branch " + strings.TrimPrefix(l.ref, "refs/heads/") + ": " + gitStderr(err)
		if refusal != "" {
			message = "GitHub refused the push to the target (" + refusal + "), and " + message
		}
		return mergeOutcome{Status: "error", SourceSha: sourceSha, Message: clip(message, 1000)}
	}
	logln(fmt.Sprintf("pushed %s to %s for session %s's pull request", shortSha(pushed), strings.TrimPrefix(l.ref, "refs/heads/"), source))
	return mergeOutcome{Status: "pull_request", SourceSha: sourceSha, PushedSha: pushed, PushRefusal: refusal, RebaseBase: base}
}

// mergeToMain brings a session's branch into a target branch on the runner's local repo by
// REBASING the branch onto the target and fast-forwarding — so the result is a linear history
// with no merge commit. The target is req.TargetBranch (the branch the user picked from the
// status bar's dropdown), or auto-detected (main, else master) when empty.
//
// Before rebasing, the local target is brought up to date with origin/<target> (fetch +
// fast-forward) when an 'origin' remote tracks it. Agents and "Resolve in session" reconcile
// against origin/<target>, so a local target that lagged upstream would otherwise replay the
// branch onto a stale base and conflict on lines already resolved upstream — a phantom conflict
// no in-session resolve can clear. A target that has DIVERGED from origin (local-only commits) is
// reported as an "error" to reconcile manually, rather than silently merged onto the wrong base.
// Repos with no 'origin' (e.g. an auto-init'd workDir) skip this and behave exactly as before.
//
// The branch's commits are replayed in the repository's staging worktree, which holds a detached
// copy of them, so the session's own branch is never rewritten (a resumable session keeps its
// original commits). The target is then
// advanced to the rebased result, two paths, both conservative:
//   - target is the repo root's current checkout (the usual case for main — isolated sessions
//     run in their own worktrees, so the root sits on main between runs): fast-forward in place,
//     guarding a clean tree so we never clobber unrelated work.
//   - otherwise (a release/develop branch, or main when the root is on something else): the
//     target isn't checked out anywhere, so move its ref directly. Fails cleanly if the target
//     is checked out in another worktree.
//
// A rebase conflict returns a "conflict" outcome (aborted cleanly); any precondition failure
// returns "error" with an actionable message; the UI keeps a copyable `git merge` fallback. The
// session branch is never rewritten or deleted. Serialized by mergeLock so concurrent merges
// don't race on the repo.
func mergeToMain(req MergeCommand) (res mergeOutcome) {
	// The command's landVia, echoed on every answer that landed or went to the landing branch (§5.4).
	defer func() {
		if res.Status == "merged" || res.Status == "pull_request" {
			res.LandVia = req.LandVia
		}
	}()
	mergeLock.Lock()
	defer mergeLock.Unlock()
	// And the checkout's own lock, which the main checkout actions (move, commit, push, Save & clean)
	// take: a merge fast-forwards this very tree (main_checkout_lock.go).
	defer lockMainCheckout(req.WorkDir)()
	if req.RecoveryAction != "" {
		return recoverMerge(req)
	}

	repoRoot, err := gitPathOut(git(expandTilde(req.WorkDir), "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		return mergeOutcome{Status: "error", Message: "workDir is not a git repository"}
	}
	// Resolve the merge target: the branch the user picked, else auto-detect main → master.
	target := strings.TrimSpace(req.TargetBranch)
	if target == "" {
		if target = defaultMergeTarget(repoRoot); target == "" {
			return mergeOutcome{Status: "error", Message: "no main or master branch in this repo"}
		}
	}
	if !branchExists(repoRoot, req.Branch) {
		return mergeOutcome{Status: "error", Message: fmt.Sprintf("branch %q not found", req.Branch)}
	}
	if req.Branch == target {
		return mergeOutcome{Status: "error", Message: fmt.Sprintf("can't merge %q into itself", target)}
	}
	// Freeze the exact source version this request will merge. The session worktree may keep
	// committing while the merge runs; staging the temp branch from this SHA makes SourceSha an
	// honest receipt for the content that landed, rather than a moving branch name sampled later.
	sourceSha, err := git(repoRoot, "rev-parse", "--verify", "refs/heads/"+req.Branch)
	if err != nil || sourceSha == "" {
		return mergeOutcome{Status: "error", Message: fmt.Sprintf("could not resolve branch %q", req.Branch)}
	}
	// A merge that waited its turn goes in with the commit it was queued with (merge_pinned.go). Everything below
	// reads sourceSha alone, so the commits after it are neither merged nor touched.
	if req.PinnedSourceSha != "" {
		pinned, refusal := pinnedMergeSource(repoRoot, req.Branch, sourceSha, req.PinnedSourceSha)
		if refusal != "" {
			return mergeOutcome{Status: "error", SourceSha: sourceSha, TargetBranch: target, Message: refusal}
		}
		sourceSha = pinned
	}
	if !branchExists(repoRoot, target) {
		if out := ensureMergeTarget(repoRoot, target, req.CreateTarget); out != nil {
			out.SourceSha, out.TargetBranch = sourceSha, target
			return *out
		}
	}
	// What this merge would publish holds no owner-request secret (secret_wire.go).
	// Excluded is only what the destination already has: origin's target when origin tracks it, since the merge may
	// be pushed there with whatever the local target holds that origin does not; the local target otherwise.
	destination := "refs/heads/" + target
	if _, err := git(repoRoot, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+target); err == nil {
		destination = "refs/remotes/origin/" + target
	}
	if refusal := secretPushRefusalOf(repoRoot, []string{sourceSha, "refs/heads/" + target}, destination); refusal != "" {
		return mergeOutcome{Status: "error", Message: refusal}
	}

	// `[K6]` §7, asked before anything is decided about how to advance the target: is the source
	// ALREADY in it?
	//
	// The incident this guard was written after had the source branch and `main` pointing at the
	// SAME commit. The only guard in this path compared the two branch NAMES, which differed, so it
	// did not fire — and the merge went on to replay twenty-two commits from a base the control
	// plane had recorded days earlier onto a target that already contained every one of them. Every
	// conflict it reported was between a commit and itself, and no amount of resolving them could
	// help, because the resolution was already merged.
	//
	// Object names, never branch names: a name is a value that moves, and the question is about two
	// specific commits. Asked twice, and both are load-bearing — here, so a target that already has
	// the work costs no network call and no repository write at all; and again after the origin
	// reconcile below, which is the case where the work landed upstream and this machine has only
	// just learned it.
	if tip, _ := git(repoRoot, "rev-parse", "--verify", "refs/heads/"+target); targetContainsSource(repoRoot, sourceSha, tip) {
		// A local-only landing is not evidence that origin accepted these commits. Keep the
		// no-replay guard, but expose the unpublished target content for explicit review.
		if originTracks(repoRoot, target) {
			r := &MergeRecovery{TargetBranch: target, RepoRoot: repoRoot, SourceSha: sourceSha, LocalSha: tip}
			remote, err := recoveryRemoteTip(repoRoot, target)
			if err != nil {
				out := recoveryError(r, "FETCH_FAILED", "could not verify whether the local landing reached origin/"+target+": "+gitStderr(err))
				return out
			}
			if !targetContainsSource(repoRoot, sourceSha, remote) {
				r.RemoteSha = remote
				// Origin may still carry every one of these commits as a copy, and then the
				// local target's extra commits are no part of this session's merge.
				anchor := replayAnchor(repoRoot, req.SessionID, sourceSha, req.BaseSha)
				if landing := landedCommits(repoRoot, anchor, sourceSha, remote); landing.All {
					return alreadyLandedOutcome(repoRoot, r, landing.Landed)
				}
				code := "TARGET_DIVERGED"
				if targetContainsSource(repoRoot, remote, tip) {
					code = "TARGET_AHEAD"
				}
				return recoveryError(r, code, "the source is only in local "+target+"; review its unpublished commits before pushing to origin")
			}
		}
		return alreadyMergedOutcome(req.SessionID, target, sourceSha, tip)
	}

	// The merge gate's tip half (§7 CP3 `BRANCH_TIP_MISMATCH`), decided here because this is the
	// only party that can see the tip. The control plane names the commit its checkpoint verified;
	// a branch that has moved past it is carrying commits no test evidence covers, and merging
	// those is the whole shape §7 exists to refuse. Asked AFTER the question above, because a
	// target that already contains the work has nothing to gate.
	if req.RequiredSourceSha != "" && !strings.EqualFold(strings.TrimSpace(req.RequiredSourceSha), sourceSha) {
		return mergeOutcome{Status: "error", SourceSha: sourceSha, TargetBranch: target, Message: fmt.Sprintf(
			"BRANCH_TIP_MISMATCH: %s is at %s but the verified checkpoint is %s — the commits after it carry no test evidence",
			req.Branch, shortSha(sourceSha), shortSha(req.RequiredSourceSha))}
	}
	// The replay below commits as the user (the original authors kept): with no identity for git, refuse
	// before the network, the scratch or a ref is touched.
	if ie := asGitIdentityError(requireGitIdentity(repoRoot)); ie != nil {
		out := identityMergeOutcome(ie)
		out.SourceSha, out.TargetBranch = sourceSha, target
		return out
	}

	// Decide how we'll advance the target after the rebase. If the repo root has the target checked
	// out (usual for main), we fast-forward it in place. Otherwise the target must not be checked
	// out in any worktree, so we can move its ref directly.
	//
	// A merely *dirty* root is deliberately NOT a precondition failure: `git merge --ff-only`
	// refuses precisely when the fast-forward would overwrite a locally-modified file and lets
	// unrelated edits through untouched, so a blanket "anything uncommitted" gate only converted one
	// stray file in the machine's shared checkout into a total merge outage for every session on it.
	// A half-finished merge/rebase is different — nothing can fast-forward into that checkout until
	// it's resolved — and git only says so after we've rebased and pushed, in wording that reads as
	// this branch's fault. Name it up front instead, before touching the network.
	ffAtRoot := false
	if cur, _ := git(repoRoot, "rev-parse", "--abbrev-ref", "HEAD"); cur == target {
		ffAtRoot = true
		if st := inspectRepoRoot(repoRoot); st.Blocked() {
			return mergeOutcome{Status: "error", Message: st.BlockedMessage(target)}
		}
	} else if branchWorktree(repoRoot, target) != "" {
		return mergeOutcome{Status: "error", Message: fmt.Sprintf("%q is checked out in another worktree — merge it there or pick another branch", target)}
	}

	// Bring the local target up to date with origin before rebasing onto it (see the function
	// comment): a target that lagged origin/<target> would replay the branch onto a stale base and
	// conflict on lines already reconciled upstream.
	//
	// Between the fetch and that reconcile: did this session's commits already reach origin under
	// other names? The 2026-10-11 incident: a merged session's branch was rewritten, its commits
	// were on origin/main as the rebase copies Orbit had pushed, and main had built on them — so
	// replaying them conflicted with themselves. Asked before the reconcile because a target
	// that already has everything has nothing to synchronize for: no branch moves, and a local
	// target's unpushed commits — diverged or ahead — are not this session's to push. Only a fetch
	// that answered is trusted for it, and a source origin contains as itself is left to the
	// already-merged answer below. Partly landed, the replay leaves the landed commits out.
	anchor := replayAnchor(repoRoot, req.SessionID, sourceSha, req.BaseSha)
	var landed map[string]bool
	hasOrigin, fetched := fetchOriginTarget(repoRoot, target)
	if fetched && originTracks(repoRoot, target) {
		remote, _ := git(repoRoot, "rev-parse", "refs/remotes/origin/"+target)
		if !targetContainsSource(repoRoot, sourceSha, remote) {
			landing := landedCommits(repoRoot, anchor, sourceSha, remote)
			if landing.All {
				local, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
				return alreadyLandedOutcome(repoRoot, &MergeRecovery{TargetBranch: target, RepoRoot: repoRoot,
					SourceSha: sourceSha, LocalSha: local, RemoteSha: remote}, landing.Landed)
			}
			landed = landing.Skip
		}
	}
	if hasOrigin {
		if out := reconcileFetchedTarget(repoRoot, target); out != nil {
			out.SourceSha, out.TargetBranch = sourceSha, target
			if out.Recovery != nil {
				out.Recovery.SourceSha = sourceSha
			}
			return *out
		}
	}
	if originTracks(repoRoot, target) {
		local, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
		remote, _ := git(repoRoot, "rev-parse", "refs/remotes/origin/"+target)
		if local != remote && targetContainsSource(repoRoot, remote, local) {
			return mergeOutcome{Status: "error", SourceSha: sourceSha, TargetBranch: target,
				Message:  "local " + target + " has additional commits — review them before pushing the merge",
				Recovery: &MergeRecovery{Code: "TARGET_AHEAD", TargetBranch: target, RepoRoot: repoRoot, SourceSha: sourceSha, LocalSha: local, RemoteSha: remote}}
		}
	}

	// The target tip the replay is computed against, read AFTER the origin reconcile above so it
	// is the base the rebase actually used rather than the one this process started with.
	targetBefore, _ := git(repoRoot, "rev-parse", "--verify", "refs/heads/"+target)

	// The same question again, now that the local target has caught up with origin. This is the
	// shape the incident actually took: the work had been pushed to origin/main by another route,
	// and this machine's checkout only learned it during the reconcile a moment ago.
	if targetContainsSource(repoRoot, sourceSha, targetBefore) {
		return alreadyMergedOutcome(req.SessionID, target, sourceSha, targetBefore)
	}

	out := rebaseFastForward(repoRoot, req.Branch, sourceSha, target, req.SessionID, ffAtRoot, anchor, landed, mergeLandingOf(req))
	out.TargetBranch = target
	out.TargetShaBefore = targetBefore
	// The base the source was replayed ONTO. For this merge that is the target tip: the rebase puts
	// the target underneath, which is what makes the fast-forward afterwards a fast-forward.
	if out.RebaseBase == "" {
		out.RebaseBase = targetBefore
	}
	return out
}

// ensureMergeTarget gives a merge the local target branch it lacks: origin's branch of that name when
// there is one, else — only when create says the owner asked for it — a new branch at main (else
// master). A branch created from origin's main is pushed first, so origin tracks it and the merge
// lands there like any other. It stays when the merge then conflicts: that is what "Resolve in
// session" rebases onto. Returns nil once the branch exists, else the error to report.
func ensureMergeTarget(repoRoot, target string, create bool) *mergeOutcome {
	fail := func(format string, args ...any) *mergeOutcome {
		return &mergeOutcome{Status: "error", Message: clip(fmt.Sprintf(format, args...), 1000)}
	}
	if _, err := git(repoRoot, "check-ref-format", "--branch", target); err != nil || strings.HasPrefix(target, "orbit/") {
		return fail("%q can't be used as a target branch name", target)
	}
	_, err := git(repoRoot, "remote", "get-url", "origin")
	hasOrigin := err == nil
	if hasOrigin {
		// Asked of origin itself: a leftover refs/remotes/origin/<target> may name a deleted branch.
		found, err := networkGit(repoRoot, networkGitTimeout, "ls-remote", "origin", "refs/heads/"+target)
		if err != nil {
			return fail("target branch %q is not in this checkout, and origin could not be checked for it: %s", target, gitStderr(err))
		}
		if strings.TrimSpace(found) != "" {
			tip, err := recoveryRemoteTip(repoRoot, target)
			if err == nil {
				_, err = git(repoRoot, "branch", "--no-track", target, tip)
			}
			if err != nil {
				return fail("could not fetch target branch %q from origin: %s", target, gitStderr(err))
			}
			return nil
		}
	}
	if !create {
		return fail("target branch %q not found", target)
	}
	if ie := asGitIdentityError(requireGitIdentity(repoRoot)); ie != nil {
		out := identityMergeOutcome(ie)
		return &out
	}
	base, publish := "", false
	for _, name := range []string{"main", "master"} {
		if hasOrigin {
			if tip, err := recoveryRemoteTip(repoRoot, name); err == nil {
				base, publish = tip, true
				break
			}
		}
		if tip, err := git(repoRoot, "rev-parse", "--verify", "--quiet", "refs/heads/"+name); err == nil {
			base = tip
			break
		}
	}
	if base == "" {
		return fail("could not create target branch %q: no main or master branch in this repo", target)
	}
	if _, err := git(repoRoot, "branch", "--no-track", target, base); err != nil {
		return fail("could not create target branch %q: %s", target, gitStderr(err))
	}
	if publish {
		if _, err := networkGit(repoRoot, networkGitTimeout, "push", "origin", base+":refs/heads/"+target); err != nil {
			_, _ = git(repoRoot, "update-ref", "-d", "refs/heads/"+target, base)
			return fail("could not create target branch %q on origin: %s", target, gitStderr(err))
		}
	}
	logln(fmt.Sprintf("created merge target %s at %s", target, shortSha(base)))
	return nil
}

// targetContainsSource answers "is this source already in that target" for two specific object
// names. Equality first, then ancestry — `git merge-base --is-ancestor X Y` already answers true
// when X == Y, but spelling equality out keeps the cheapest and commonest case free of a subprocess
// and makes the two answers the receipt distinguishes visible in the code that produces them.
//
// Conservative on every error: an unknown answer is "not contained", which routes to the ordinary
// merge rather than to a claim that the work is already safe.
func targetContainsSource(repoRoot, sourceSha, targetSha string) bool {
	sourceSha = strings.TrimSpace(sourceSha)
	targetSha = strings.TrimSpace(targetSha)
	if sourceSha == "" || targetSha == "" {
		return false
	}
	if strings.EqualFold(sourceSha, targetSha) {
		return true
	}
	_, err := git(repoRoot, "merge-base", "--is-ancestor", sourceSha, targetSha)
	return err == nil
}

// alreadyMergedOutcome is the receipt for a merge that had nothing to do.
//
// `TargetShaBefore == MergedSha` is the mechanical proof that no target moved, and `RebaseBase`
// stays empty, which the control plane reads as `NOT_REBASED`. Nothing here touches the repository:
// no temp worktree, no `reset --hard`, no rebase, no push. That is the entire point — the previous
// behaviour did all four before discovering it had nothing to merge.
func alreadyMergedOutcome(sessionID, target, sourceSha, targetSha string) mergeOutcome {
	logln(fmt.Sprintf("%s already contains %s for session %s — nothing to merge",
		target, shortSha(sourceSha), sessionID))
	return mergeOutcome{
		Status:          "merged",
		AlreadyMerged:   true,
		MergedSha:       targetSha,
		SourceSha:       sourceSha,
		TargetBranch:    target,
		TargetShaBefore: targetSha,
	}
}

// replayAnchor picks the commit the merge replays FROM: the session's fork point, so only the
// session's own commits land on the target. Without one, `git rebase <target>` replays everything
// in `<target>..<branch>` — for a branch forked from main and merged into a different target (a
// develop/release branch), that silently carries main's commits into it too.
//
// The fork point comes from the local base ref while the session's checkout is alive, else from
// the control plane's record (MergeCommand.BaseSha, reported at /complete). Returns "" — replay
// everything, exactly as before — unless the anchor can be *proven* usable here: a commit this
// repo has, on the source branch's own history, with work after it. An anchor wrong in the other
// direction (too new, sitting on top of session commits) would silently drop work from the merge,
// so anything unproven takes the conservative path instead.
func replayAnchor(repoRoot, sessionID, sourceSha, serverBase string) string {
	candidates := make([]string, 0, 2)
	if local, err := git(repoRoot, "rev-parse", "--verify", "--quiet", baseRefName(sessionID)); err == nil && local != "" {
		candidates = append(candidates, local)
	}
	if serverBase = strings.TrimSpace(serverBase); serverBase != "" {
		candidates = append(candidates, serverBase)
	}
	for _, candidate := range candidates {
		sha, err := git(repoRoot, "rev-parse", "--verify", "--quiet", candidate+"^{commit}")
		if err != nil || sha == "" {
			continue // not a commit this repo has (a foreign sha, a pruned object)
		}
		if _, err := git(repoRoot, "merge-base", "--is-ancestor", sha, sourceSha); err != nil {
			continue // not on this branch's history — it can't be where it forked
		}
		// Nothing after the fork means the anchor is the tip: replaying from it would merge an
		// empty range. Let the unanchored path handle it (and report "already merged" as before).
		if n, err := git(repoRoot, "rev-list", "--count", sha+".."+sourceSha); err != nil || n == "0" {
			continue
		}
		return sha
	}
	return ""
}

// rebaseScratchDir is the one staging worktree a repository's merges share:
// `<worktrees>/_rebase-scratch-<repo name>-<digest>`. The repository's name is in the path for
// whoever reads `git worktree list`; the digest of its root keeps two checkouts that share a
// directory name apart.
func rebaseScratchDir(repoRoot string) string {
	// One name however the root is spelled: git prints it resolved, a caller may hold a short (8.3) or linked spelling.
	if resolved, err := filepath.EvalSymlinks(repoRoot); err == nil {
		repoRoot = resolved
	}
	sum := sha256.Sum256([]byte(repoRoot))
	return filepath.Join(worktreesDir(), rebaseScratchPrefix+"scratch-"+filepath.Base(filepath.Clean(repoRoot))+"-"+hex.EncodeToString(sum[:3]))
}

// worktreeRegistered reports whether dir is one of repoRoot's registered worktrees AND is still on
// disk. A registration whose directory was removed behind git's back answers false — the caller
// rebuilds both rather than trusting half of it.
func worktreeRegistered(repoRoot, dir string) bool {
	if _, err := os.Stat(dir); err != nil {
		return false
	}
	out, err := git(repoRoot, "worktree", "list", "--porcelain")
	if err != nil {
		return false
	}
	want := filepath.Clean(dir)
	// git lists the resolved path; dir may be spelled otherwise (a short 8.3 or linked parent).
	resolved := want
	if r, err := filepath.EvalSymlinks(dir); err == nil {
		resolved = r
	}
	for _, line := range strings.Split(out, "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			if p := filepath.Clean(p); p == want || p == resolved {
				return true
			}
		}
	}
	return false
}

// scratchMidOperation reports whether the staging worktree has a replay in progress — the state a
// killed runner process leaves behind, which `git rebase` would refuse to start from.
func scratchMidOperation(tmp string) bool {
	return gitPathExists(tmp, "rebase-merge") || gitPathExists(tmp, "rebase-apply")
}

// restageRebaseScratch prepares the staging worktree at sourceSha and returns its path: a detached
// checkout of that commit, with no half-finished replay and no stray file in it, ready for the
// rebase rebaseFastForward is about to run.
//
// One scratch serves a repository and is reused; every later merge restages it, which costs only
// the files that differ. A full checkout per merge was ~4s of a ~12s merge on the 28k-file
// checkout this was measured on — the largest single cost of pressing Merge, and one the replay
// never had to pay: a rebase needs the tree to exist, not to be freshly written. Detached, never a
// branch, so nothing here can be mistaken for the source branch — the replay must not move it.
//
// A scratch git cannot reuse — a killed process's half-finished replay, a directory removed behind
// git's back, a registration pruned — is rebuilt from nothing rather than repaired: every merge
// starts from a state it can verify rather than from the one a previous merge left behind.
func restageRebaseScratch(repoRoot, sourceSha string) (string, error) {
	tmp := rebaseScratchDir(repoRoot)
	recreate := func() error {
		_, _ = git(repoRoot, "worktree", "remove", "--force", tmp)
		_ = os.RemoveAll(tmp)
		_, _ = git(repoRoot, "worktree", "prune")
		_, err := git(repoRoot, "worktree", "add", "--detach", tmp, sourceSha)
		return err
	}
	if !worktreeRegistered(repoRoot, tmp) {
		return tmp, recreate()
	}
	if scratchMidOperation(tmp) {
		_, _ = git(tmp, "rebase", "--abort")
	}
	if scratchMidOperation(tmp) {
		// Even the abort could not clear it: rebuild rather than hand `git rebase` a broken state.
		return tmp, recreate()
	}
	if _, err := git(tmp, "reset", "--hard", sourceSha); err != nil {
		return tmp, recreate()
	}
	// Files the commit just abandoned: the reset removes what the previous replay tracked, and this
	// takes out anything it left untracked (a conflicted attempt's strays included).
	_, _ = git(tmp, "clean", "-ffdxq")
	return tmp, nil
}

// rebaseFastForward replays source's commits onto target and advances target to the result by
// fast-forward, yielding a linear history with no merge commit. The replay runs in a staging
// worktree holding a detached copy of source (see restageRebaseScratch), so the session's own
// branch is left intact even if it's checked out. ffAtRoot picks how target is advanced: in place
// at the repo root (merge --ff-only) when it's the root checkout, else by moving its ref (branch
// -f) when it's checked out nowhere — both strict fast-forwards, since the rebase put target
// underneath. On a rebase conflict it aborts and reports "conflict". Rewritten commits keep their
// original authors and use the user's git committer identity.
//
// `onto` (see replayAnchor) bounds what gets replayed: given the session's fork point, only its
// own commits move, rather than everything the branch carries ahead of the target. Empty replays
// `<target>..<source>`, the original behavior. The two are equivalent whenever the fork point is
// already in the target — the usual fork-from-main, merge-to-main case — and differ only where the
// branch sits on commits the target doesn't have. `landed` are commits origin/<target> already
// carries as copies (see landedCommits); the replay leaves them out (see replaySource).
//
// When origin tracks target, it pushes the rebased result to origin/<target> BEFORE advancing the
// local branch, so the local target only ever moves to what origin already accepted — local merges
// can't pile up unpushed and silently diverge from origin. A concurrent push that beats ours is
// rejected (non-fast-forward); we re-sync to the new origin tip and replay, up to mergePushAttempts.
func rebaseFastForward(repoRoot, source, sourceSha, target, sessionID string, ffAtRoot bool, onto string, landed map[string]bool, landing mergeLanding) mergeOutcome {
	// Staged once per repository and kept: the scratch is NOT removed afterwards, because the next
	// merge restages it and paying a full checkout of the repository again is what pressing Merge
	// mostly used to cost.
	tmp, err := restageRebaseScratch(repoRoot, sourceSha)
	if err != nil {
		return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not stage rebase of %s: %s", source, gitStderr(err)), 1000)}
	}

	pushToOrigin := originTracks(repoRoot, target)
	// Whether origin already accepted the rebased commits. It decides what a failure to advance the
	// LOCAL target means: the work is upstream either way, and only this machine's checkout lags.
	pushed := false
	// Push as me (§5.2): the owner's token, asked for once before the first target push and held for this merge's
	// push attempts alone, and what GitHub said when it took the push.
	var owner *orbitGitCredential
	var ownerSaid string

	// Replay the temp branch onto target and, when origin tracks target, push the result so
	// origin/<target> advances in lockstep. A push that origin rejects (it moved under us) is
	// retried: re-sync the local target to the new tip and replay onto it. The loop ends on a clean
	// push, a local-only target (nothing to push), a rebase conflict, or a divergence we can't fix.
	for attempt := 0; ; attempt++ {
		// Retry after origin moved: put the staging checkout back on the source tip so this attempt
		// replays exactly what the first one did. Without the reset the second `rebase` would
		// start from the already-replayed result, whose relationship to `onto` no longer holds.
		if attempt > 0 {
			if _, err := git(tmp, "reset", "--hard", sourceSha); err != nil {
				return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not restage %s for retry: %s", source, gitStderr(err)), 1000)}
			}
		}
		// A conflict stops the rebase; abort so nothing of this attempt is left in the scratch for
		// the next merge to stage over (git writes "CONFLICT ..." to stdout, returned as `out`).
		if out, err := replaySource(tmp, target, onto, sourceSha, landed); err != nil {
			msg := strings.TrimSpace(out + "\n" + gitStderr(err))
			// The paths git stopped on, read BEFORE the abort clears the index. They go on the
			// receipt: "it conflicted" and "it conflicted in these three files" are answers to
			// different questions, and only the second one tells anybody where to start.
			unmerged, _ := git(tmp, "diff", "--name-only", "--diff-filter=U")
			_, _ = git(tmp, "rebase", "--abort")
			if gitIdentityFailure(msg) {
				out := identityMergeOutcome(&gitIdentityError{Root: gitIdentityRoot(repoRoot)})
				out.SourceSha, out.TargetBranch = sourceSha, target
				return out
			}
			return mergeOutcome{
				Status:    "conflict",
				Message:   clip(msg, 1000),
				SourceSha: sourceSha,
				Conflicts: splitLines(unmerged),
			}
		}
		// docs/design/protected-branch-landing.md §4.6: the session's pull request for this target is open, so the
		// merge updates it — the landing branch, never the target, and nothing local moves.
		if pushToOrigin && landing.viaPullRequest() && landing.open {
			base, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
			return landing.toLandingBranch(tmp, source, sourceSha, base, "")
		}
		// The local fast-forward at the end writes exactly the paths this replay changed, and git
		// refuses it if any of them is modified in that checkout. Finding that out AFTER the push
		// would strand the merge half-done — the work on origin, the local target behind — so check
		// it here, while nothing has moved yet. Only an overlap counts: unrelated edits in the
		// shared checkout are none of this merge's business.
		if ffAtRoot {
			if clash := ffClash(repoRoot, tmp, target); len(clash) > 0 {
				return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf(
					"this branch and this machine's %s checkout both change %s — that edit is uncommitted in %s, so the merge would overwrite it. Commit or set it aside, then retry.",
					target, namePaths(clash), target), 1000)}
			}
		}
		if !pushToOrigin {
			break // local-only target (or no origin): nothing to push.
		}
		if owner == nil && landing.pushesAsOwner() {
			credential, refusal := landing.ownerCredential(tmp)
			if refusal != "" {
				base, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
				return landing.toLandingBranch(tmp, source, sourceSha, base, refusal)
			}
			owner = credential
		}
		// Push the rebased commits, fast-forwarding origin/<target> (target == origin/<target> after
		// the reconcile, so origin is an ancestor of the rebased tip unless it just moved).
		var out string
		if owner != nil {
			ownerSaid, err = pushAsOwner(tmp, "origin", owner, "HEAD:refs/heads/"+target)
		} else {
			out, err = pushMergeResult(tmp, target)
		}
		if err == nil {
			pushed = true
			break
		}
		combined := strings.TrimSpace(out + "\n" + gitStderr(err))
		// §5.2 "No second credential": the owner's push refused by the branch's rules, or the owner's token not
		// accepted, goes to the landing branch; the target is never pushed again with another credential.
		if owner != nil {
			if refusal, ok := ownerPushRefusal(ownerSaid, err); ok {
				base, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
				return landing.toLandingBranch(tmp, source, sourceSha, base, refusal)
			}
		}
		// §4.6 step 2: GitHub refused the push because of the branch's rules, which is never a race to retry. A merge
		// the control plane said goes through a pull request pushes its landing branch instead; any other one says
		// the branch is protected, in GitHub's words. A control plane that named no landVia is told as before.
		if landing.landVia != "" && isProtectedRefusal(combined) {
			if landing.viaPullRequest() {
				base, _ := git(repoRoot, "rev-parse", "refs/heads/"+target)
				return landing.toLandingBranch(tmp, source, sourceSha, base, githubRefusalWords(combined))
			}
			return mergeOutcome{Status: "error", SourceSha: sourceSha, Message: clip(fmt.Sprintf(
				"GitHub refused the push to %s because of the branch's rules: %s", target, githubRefusalWords(combined)), 1000)}
		}
		if !isNonFastForward(combined) {
			// Auth/network/other — origin untouched, local target not yet advanced. Surface it.
			return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not push %s to origin: %s", target, combined), 1000)}
		}
		if attempt+1 >= mergePushAttempts {
			return mergeOutcome{Status: "error", Message: fmt.Sprintf("origin/%s kept advancing during the merge — retry", target)}
		}
		// Origin advanced under us. Fast-forward the local target to the new origin tip (or surface
		// a genuine divergence) so the next iteration replays onto the up-to-date base.
		if oc := reconcileTargetWithOrigin(repoRoot, target); oc != nil {
			return *oc
		}
	}

	// The replayed tip, read once the last attempt has settled: the staging checkout carries no
	// branch, so HEAD is the only name for it (and for what the root's fast-forward advances to).
	mergedSha, err := git(tmp, "rev-parse", "HEAD")
	if err != nil || mergedSha == "" {
		return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not read the rebased result of %s: %s", source, gitStderr(err)), 1000)}
	}

	// Advance target to the rebased commits — a strict fast-forward (target is now an ancestor).
	// Git declines this one when the fast-forward would overwrite a file someone left modified in
	// that checkout; say which checkout is in the way (and, when origin already took the commits,
	// that only this machine lags) rather than surfacing git's bare "your local changes…".
	if ffAtRoot {
		if out, err := git(repoRoot, "merge", "--ff-only", mergedSha); err != nil {
			detail := strings.TrimSpace(out + "\n" + gitStderr(err))
			if pushed {
				return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf(
					"pushed to origin/%s — but this machine's %s checkout could not fast-forward: %s",
					target, target, detail), 1000)}
			}
			return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf(
				"this machine's %s checkout could not fast-forward: %s", target, detail), 1000)}
		}
	} else if _, err := git(repoRoot, "branch", "-f", target, mergedSha); err != nil {
		return mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not advance %s: %s", target, gitStderr(err)), 1000)}
	}

	sha, _ := git(repoRoot, "rev-parse", target)
	logln(fmt.Sprintf("rebased %s onto %s (%s) for session %s", source, target, shortSha(sha), sessionID))
	merged := mergeOutcome{Status: "merged", MergedSha: sha, SourceSha: sourceSha}
	if owner != nil && pushed {
		merged.PushedAs, merged.BypassedRules = pushedAsOwner, bypassedRulesOf(ownerSaid)
	}
	return merged
}

// ffClash returns the paths that both the rebased result (in worktree `tmp`) and the target's
// checkout have changed — i.e. the files the final fast-forward would overwrite, which is the only
// reason git declines it. Empty means the checkout can be dirty all it likes and the merge lands.
func ffClash(repoRoot, tmp, target string) []string {
	changed, err := git(tmp, "diff", "--name-only", target+"..HEAD")
	if err != nil {
		return nil // can't tell → let the fast-forward itself be the judge
	}
	dirty := map[string]bool{}
	for _, p := range inspectRepoRoot(repoRoot).Paths {
		dirty[p] = true
	}
	var clash []string
	for _, p := range splitLines(changed) {
		if dirty[p] {
			clash = append(clash, p)
		}
	}
	return clash
}

// namePaths renders a short, readable file list for an error message.
func namePaths(paths []string) string {
	shown := paths[:min(len(paths), 3)]
	out := strings.Join(shown, ", ")
	if len(paths) > len(shown) {
		out += fmt.Sprintf(" (+%d more)", len(paths)-len(shown))
	}
	return out
}

// pushMergeResult is rebaseFastForward's push: the replayed commits checked out in the staging checkout
// tmp, onto origin's target. It answers git's stdout with the error, which carries what git wrote to stderr.
func pushMergeResult(tmp, target string) (string, error) {
	return networkGit(tmp, networkGitTimeout, "push", "origin", "HEAD:refs/heads/"+target)
}

// mergePushAttempts bounds how many times a merge re-syncs and re-pushes when a concurrent push to
// origin keeps beating ours — enough to absorb a racing writer, not an infinite loop.
const mergePushAttempts = 3

// originTracks reports whether the repo has an 'origin' remote that already carries <target>, i.e.
// a successful merge should push the advance back to origin/<target>. False for local-init repos
// (no origin) and for branches that live only locally — both keep the merge local-only.
func originTracks(repoRoot, target string) bool {
	if _, err := git(repoRoot, "remote", "get-url", "origin"); err != nil {
		return false
	}
	_, err := git(repoRoot, "rev-parse", "--verify", "--quiet", "origin/"+target)
	return err == nil
}

// isNonFastForward reports whether a failed `git push` was rejected because origin moved ahead (the
// retryable case), versus an auth/network/other failure that retrying won't fix.
func isNonFastForward(pushOutput string) bool {
	s := strings.ToLower(pushOutput)
	return strings.Contains(s, "non-fast-forward") ||
		strings.Contains(s, "fetch first") ||
		strings.Contains(s, "[rejected]")
}

// reconcileTargetWithOrigin fast-forwards the local target branch to origin/<target> before a
// merge so the rebase replays onto the same tip agents and "Resolve in session" reconcile against
// (origin/<target>), not a stale local ref. Returns nil when there's nothing to do (no 'origin'
// remote, the target isn't tracked on origin, or it's already in sync / already ahead of origin),
// and an *mergeOutcome{error} when the local target has diverged from origin or the fast-forward
// fails — both surfaced rather than merged onto the wrong base. Best-effort on the network: a
// failed fetch just proceeds against whatever origin ref the repo already has.
func reconcileTargetWithOrigin(repoRoot, target string) *mergeOutcome {
	// No 'origin' remote (e.g. an auto-init'd local repo) → nothing to reconcile; behave as before.
	if hasOrigin, _ := fetchOriginTarget(repoRoot, target); !hasOrigin {
		return nil
	}
	return reconcileFetchedTarget(repoRoot, target)
}

// fetchOriginTarget refreshes origin/<target> for reconcileFetchedTarget: whether there is an
// 'origin' at all, and whether this fetch answered. Read-only, and a failed fetch is no reason to
// stop a merge — it falls through to the ref the repository already has.
func fetchOriginTarget(repoRoot, target string) (hasOrigin, fetched bool) {
	if _, err := git(repoRoot, "remote", "get-url", "origin"); err != nil {
		return false, false
	}
	return true, fetchOriginBranch(repoRoot, target) == nil
}

// fetchOriginBranch is fetchOriginTarget's fetch of origin's target.
func fetchOriginBranch(repoRoot, target string) error {
	_, err := networkGit(repoRoot, networkGitTimeout, "fetch", "origin", target)
	return err
}

// reconcileFetchedTarget is reconcileTargetWithOrigin once origin/<target> has been fetched.
func reconcileFetchedTarget(repoRoot, target string) *mergeOutcome {
	remoteRef := "origin/" + target
	if _, err := git(repoRoot, "rev-parse", "--verify", "--quiet", remoteRef); err != nil {
		return nil // target isn't tracked on origin (a local-only branch) → nothing to reconcile
	}
	localSha, _ := git(repoRoot, "rev-parse", target)
	remoteSha, _ := git(repoRoot, "rev-parse", remoteRef)
	if localSha == remoteSha {
		return nil // already in sync
	}
	// Local already contains origin (local is ahead) → the rebase base is fine as-is.
	if _, err := git(repoRoot, "merge-base", "--is-ancestor", remoteRef, target); err == nil {
		return nil
	}
	// Local is behind origin (origin is a strict descendant) → fast-forward the local target up to
	// origin so the branch replays onto the up-to-date tip.
	if _, err := git(repoRoot, "merge-base", "--is-ancestor", target, remoteRef); err == nil {
		if cur, _ := git(repoRoot, "rev-parse", "--abbrev-ref", "HEAD"); cur == target {
			// Target is checked out at the repo root: fast-forward in place. Git refuses on its own
			// when the sync would overwrite a locally-modified file, so unrelated edits in that
			// shared checkout no longer block the sync (see mergeToMain's precondition comment).
			if out, err := git(repoRoot, "merge", "--ff-only", remoteRef); err != nil {
				return &mergeOutcome{Status: "error", Message: clip(fmt.Sprintf(
					"could not sync the local %s checkout with origin/%s: %s",
					target, target, strings.TrimSpace(out+"\n"+gitStderr(err))), 1000)}
			}
		} else if branchWorktree(repoRoot, target) != "" {
			return &mergeOutcome{Status: "error", Message: fmt.Sprintf("%q is checked out in another worktree — can't sync it with origin", target)}
		} else if _, err := git(repoRoot, "branch", "-f", target, remoteRef); err != nil {
			return &mergeOutcome{Status: "error", Message: clip(fmt.Sprintf("could not fast-forward %s to origin: %s", target, gitStderr(err)), 1000)}
		}
		return nil
	}
	// Neither is an ancestor of the other → genuinely diverged. Rebasing onto the stale local
	// target is exactly the phantom-conflict bug, so surface it instead of merging blindly.
	return &mergeOutcome{Status: "error", Recovery: &MergeRecovery{Code: "TARGET_DIVERGED", TargetBranch: target, RepoRoot: repoRoot, LocalSha: localSha, RemoteSha: remoteSha}, Message: fmt.Sprintf(
		"local %s has diverged from origin/%s — reconcile it with origin first (git checkout %s && git merge origin/%s), then retry the merge",
		target, target, target, target)}
}

// branchWorktree returns the path of the worktree that has `branch` checked out, or "" if none
// does — used to refuse advancing a target that's checked out somewhere (we'd corrupt that
// checkout). Best-effort: "" on any git error.
func branchWorktree(repoRoot, branch string) string {
	out, err := git(repoRoot, "worktree", "list", "--porcelain")
	if err != nil {
		return ""
	}
	want := "refs/heads/" + branch
	path := ""
	for _, line := range strings.Split(out, "\n") {
		if p, ok := strings.CutPrefix(line, "worktree "); ok {
			path, _ = gitPathOut(p, nil)
		} else if ref, ok := strings.CutPrefix(line, "branch "); ok && ref == want {
			return path
		}
	}
	return ""
}

// Working-tree states inspectRepoRoot classifies a checkout into. The first two are ordinary
// (merges still fast-forward into a dirty checkout — git only refuses on the files it would
// overwrite); the rest are half-finished operations that block every merge into that checkout
// until someone resolves them.
const (
	repoStateClean      = "clean"
	repoStateDirty      = "dirty"
	repoStateUnmerged   = "unmerged"
	repoStateMerge      = "merge"
	repoStateRebase     = "rebase"
	repoStateCherryPick = "cherry-pick"
	repoStateRevert     = "revert"
)

// repoStatePathCap bounds the reported file list: enough to recognize what's in the way, small
// enough to ride along on every heartbeat.
const repoStatePathCap = 20

// repoRootState is the health of the shared checkout each agent's workDir sits in — the one every
// isolated session forks from and the one Orbit fast-forwards into. Worktree isolation covers the
// session's files, not this checkout: agents step into it for builds (the toolchain lives there),
// release/upgrade flows commit in it, and `git stash` is repo-global, so it drifts out from under
// Orbit with nothing watching. Used as the merge precondition's classifier and reported on the
// heartbeat so the control plane can say so before a merge fails.
type repoRootState struct {
	// State is one of the repoState* constants. "unmerged" without an operation in flight is the
	// classic wedge: a `git stash pop` that conflicted records no MERGE_HEAD, so even
	// `git merge --abort` refuses and every later fast-forward fails.
	State string
	// Paths are the tracked files in the way — conflicted ones first — capped at repoStatePathCap.
	Paths []string
	// Branch is the checkout's current branch; "" when HEAD is detached (normal mid-rebase).
	Branch string
}

// Blocked reports whether the checkout is mid-operation, i.e. nothing can fast-forward into it
// until it's resolved. A merely dirty checkout is NOT blocked.
func (s repoRootState) Blocked() bool {
	switch s.State {
	case repoStateUnmerged, repoStateMerge, repoStateRebase, repoStateCherryPick, repoStateRevert:
		return true
	}
	return false
}

// BlockedMessage explains a Blocked() checkout in the merge bar's voice: name the machine's shared
// checkout as the culprit, since the user is looking at one session's branch and every other
// session on this runner is failing the same way for the same reason.
func (s repoRootState) BlockedMessage(target string) string {
	what := "a half-finished git operation"
	switch s.State {
	case repoStateUnmerged:
		what = "an unresolved merge"
	case repoStateMerge:
		what = "an unfinished merge"
	case repoStateRebase:
		what = "an unfinished rebase"
	case repoStateCherryPick:
		what = "an unfinished cherry-pick"
	case repoStateRevert:
		what = "an unfinished revert"
	}
	files := ""
	if n := len(s.Paths); n > 0 {
		shown := s.Paths[:min(n, 3)]
		files = " on " + strings.Join(shown, ", ")
		if n > len(shown) {
			files += fmt.Sprintf(" (+%d more)", n-len(shown))
		}
	}
	return fmt.Sprintf(
		"this machine's %s checkout is stuck in %s%s — that blocks every merge on this runner, not just this branch",
		target, what, files)
}

// inspectRepoRoot classifies dir's working tree (see repoRootState). Best-effort and read-only:
// anything git won't answer reports clean, so a probe failure never invents a blocked merge.
//
// Paths come from `git diff --name-only` rather than `git status --porcelain` on purpose: git()
// trims its output, which eats the porcelain status column's leading space and shifts every
// fixed-offset parse by one on the first line.
func inspectRepoRoot(dir string) repoRootState {
	// Tracked changes vs HEAD, staged or not. Untracked files are excluded by construction — they
	// never block a fast-forward unless it would create that exact path, which git catches itself.
	changed, err := git(dir, "diff", "--name-only", "HEAD")
	if err != nil {
		return repoRootState{State: repoStateClean}
	}
	branch, _ := git(dir, "symbolic-ref", "--quiet", "--short", "HEAD")
	// Conflict stages live in the index, so this one compares index↔worktree: passing HEAD here
	// reports them as ordinary modifications and the filter matches nothing.
	unmerged, _ := git(dir, "diff", "--name-only", "--diff-filter=U")
	conflicted := splitLines(unmerged)
	isConflicted := make(map[string]bool, len(conflicted))
	for _, p := range conflicted {
		isConflicted[p] = true
	}
	var modified []string
	for _, p := range splitLines(changed) {
		if !isConflicted[p] {
			modified = append(modified, p)
		}
	}
	paths := append(conflicted, modified...)
	if len(paths) > repoStatePathCap {
		paths = paths[:repoStatePathCap]
	}
	state := repoStateClean
	switch {
	case gitPathExists(dir, "rebase-merge"), gitPathExists(dir, "rebase-apply"):
		state = repoStateRebase
	case gitPathExists(dir, "MERGE_HEAD"):
		state = repoStateMerge
	case gitPathExists(dir, "CHERRY_PICK_HEAD"):
		state = repoStateCherryPick
	case gitPathExists(dir, "REVERT_HEAD"):
		state = repoStateRevert
	case len(conflicted) > 0:
		state = repoStateUnmerged
	case len(modified) > 0:
		state = repoStateDirty
	}
	return repoRootState{State: state, Paths: paths, Branch: branch}
}

// splitLines turns git's newline-separated path output into a slice, dropping the empty string
// an absent/whitespace-only result would otherwise contribute.
func splitLines(out string) []string {
	if strings.TrimSpace(out) == "" {
		return nil
	}
	var lines []string
	for _, ln := range strings.Split(out, "\n") {
		if ln = strings.TrimSpace(ln); ln != "" {
			lines = append(lines, ln)
		}
	}
	return lines
}

// gitPathExists reports whether a per-worktree git control file (MERGE_HEAD, rebase-merge, …)
// exists. Resolved through `rev-parse --git-path` rather than dir/.git/<name> so it stays correct
// inside a linked worktree, where those files live under .git/worktrees/<id>/.
func gitPathExists(dir, name string) bool {
	p, err := git(dir, "rev-parse", "--git-path", name)
	if err != nil || p == "" {
		return false
	}
	if !filepath.IsAbs(p) {
		p = filepath.Join(dir, p)
	}
	_, statErr := os.Stat(p)
	return statErr == nil
}

// commitOutcome is what commitWorktree reports: "committed" advanced the branch, "nochange"
// means the tree was already clean, "error" means a precondition failed / git errored. For an error,
// Summary is one plain sentence for the person who asked for the commit — why, and what to do —
// beside git's own words in Message.
type commitOutcome struct {
	Status  string
	Message string
	Summary string
	// Code and Root: GIT_IDENTITY_MISSING and the repository git has no name or email for.
	Code string
	Root string
}

// identityCommitOutcome is the "error" a commit that git has no identity for reports.
func identityCommitOutcome(ie *gitIdentityError) commitOutcome {
	return commitOutcome{Status: "error", Message: ie.Error(), Summary: "Git has no name or email for this repository, so nothing was committed. Add them to continue.",
		Code: gitIdentityMissingCode, Root: ie.Root}
}

// commitIndexLockWait is how long, all told, one commit waits for another process to let go of
// the checkout's index lock. A commit runs beside the session's background jobs, and git that a
// job runs in the same checkout holds index.lock for as long as one of its commands takes — a
// moment, usually, which this outlasts. A lock held for longer is reported rather than waited on:
// a waiting commit holds the session's operation gate.
const commitIndexLockWait = 2 * time.Second

// commitIndexLockRetryInterval is the pause between attempts while the index lock is held.
const commitIndexLockRetryInterval = 100 * time.Millisecond

// commitWorktree commits a live session's uncommitted worktree changes onto its branch, so
// the user can checkpoint (and then merge) without ending the session. It operates on the
// session's own checkout (worktreesDir()/SessionID), which is separate from the primary repo
// on main, so it never disturbs main or another session. Returns "nochange" when the tree is
// already clean, "committed" on a new commit, "error" if the checkout is missing or git
// fails. Serialized per session by the runloop's in-flight guard.
func commitWorktree(req CommitCommand) commitOutcome {
	wtPath := filepath.Join(worktreesDir(), req.SessionID)
	if !isGitRepo(wtPath) {
		return commitOutcome{Status: "error", Message: "no live worktree for this session"}
	}
	// gitIndex runs a git command that takes the index lock, and runs it again while another
	// process holds that lock — for commitIndexLockWait across the whole commit. A lock still
	// there after that which nothing is using will never be let go of, however long a commit
	// waits: that one is removed (breakAbandonedIndexLock) and the command run once more. lock is
	// what was decided about the last lock that outlasted the wait.
	var lockWaited time.Duration
	var lock lockDecision
	gitIndex := func(args ...string) error {
		_, err := git(wtPath, args...)
		for err != nil && indexLockHeld(err) && lockWaited < commitIndexLockWait {
			pause := commitIndexLockWait - lockWaited
			if pause > commitIndexLockRetryInterval {
				pause = commitIndexLockRetryInterval
			}
			retried := time.Now()
			time.Sleep(pause)
			_, err = git(wtPath, args...)
			lockWaited += time.Since(retried)
		}
		if err != nil && indexLockHeld(err) {
			lock = breakAbandonedIndexLock(wtPath)
			if !lock.Broke {
				return err
			}
			logln("commit for session", req.SessionID, "broke", lock.Why)
			_, err = git(wtPath, args...)
		}
		return err
	}
	fail := func(err error) commitOutcome {
		failedCommits.record(req, wtPath, err)
		out := commitOutcome{Status: "error", Message: commitFailure(err, lock)}
		switch {
		case !indexLockHeld(err):
		case lock.Broke:
			out.Summary = "Something took this worktree's index lock again as soon as an abandoned one was cleared. Retry in a moment, or hand it to the session."
		default:
			out.Summary = lock.Summary
		}
		return out
	}
	if err := gitIndex(addAllArgs(wtPath)...); err != nil {
		return fail(err)
	}
	unstageHeldSecrets(wtPath, nil, req.SessionID)
	// `diff --cached --quiet` exits 0 when nothing is staged → the tree is already clean.
	if _, err := git(wtPath, "diff", "--cached", "--quiet"); err == nil {
		failedCommits.clear(req.SessionID)
		return commitOutcome{Status: "nochange", Message: clearedIndexLockNote(lock)}
	}
	// Summarize the staged diff into a real Conventional-Commits message (one-shot headless
	// Claude); fall back to a diffstat subject, then the bare branch slug, so the history
	// reads like hand-written commits instead of "orbit: commit <branch>".
	// Use the user's git identity, never an invented one; --no-verify skips hooks, as in finalizeWorktree.
	// Asked before the message is generated: without an identity there is nothing to write it for.
	if err := requireGitIdentity(wtPath); err != nil {
		return identityCommitOutcome(asGitIdentityError(err))
	}
	msg := withOrbitSaved(sessionCommitMessage(req.SessionID, wtPath, req.Branch), orbitSavedCommitButton)
	if err := gitIndex("commit", "--no-verify", "-m", msg); err != nil {
		if ie := asGitIdentityError(classifyGitIdentity(wtPath, err)); ie != nil {
			return identityCommitOutcome(ie)
		}
		return fail(err)
	}
	failedCommits.clear(req.SessionID)
	logln(fmt.Sprintf("committed worktree changes for session %s onto %s", req.SessionID, req.Branch))
	return commitOutcome{Status: "committed", Message: clearedIndexLockNote(lock)}
}

// indexLockHeld reports whether git refused because another process holds the index lock. The
// refusal names the lock file in whatever language git speaks.
func indexLockHeld(err error) bool {
	return strings.Contains(gitStderr(err), "index.lock")
}

// staleIndexLockAge is how long a checkout's index.lock must have sat untouched before
// finalization treats it as abandoned. A git holding it is writing the new index into it and then
// renaming it over index, so its mtime keeps moving for as long as it is really in use: a minute
// of no writes is far longer than any single index write takes, and far shorter than the time
// these are actually found sitting — the 2026-09-16 sweep of this machine cleared 22 of them, the
// oldest four days old.
const staleIndexLockAge = time.Minute

// stageForFinalize is `git add -A` (addAllArgs) for finalizeWorktree, plus the one recovery the finalize
// moment can justify: breaking an index.lock nobody is using.
//
// A lock left behind by a git that crashed or was killed — a runner restart or self-update is the
// known source — refuses every `add` in that checkout for as long as it sits there, and finalize's
// staging is the step that decides whether a session's work reaches its branch at all. The session
// is over by the time this runs: its engine has exited, stopAll has joined its background jobs, and
// the finalization fence keeps any merge/commit off this checkout, so nothing the runner knows of
// can be mid-index-write here. breakStaleIndexLock adds the evidence the runner cannot get from
// that alone, and staging is retried once when the lock is gone.
func stageForFinalize(dir string) error {
	add := addAllArgs(dir)
	stage := func() error {
		left, err := unboundedWorktreeGitOps.addAllBesideEmptyRepos(dir, nil, add)
		if err == nil && len(left) > 0 {
			logln(fmt.Sprintf("staging in %s left out %d nested repositories with no commit, which git cannot record; they stay in the checkout: %s",
				dir, len(left), strings.Join(left, ", ")))
		}
		return err
	}
	err := stage()
	if err == nil || !indexLockHeld(err) {
		return err
	}
	broke, why := breakStaleIndexLock(dir)
	if !broke {
		logln("staging kept refusing on this checkout's index.lock and it was not safe to break:", why)
		return err
	}
	logln("broke", why, "— retrying the staging it was refusing")
	return stage()
}

// gitNoCommitCheckedOut is how `git add` refuses a repository nested in the checkout that has no commit yet. git
// cannot record one as a gitlink, and having refused it, it stages nothing else either.
const gitNoCommitCheckedOut = "does not have a commit checked out"

// addAllBesideEmptyRepos runs add (addAllArgs) in dir, over the index env names (nil: the checkout's own). When git
// refuses a nested repository with no commit, it runs add once more with every such repository left out, so that
// one refusal does not keep the rest of the checkout off the index. On 2026-12-06 a session's end committed nothing
// and its live diff reported nothing, because of an empty repository a walk fixture had made. What is left out stays
// in the checkout, untracked, so the checkout still reads as dirty. Returns the paths it left out.
func (ops worktreeGitOps) addAllBesideEmptyRepos(dir string, env []string, add []string) ([]string, error) {
	run := func(args ...string) (string, error) {
		if env == nil {
			return ops.run(dir, args...)
		}
		return ops.runEnv(dir, env, args...)
	}
	_, err := run(add...)
	if err == nil || !strings.Contains(err.Error(), gitNoCommitCheckedOut) {
		return nil, err
	}
	// Untracked entries ending in "/" are nested repositories: git lists each as one entry and never enters it.
	out, listErr := run("ls-files", "--others", "--exclude-standard", "-z")
	if listErr != nil {
		return nil, err
	}
	var empty []string
	for _, p := range strings.Split(out, "\x00") {
		if !strings.HasSuffix(p, "/") {
			continue
		}
		if _, headErr := ops.run(filepath.Join(dir, p), "rev-parse", "--verify", "--quiet", "HEAD"); headErr != nil {
			empty = append(empty, strings.TrimSuffix(p, "/"))
		}
	}
	if len(empty) == 0 {
		return nil, err
	}
	args := append(slices.Clone(add), "--", ".")
	for _, p := range empty {
		args = append(args, ":(exclude,literal)"+p)
	}
	_, err = run(args...)
	return empty, err
}

// lockDecision is what breakIndexLock found and did: Why in words a log line can carry, and
// Summary in words the person who asked for the commit can act on.
type lockDecision struct {
	Broke   bool
	Why     string
	Summary string
}

// breakStaleIndexLock removes a checkout's own index.lock when every cheap piece of evidence says
// no live git is using it, and reports what it did (or why it declined) in words a log line can
// carry. Three conditions, each of which a real holder fails:
//
//   - The lock belongs to a LINKED worktree, not the shared checkout. `.git/worktrees/<id>/index.lock`
//     is private to one session; `<repo>/.git/index.lock` is the one every other session and every
//     person working in that repository shares, and this never touches it.
//   - It is an empty regular file. Git creates index.lock and writes the new index into it, so a
//     lock a live git is actually working through has content.
//   - Nothing has written it for staleIndexLockAge.
//
// This is deliberately the same test a person applies by hand, minus the open-file scan:
// finalization has already stopped everything of the session's that could be holding the lock (see
// stageForFinalize). What it buys is bounded: the fallback when it declines is the honest report
// that staging failed, which is what the caller already does.
func breakStaleIndexLock(dir string) (bool, string) {
	d := breakIndexLock(dir, false)
	return d.Broke, d.Why
}

// breakAbandonedIndexLock is breakStaleIndexLock for a checkout whose session may still be running
// — a commit asked for from the worktree bar. Nothing has stopped that session's engine and
// background jobs the way finalization has, so this also requires that no process has the lock
// open: git keeps index.lock open from the moment it creates it until it renames it over the index
// or removes it, so an open descriptor is exactly what a lock somebody is using has, however long it
// has sat empty (a git hashing a very large tree on a loaded machine).
func breakAbandonedIndexLock(dir string) lockDecision {
	return breakIndexLock(dir, true)
}

func breakIndexLock(dir string, unlessOpen bool) lockDecision {
	const retry = " Retry once it finishes, or hand it to the session."
	gitDir, err := gitPathOut(git(dir, "rev-parse", "--absolute-git-dir"))
	if err != nil || gitDir == "" {
		return lockDecision{Why: "a checkout whose git dir could not be resolved",
			Summary: "Orbit could not find this worktree's git directory, so it left the index lock alone. Hand it to the session."}
	}
	common, err := gitPathOut(git(dir, "rev-parse", "--git-common-dir"))
	if err != nil || common == "" {
		return lockDecision{Why: "a checkout whose shared git dir could not be resolved",
			Summary: "Orbit could not find this worktree's git directory, so it left the index lock alone. Hand it to the session."}
	}
	if !filepath.IsAbs(common) {
		common = filepath.Join(dir, common)
	}
	if filepath.Clean(gitDir) == filepath.Clean(common) {
		// The shared checkout's index, which concurrent sessions and the person at the keyboard
		// are both entitled to be holding. Never ours to break.
		return lockDecision{Why: "the shared repository's index.lock in " + gitDir,
			Summary: "The index lock belongs to the shared repository, which Orbit never removes." + retry}
	}
	lock := filepath.Join(gitDir, "index.lock")
	info, err := os.Lstat(lock)
	if err != nil {
		return lockDecision{Why: "no index.lock at " + lock,
			Summary: "This worktree's index lock was let go a moment ago. Retry the commit."}
	}
	if !info.Mode().IsRegular() || info.Size() != 0 {
		return lockDecision{Why: fmt.Sprintf("%s, which is %d bytes and so is being written", lock, info.Size()),
			Summary: "A git process is writing this worktree's index right now." + retry}
	}
	age := time.Since(info.ModTime())
	if age < staleIndexLockAge {
		return lockDecision{
			Why:     fmt.Sprintf("%s, untouched for only %s of the %s that makes a lock abandoned", lock, age.Truncate(time.Second), staleIndexLockAge),
			Summary: "Something took this worktree's index lock " + humanDuration(age) + " ago and still holds it. Retry in a moment, or hand it to the session.",
		}
	}
	state := "empty, untouched since " + info.ModTime().UTC().Format(time.RFC3339)
	if unlessOpen {
		holder, err := indexLockHolder(lock)
		if err != nil {
			return lockDecision{Why: fmt.Sprintf("%s, whose holders could not be listed: %v", lock, err),
				Summary: "Orbit could not check whether anything still uses this worktree's index lock, so it left the lock alone. Retry, or hand it to the session."}
		}
		if holder != nil {
			return lockDecision{Why: fmt.Sprintf("%s, which %s has open", lock, holder),
				Summary: holder.sentence() + " has held this worktree's index lock for " + humanDuration(age) + "." + retry}
		}
		state += ", open in no process"
	}
	if err := os.Remove(lock); err != nil {
		reason := err.Error()
		var pathErr *os.PathError
		if errors.As(err, &pathErr) {
			reason = pathErr.Err.Error()
		}
		return lockDecision{Why: fmt.Sprintf("%s, which could not be removed: %v", lock, err),
			Summary: "Orbit could not remove this worktree's abandoned index lock (" + reason + "). Hand it to the session."}
	}
	return lockDecision{Broke: true, Why: fmt.Sprintf("the abandoned index.lock at %s (%s)", lock, state),
		Summary: "Cleared a git lock left in this worktree " + humanDuration(age) + " ago by a git process that is no longer running."}
}

// lockHolder is a process that has an index.lock open.
type lockHolder struct {
	name string // its command name, where the platform says
	pid  string
}

func (h *lockHolder) String() string {
	if h.name == "" {
		return "pid " + h.pid
	}
	return h.name + " (pid " + h.pid + ")"
}

// sentence names the holder at the start of a sentence for the person who asked for the commit.
func (h *lockHolder) sentence() string {
	switch h.name {
	case "git":
		return "A git process (pid " + h.pid + ")"
	case "":
		return "A process (pid " + h.pid + ")"
	}
	return "A process named " + h.name + " (pid " + h.pid + ")"
}

// humanDuration says d the way a sentence does: "12 seconds", "3 minutes", "8 hours", "2 days".
func humanDuration(d time.Duration) string {
	unit, n := "second", d/time.Second
	switch {
	case d >= 48*time.Hour:
		unit, n = "day", d/(24*time.Hour)
	case d >= time.Hour:
		unit, n = "hour", d/time.Hour
	case d >= time.Minute:
		unit, n = "minute", d/time.Minute
	}
	if n <= 1 {
		return "1 " + unit
	}
	return strconv.FormatInt(int64(n), 10) + " " + unit + "s"
}

// commitFailure is what a failed commit says: git's own words and, when git was still refusing on
// the index lock once the commit had waited for it, why the commit gave up — the reason the lock was
// not safe to remove.
func commitFailure(err error, lock lockDecision) string {
	message := clip(gitStderr(err), 1000)
	if indexLockHeld(err) {
		message += "\nthe commit waited " + commitIndexLockWait.String() + " for this checkout's index.lock and" +
			" it was still held"
		if !lock.Broke && lock.Why != "" {
			message += "; it was not safe to remove: " + lock.Why
		}
		message += ". Nothing was committed."
	}
	return message
}

// clearedIndexLockNote is what a commit that had to remove an abandoned index.lock says about it:
// that lock is why every earlier commit in this checkout failed, and removing it is the one thing
// the commit did that nobody asked for.
func clearedIndexLockNote(lock lockDecision) string {
	if !lock.Broke {
		return ""
	}
	return lock.Summary
}

// failedCommits remembers what each session's last failed commit was stuck on, so the heartbeat
// can tell the control plane once that stops being true and the worktree bar can drop an error that
// no longer describes the checkout: the lock it met is gone, or the branch has moved since.
var failedCommits = &failedCommitRegistry{bySession: map[string]failedCommit{}}

// failedCommitMemory bounds how long a failure is watched. A day-old error is not coming back to
// life, and every one still watched costs each heartbeat a look at its checkout.
const failedCommitMemory = 24 * time.Hour

type failedCommit struct {
	operationID string
	worktree    string
	lock        string // the index.lock that refused it, when that is why it failed
	head        string // the branch tip when it failed
	at          time.Time
}

type failedCommitRegistry struct {
	mu        sync.Mutex
	bySession map[string]failedCommit
}

func (r *failedCommitRegistry) record(req CommitCommand, wtPath string, err error) {
	if req.OperationID == "" {
		return // nothing the control plane could match a report against
	}
	f := failedCommit{operationID: req.OperationID, worktree: wtPath, at: time.Now()}
	f.head, _ = git(wtPath, "rev-parse", "HEAD")
	if indexLockHeld(err) {
		if gitDir, gitErr := gitPathOut(git(wtPath, "rev-parse", "--absolute-git-dir")); gitErr == nil && gitDir != "" {
			f.lock = filepath.Join(gitDir, "index.lock")
		}
	}
	r.mu.Lock()
	r.bySession[req.SessionID] = f
	r.mu.Unlock()
}

func (r *failedCommitRegistry) clear(sessionID string) {
	r.mu.Lock()
	delete(r.bySession, sessionID)
	r.mu.Unlock()
}

// expired lists the failures whose reason no longer holds. It only reads: forget drops them once
// the control plane has been told, so a heartbeat that fails to send tells it on the next one.
func (r *failedCommitRegistry) expired(ctx context.Context) []CommitErrorExpiry {
	r.mu.Lock()
	watched := make(map[string]failedCommit, len(r.bySession))
	for id, f := range r.bySession {
		if time.Since(f.at) > failedCommitMemory {
			delete(r.bySession, id)
			continue
		}
		watched[id] = f
	}
	r.mu.Unlock()
	var out []CommitErrorExpiry
	for id, f := range watched {
		gone := false
		if f.lock != "" {
			_, err := os.Lstat(f.lock)
			gone = errors.Is(err, os.ErrNotExist)
		}
		if !gone && f.head != "" && ctx.Err() == nil {
			head, err := gitCtx(ctx, f.worktree, "rev-parse", "HEAD")
			gone = err == nil && head != "" && head != f.head
		}
		if gone {
			out = append(out, CommitErrorExpiry{SessionID: id, OperationID: f.operationID})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SessionID < out[j].SessionID })
	return out
}

// forget drops what the control plane has now been told, unless a newer failure of the same
// session has replaced it in the meantime.
func (r *failedCommitRegistry) forget(reported []CommitErrorExpiry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, e := range reported {
		if f, ok := r.bySession[e.SessionID]; ok && f.operationID == e.OperationID {
			delete(r.bySession, e.SessionID)
		}
	}
}

const noMachineLoginMarker = "orbit-no-machine-login"

// sessionCommitMessage uses a file summary for a session whose requester may not use this machine's
// login. The checkout marker carries that restriction after the run directory is pruned.
func sessionCommitMessage(sessionID, wtPath, branch string) string {
	fallback := diffstatFallbackMessage(wtPath, branch)
	if meta := readSessionMeta(filepath.Join(runDir(sessionID), "meta.json")); meta != nil {
		if meta.NoMachineLogin {
			return fallback
		}
	} else if gitDir, _ := checkoutGitDirs(wtPath); gitDir != "" {
		if _, err := os.Lstat(filepath.Join(gitDir, noMachineLoginMarker)); err == nil {
			return fallback
		}
	}
	return generateCommitMessage(wtPath, fallback)
}

// commitMsgModel is the Claude alias used to summarize a commit's diff — a fast, cheap tier is
// plenty for a one-line message, and the call runs on the user's own subscription.
const commitMsgModel = "sonnet"

// commitMsgEngine is the CLI generateCommitMessage runs, resolved off PATH. A variable only so the
// test binary can name one that does not exist (noCommitMsgEngine): otherwise every commit and
// finalize a test drives spends a real call on this machine's own login — a network round trip
// that can take the whole minute below — and no test can assert on what a model writes anyway.
var commitMsgEngine = "claude"

// commitMsgPrompt instructs the one-shot Claude; the staged diff follows it verbatim, on stdin.
const commitMsgPrompt = `Generate a git commit message for the staged changes below.

Rules:
- Use Conventional Commits format (feat:, fix:, chore:, refactor:, docs:, test:, etc.).
- Subject line: imperative mood, max 72 chars, no trailing period.
- Output ONLY the raw commit message. No markdown, no code fences, no surrounding quotes, no preamble like "Here is".
- Add a short body after a blank line only if the change is non-trivial.

Diff:
`

// generateCommitMessage asks a one-shot headless Claude to summarize the session's staged
// worktree diff into a Conventional-Commits message, so a user-initiated checkpoint commit
// reads like a hand-written one instead of "orbit: commit <branch>". Best-effort: on any
// failure (claude missing / not signed in / timeout / empty reply) it returns `fallback`.
// Runs in a throwaway temp dir so the target repo's CLAUDE.md / .mcp.json can't slow it down
// or pull in tools, and bounds the diff so the call stays fast and cheap.
func generateCommitMessage(wtPath, fallback string) string {
	diff, err := git(wtPath, "diff", "--cached")
	if err != nil || strings.TrimSpace(diff) == "" {
		return fallback
	}
	// The diff goes to a model vendor. Not when it holds an owner-request secret, on either side of it — a removed
	// line is in it as much as an added one — and not from a repository a commit holding one was recorded in, whose
	// values this runner may no longer know (secret_taint.go).
	if r := runnerSecrets().scrubber(); r != nil && r.holds([]byte(diff)) {
		logln("commit message: the staged diff holds a secret the owner delivered to this runner; using the diffstat message")
		return fallback
	}
	if taintAppliesTo(wtPath) {
		logln("commit message: this repository has a commit recorded as holding a secret; using the diffstat message")
		return fallback
	}
	const maxDiffRunes = 12000 // a few thousand tokens characterizes any change; keeps it quick
	if r := []rune(diff); len(r) > maxDiffRunes {
		diff = string(r[:maxDiffRunes]) + "\n…(diff truncated)"
	}
	// No model call while Claude's connection is in a region Anthropic does not offer Claude in (claude_region.go).
	if claudeStartBlocked(context.Background(), nil) {
		logln("commit message: " + errClaudeStartRegionBlocked.Error() + "; using the diffstat message")
		return fallback
	}
	tmp, err := os.MkdirTemp("", "orbit-cmsg-")
	if err != nil {
		return fallback
	}
	defer os.RemoveAll(tmp)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	// The diff on stdin, which `claude -p` reads after its prompt, not on the command line, where every process of
	// this user can read it.
	cmd := exec.CommandContext(ctx, commitMsgEngine, "-p", commitMsgPrompt,
		"--model", commitMsgModel, "--output-format", "text")
	cmd.Stdin = strings.NewReader(diff)
	cmd.Dir = tmp
	cmd.Env = claudeQuietEnv(nil, nil)
	out, err := cmd.Output()
	if err != nil {
		return fallback
	}
	if msg := cleanCommitMessage(string(out)); msg != "" {
		return msg
	}
	return fallback
}

// cleanCommitMessage normalizes the model's reply into a commit message: it strips a ```-fenced
// wrapper and a single layer of surrounding quotes/backticks the model may add despite the
// instructions, trims whitespace, and caps the length so a runaway body can't bloat history.
// Returns "" when nothing usable remains (caller then falls back).
func cleanCommitMessage(raw string) string {
	s := strings.TrimSpace(raw)
	if strings.HasPrefix(s, "```") {
		if i := strings.IndexByte(s, '\n'); i >= 0 {
			s = s[i+1:]
		}
		if j := strings.LastIndex(s, "```"); j >= 0 {
			s = s[:j]
		}
		s = strings.TrimSpace(s)
	}
	for _, q := range []string{`"`, "'", "`"} {
		if len(s) >= 2 && strings.HasPrefix(s, q) && strings.HasSuffix(s, q) {
			s = strings.TrimSpace(s[1 : len(s)-1])
			break
		}
	}
	const maxRunes = 2000
	if r := []rune(s); len(r) > maxRunes {
		s = strings.TrimSpace(string(r[:maxRunes]))
	}
	return s
}

// diffstatFallbackMessage builds a deterministic subject from the staged file list, so even
// without the LLM the message beats the bare branch slug. Falls back to "orbit: commit
// <branch>" when git can't enumerate the staged diff.
func diffstatFallbackMessage(wtPath, branch string) string {
	names, err := git(wtPath, "diff", "--cached", "--name-only")
	if err != nil || strings.TrimSpace(names) == "" {
		return "orbit: commit " + branch
	}
	files := strings.Split(strings.TrimSpace(names), "\n")
	switch {
	case len(files) == 1:
		return "Update " + filepath.Base(files[0])
	case len(files) <= 3:
		bases := make([]string, len(files))
		for i, f := range files {
			bases[i] = filepath.Base(f)
		}
		return "Update " + strings.Join(bases, ", ")
	default:
		return fmt.Sprintf("Update %s and %d more files", filepath.Base(files[0]), len(files)-1)
	}
}

// gitStderr extracts git's stderr from a failed git() call (Output() puts it on ExitError).
// errors.As, not a type assertion: git() wraps that ExitError in a gitError, and callers that
// want just git's own words must still get them rather than the wrapper's text.
func gitStderr(err error) string {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return strings.TrimSpace(string(ee.Stderr))
	}
	if err != nil {
		return err.Error()
	}
	return ""
}

// clip truncates s to at most n runes, appending an ellipsis when it cut anything.
func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + "…"
}

// diskUsageFn is diskUsage, swappable in tests to exercise statfs-based floors and volume sizes
// without filling a real filesystem.
var diskUsageFn = diskUsage

// statfsGCMinHeadroomBytes and statfsGCMaxHeadroomBytes bound the proactive GC headroom added above
// a statfs-based minFreeDiskMb floor (floor + max(2 GiB, 5% of volume), capped at 10 GiB and at a
// quarter of the volume space above the floor). Triggering reclamation ahead of the dispatch-blocking
// floor keeps steady-state free space clear of apiserver's diskBelowFloor gate.
const (
	statfsGCMinHeadroomBytes = 2 << 30
	statfsGCMaxHeadroomBytes = 10 << 30
)

// worktreeGCPressure is what one sweep knows about free space where the checkouts live: the
// reading, whether there was one at all, and the floor to judge it against.
//
// `measured` is kept separate from `freeBytes` because an unknown and a full disk must not look
// alike — the same rule the control plane's own probe follows (AgentDirProbe.FreeBytes is absent,
// never zero, when the platform has no answer).
type worktreeGCPressure struct {
	freeBytes  uint64
	totalBytes uint64
	measured   bool
	// floorMb is Runner.minFreeDiskMb as this machine's control plane last reported it; 0 is
	// "no floor configured", which is also what an older control plane's silence stores.
	floorMb int64
	// budget is the storage budget the reading was judged against (checkoutStorage.judge), nil
	// without one. With one, freeBytes is already what the budget leaves, the floor is its
	// FloorBytes, and floorMb is not read.
	budget *StorageBudget
	// storage is where the sweep counts the checkouts it removes, so that the reading taken again
	// counts them too (both Docker storage budgets and in-flight async-drain removals on statfs
	// floors). Nil when neither applies, which counts and measures nothing.
	storage *checkoutStorage
	// reread takes the reading again, for a sweep that has just freed space. Nil for a reading that
	// stands as it is.
	reread func() worktreeGCPressure
}

// again is this reading taken afresh.
func (p worktreeGCPressure) again() worktreeGCPressure {
	if p.reread == nil {
		return p
	}
	return p.reread()
}

// floorBytes returns the dispatch-blocking floor in bytes for this reading, or 0 when no floor is active.
func (p worktreeGCPressure) floorBytes() uint64 {
	if p.budget != nil {
		if p.budget.FloorBytes > 0 {
			return uint64(p.budget.FloorBytes)
		}
		return 0
	}
	if p.floorMb > 0 {
		return uint64(p.floorMb) * 1024 * 1024
	}
	return 0
}

// statfsGCHeadroomBytes computes the proactive GC headroom above a statfs-based floor:
// max(2 GiB, 5% of volume), capped at 10 GiB and at a quarter of the volume space above the floor
// so small volumes never push the watermark unrealistically high. Returns 0 when no floor is active
// or volume size is unknown.
func statfsGCHeadroomBytes(floorBytes, totalBytes uint64) uint64 {
	if floorBytes == 0 || totalBytes == 0 || totalBytes <= floorBytes {
		return 0
	}
	headroom := max(uint64(statfsGCMinHeadroomBytes), totalBytes/20)
	if headroom > statfsGCMaxHeadroomBytes {
		headroom = statfsGCMaxHeadroomBytes
	}
	if maxHeadroom := (totalBytes - floorBytes) / 4; headroom > maxHeadroom {
		headroom = maxHeadroom
	}
	return headroom
}

// gcWatermarkBytes returns the free-space threshold below which GC reclaims checkouts. Under a
// Docker StorageBudget this is FloorBytes; under a statfs floor with known volume size it adds
// proactive headroom above minFreeDiskMb so reclamation runs before apiserver's diskBelowFloor
// gate blocks dispatch.
func (p worktreeGCPressure) gcWatermarkBytes() uint64 {
	floor := p.floorBytes()
	if floor == 0 || p.budget != nil {
		return floor
	}
	return floor + statfsGCHeadroomBytes(floor, p.totalBytes)
}

// belowFloor is the Go twin of the control plane's diskBelowFloor()
// (apiserver src/tasks/tasks.service.ts), deliberately answering the same question the same way:
// no reading and no floor both mean NO GATE, because a gate that fires on absent information
// would reclaim checkouts precisely on the machines it knows nothing about, and the failure it
// guards against — a volume filling up — is one its own silence cannot evidence. Documented as
// fail-open on the server side too (workspaces.service.ts). A storage budget's floor follows the
// same rule: zero is no gate.
func (p worktreeGCPressure) belowFloor() bool {
	floor := p.floorBytes()
	return p.measured && floor > 0 && p.freeBytes < floor
}

// belowGCWatermark reports whether free space is strictly below the GC reclamation watermark.
// Always true whenever belowFloor() holds; for statfs floors with a known volume size, also true
// inside the proactive headroom band above the floor.
func (p worktreeGCPressure) belowGCWatermark() bool {
	watermark := p.gcWatermarkBytes()
	return p.measured && watermark > 0 && p.freeBytes < watermark
}

// measureWorktreePressure reads the filesystem holding the worktrees root. That root, rather than
// the machine as a whole, because it is the only filesystem this sweep can free space on — the
// same reason the control plane measures per working directory instead of per machine. Where the
// control plane sent a storage budget, the reading is judged against that (checkoutStorage.judge).
// On statfs floors without a budget, in-flight async-drain removals tracked on storage are added
// to freeBytes so repeated reread() checks during a sweep stop once projected space clears the
// watermark instead of over-reclaiming while background deletes are still draining.
func measureWorktreePressure(floorMb int64, storage *checkoutStorage) worktreeGCPressure {
	free, total, ok := diskUsageFn(worktreesDir())
	pressure := storage.judge(worktreeGCPressure{freeBytes: free, totalBytes: total, measured: ok, floorMb: floorMb})
	if pressure.budget == nil && pressure.measured && floorMb > 0 && storage != nil {
		pressure.storage = storage
		if pending := storage.pendingBytes(); pending > 0 {
			pressure.freeBytes += pending
			if total > 0 && pressure.freeBytes > total {
				pressure.freeBytes = total
			}
		}
	}
	pressure.reread = func() worktreeGCPressure { return measureWorktreePressure(floorMb, storage) }
	return pressure
}

// maxRetainedEligibleCheckouts caps how many removable checkouts a roomy disk is allowed to keep.
//
// It exists because the pressure rule below is "no pressure, no reclamation", and a machine whose
// disk never gets tight would otherwise accumulate one checkout directory per finished session
// forever, bounded by nothing at all. A COUNT is what makes that structurally impossible: an age
// cap alone still admits any number of directories inside its window, since nothing limits how
// fast sessions finish, and it is the directory and inode count — not the age — that runs away.
//
// What these checkouts are kept FOR is their .gitignored contents (node_modules, generated clients),
// which the finalize commit does not preserve because `add -A` honours .gitignore, and which a
// completed session that is reopened would otherwise rebuild. 128 is the owner's choice (2026-12-15,
// up from 32): about a day of sessions on the busiest runner, 136 a day that week. It knows nothing
// of their size, commonly 1 to 4 GB each, so on most disks it is the machine's free-space floor that
// stops them first, and a machine with no floor set keeps all 128.
//
// It is a bound on RECLAIMABLE checkouts, not on directories outright: one still holding work no
// branch has is refused by removeWorktree whatever this says, because that work has nowhere else
// to exist. Such a checkout is carried past the cap and retried every sweep.
const maxRetainedEligibleCheckouts = 128

// gcWorktrees is the ONLY thing that removes a session checkout, with gcResumableCheckouts behind it
// under disk pressure. Finalization no longer does:
// the server's keepCheckout=false means a checkout has become ELIGIBLE for reclamation, and this
// sweep re-asks that same judgement every pass rather than anyone recording it locally. (Setting up
// a claim also retires a checkout at the session's path that is not that claim's to re-attach —
// retireCheckout — which replaces it rather than reclaiming it.)
//
// What it removes, and when:
//
//   - A session this runner has a supervisor or a job for (sessionPool.ids) is never a candidate, and
//     neither is a session the control plane still reports as resumable — merely parked, failed, or
//     awaiting input. Those are this sweep's to keep whatever the disk looks like; only
//     gcResumableCheckouts, by rules of its own, takes one.
//   - Of what remains, NOTHING is removed while free space is above the machine's floor. Deleting
//     a finished session's checkout costs the next session on that repository a full rebuild of
//     everything git does not track; on a roomy disk that trades a resource nobody needs for one
//     that is actually spent.
//   - Below the floor that inverts and every eligible checkout goes, oldest first. The disk is read
//     before each checkout, so one that goes under the floor during the sweep switches it there.
//   - Above the floor, only the surplus past maxRetainedEligibleCheckouts goes, oldest first, so
//     "no pressure" can never mean "unbounded". A checkout removeWorktree refuses is not part of
//     the surplus: the next oldest goes in its place.
//
// Branches are always preserved — only the checkout directory and the base ref go — so anything
// reclaimed here can be checked out again from its branch. On any query failure the candidates are
// left untouched: GC never destroys a checkout it couldn't confirm removable.
//
// Merge recovery's repair checkouts (recovery-*) are no session's, so the control plane is not asked
// about them and none of the above applies: one that is clean and has not changed for two weeks goes,
// its branch kept, whatever the disk looks like, and any other stays (gcRecoveryCheckouts).
//
// Sessions start while this runs, so each removal holds its checkout and asks the pool again first
// (checkout_hold.go).
func gcWorktrees(t *Transport, pool *sessionPool, pressure worktreeGCPressure) {
	live := pool.ids()
	root := worktreesDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	gcRecoveryCheckouts(root, entries)
	// touched is the checkout directory's mtime: the last time anything wrote in it, which is a
	// better answer to "whose contents is a successor least likely to still want" than the
	// session's age, and it is what orders every removal below. A directory that will not stat is
	// sorted as oldest — it is the one we know least about, not one to keep preferentially.
	type candidate struct {
		name    string
		touched time.Time
	}
	var candidates []candidate
	var names []string
	for _, e := range entries {
		// What a sweep stopped halfway through left behind (gcResumableCheckouts).
		if e.IsDir() && strings.HasPrefix(e.Name(), reclaimingCheckoutPrefix) {
			leftover := filepath.Join(root, e.Name())
			if !worktreeAsyncDeleter.tracks(leftover) {
				if err := removeAllAsideFn(leftover); err != nil {
					logln("gc: removing", e.Name(), "failed:", err)
				}
			}
			continue
		}
		if !e.IsDir() || live[e.Name()] || isScratchCheckoutName(e.Name()) {
			continue
		}
		var touched time.Time
		if info, err := e.Info(); err == nil {
			touched = info.ModTime()
		}
		candidates = append(candidates, candidate{name: e.Name(), touched: touched})
		names = append(names, e.Name())
	}
	removable, err := worktreesRemovableInBatches(t, names)
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping all orphan checkouts:", err)
		return
	}
	eligibleNames := make(map[string]bool, len(removable))
	for _, name := range removable {
		eligibleNames[name] = true
	}
	var detached, onBranch []candidate
	for _, c := range candidates {
		if !eligibleNames[c.name] {
			continue
		}
		if isDetachedWorktree(filepath.Join(root, c.name)) {
			detached = append(detached, c)
		} else {
			onBranch = append(onBranch, c)
		}
	}
	sort.Slice(detached, func(i, j int) bool { return detached[i].touched.Before(detached[j].touched) })
	sort.Slice(onBranch, func(i, j int) bool { return onBranch[i].touched.Before(onBranch[j].touched) })

	// The disk is read again before every on-branch checkout, not judged on the reading the sweep began with: on HPC
	// on 2026-12-20 that reading was above the floor, the conversation pass found the disk under it seconds later,
	// and this half, on the old reading, reclaimed nothing. Once under the floor the rest of the sweep stays so.
	underFloor := false
	surplus := len(onBranch) - maxRetainedEligibleCheckouts
	// remove reports whether the checkout is gone. One it refuses does not count against the surplus: the next
	// oldest goes in its place, so checkouts holding work cannot keep the cap from ever reaching the clean ones.
	remove := func(c candidate, reason string) bool {
		release, ok := pool.holdCheckoutForSweep(c.name)
		if !ok {
			return false
		}
		defer release()
		if pool.ids()[c.name] || pool.checkoutDriven(c.name) {
			return false // it has started since the candidates were listed
		}
		operation, endFence := pool.beginWorktreeTakeover(c.name)
		defer endFence()
		if operation != nil {
			return false
		}
		path := filepath.Join(root, c.name)
		if _, err := os.Lstat(path); os.IsNotExist(err) {
			return false
		}
		dotGitInfo, err := os.Lstat(filepath.Join(path, ".git"))
		if err != nil {
			if !os.IsNotExist(err) {
				logln("gc: keeping checkout", c.name+": stat .git failed:", err)
				return false
			}
			if _, pathErr := os.Lstat(path); os.IsNotExist(pathErr) {
				return false
			}
			// No .git entry: there is no repo to unregister it from and no base ref we could
			// name, so the directory itself is all there is to move aside and drain.
			if _, err := vacateWorktreeForDeletion(path, worktreeDeleteOptions{
				storage:           pressure.storage,
				teardownProcesses: true,
			}); err != nil {
				logln("gc: removing orphan worktree dir", c.name, "failed:", err)
				return false
			}
			endFence()
			release()
			logln("gc: removed orphan worktree dir", c.name, "—", reason)
			return true
		}
		if dotGitInfo.IsDir() {
			logln("gc: keeping standalone repository", c.name+": .git is a directory")
			return false
		}
		// Resolve the main repo via the checkout's common git dir (<repo>/.git), so the checkout
		// can be unregistered with `git worktree prune` and its base ref dropped after move-aside.
		common, err := gitPathOut(git(path, "rev-parse", "--git-common-dir"))
		if err != nil || common == "" {
			if err != nil {
				logln("gc: keeping checkout", c.name+": git rev-parse --git-common-dir failed:", err)
			} else {
				logln("gc: keeping checkout", c.name+": git rev-parse --git-common-dir returned empty output")
			}
			return false
		}
		if !filepath.IsAbs(common) {
			common = filepath.Join(path, common)
		}
		removeWorktree(&Worktree{Path: path, RepoDir: filepath.Dir(common), Session: c.name}, pressure.storage)
		vacated := checkoutAbsent(path)
		endFence()
		release()
		// removeWorktree refuses a checkout still holding work no branch has, and logs its
		// own reason for doing so. Only claim the reclamation that actually happened —
		// "reclaimed" beside a directory still on disk is what makes a leak hard to read.
		if vacated {
			logln("gc: reclaimed checkout", c.name, "—", reason)
			return true
		}
		return false
	}
	for _, c := range detached {
		remove(c, "detached removable checkout")
	}
	for _, c := range onBranch {
		cur := pressure.again()
		underFloor = underFloor || cur.belowFloor()
		var reason string
		switch {
		case underFloor:
			reason = "under the free-space floor"
		case cur.belowGCWatermark():
			reason = "under the free-space high watermark"
		case surplus > 0:
			reason = "over the retention cap"
		default:
			// The branch this whole change exists for: eligible checkouts survive a sweep.
			return
		}
		if remove(c, reason) && !underFloor && !cur.belowGCWatermark() {
			surplus--
		}
	}
}

// isDetachedWorktree reports whether path is a linked git worktree whose HEAD is detached (such as
// a read-only candidate verification or policy-gate checkout). Detached checkouts are never
// reopened for their ignored build artifacts, so they should not occupy maxRetainedEligibleCheckouts
// slots. Non-worktree directories and unreadable HEADs return false conservatively.
func isDetachedWorktree(path string) bool {
	dotGit, err := os.ReadFile(filepath.Join(path, ".git"))
	if err != nil {
		return false
	}
	gitDir, ok := strings.CutPrefix(strings.TrimSpace(string(dotGit)), "gitdir: ")
	if !ok || gitDir == "" {
		return false
	}
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(path, gitDir)
	}
	headBytes, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return false
	}
	head := strings.TrimSpace(string(headBytes))
	return head != "" && !strings.HasPrefix(head, "ref: ")
}

// isScratchCheckoutName says a directory under the worktrees root is not a session's checkout at all.
func isScratchCheckoutName(name string) bool {
	for _, prefix := range []string{rebaseScratchPrefix, mergeRecoveryWorktreePrefix, retiredCheckoutPrefix, integrateScratchPrefix} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

// maxRetainedResumableCheckouts caps how many checkouts of resting sessions a roomy disk keeps, as
// maxRetainedEligibleCheckouts does for ended ones. Without it "no pressure, no reclamation" let them grow without
// bound: on the HPC runner on 2026-11-23, 378 checkouts held 471 GiB of a 915 GiB disk, almost all of them resting
// sessions'. Past the cap the oldest go by the same rules as under the floor (gcResumableCheckouts), and come back
// from their branch on the session's next claim. 64 is four per concurrent slot at the default max-concurrent of 16.
const maxRetainedResumableCheckouts = 64

// underBudgetFloor reports whether this reading is under a storage budget's floor, where a look at resting checkouts
// that found nothing waits minutes rather than an hour (worktreeSweeper.sweepResumable).
func (p worktreeGCPressure) underBudgetFloor() bool {
	return p.budget != nil && p.belowFloor()
}

// measuredAfter reports whether this reading was judged on a storage budget measured after at.
func (p worktreeGCPressure) measuredAfter(at time.Time) bool {
	measured, ok := p.budget.measuredAt()
	return ok && measured.After(at)
}

// checkoutProbeTimeout bounds the git probes on one checkout: a git that hangs must cost the sweep a checkout it could
// not judge, never the sweep.
const checkoutProbeTimeout = 30 * time.Second

// resumableSweepWait is how long gcResumableCheckouts is left alone after a look that found nothing it could
// take (worktreeSweeper.sweepResumable). A look takes about 28 seconds over 149 checkouts at a
// load of about 21, and on a host that stays under its floor with nothing to take, every five minutes would be
// a tenth of the time spent reading its disk for nothing. A look that found nothing has kept every resting checkout for what it
// holds, which changes only as sessions go cold. Under a storage budget's floor the wait is resumableBudgetSweepWait,
// and a sweep run to make room for a new checkout (worktreeSweeper.makeRoom) does not wait at all: that checkout is
// the change the wait assumes has not happened.
const resumableSweepWait = time.Hour

// resumableBudgetSweepWait is the wait after a look that found nothing under a storage budget's floor, where a newer
// measurement of the budget ends it sooner (worktreeSweeper.sweepResumable). An hour is too long there: a resting
// checkout may go as soon as its session's engine has gone cold, which nothing tells the sweep, and builds and installs
// in the checkouts can take the volume to its limit meanwhile. The channel measures the volume every couple of
// minutes, and a measurement keeps its time for as long as the figures stay the same, so a newer one says the volume's
// usage has moved. Half as long again as worktreeGCInterval: the schedule's next sweep does not look unless such a
// measurement has come, and the one after it looks either way, with half an interval to spare on both sides for a
// schedule that comes round late and a sweep that took a while.
const resumableBudgetSweepWait = worktreeGCInterval + worktreeGCInterval/2

// resumableSweepBudget is how long one gcResumableCheckouts may go on taking checkouts. It is
// read between checkouts and never during one, so a sweep can pass it by as much as the checkout it is on takes.
const resumableSweepBudget = 60 * time.Second

// reclaimingCheckoutPrefix names a checkout on its way out. Removing a directory of this size takes
// seconds, and the path has to read as either the whole checkout or none of it for all of them: a
// session resumed over a half-deleted one sees most of its files missing, and a commit there stages
// the deletions onto its branch. So the checkout is renamed to this first, in one step, and removed
// under the new name; gcWorktrees removes what a stopped runner left.
const reclaimingCheckoutPrefix = "_reclaiming-"

// checkoutDependencyDirs are the directories whose writes checkoutIdleSince does not count, wherever in
// the tree they are: what a package manager installs, all of it put back by a reinstall, and by far the
// most files in a checkout. Named rather than "whatever .gitignore says" because an ignored file may be
// something a session wrote and means to come back to (a report, a local config), and writing one
// says the checkout is in use. Build output is not here for the same reason: a recent build is a
// recent use.
var checkoutDependencyDirs = map[string]bool{
	"node_modules": true, // npm, pnpm, yarn
	".venv":        true, // Python
	"venv":         true,
	"__pycache__":  true,
	"vendor":       true, // Go, PHP, Ruby
	"Pods":         true, // CocoaPods
	".gradle":      true,
}

// checkoutBuildOutput are the ignored names a rebuild puts back. With checkoutDependencyDirs they are the
// only ignored entries a checkout may hold and still go (checkoutHasNothingToLose): anything else ignored
// may be something a session wrote and means to come back to, a report or a local config, and no copy of
// it exists. Add a name only with a reason, because whatever it names is deleted unread. A write under one of
// these still counts as recent use (checkoutIdleSince). Suffix and path rules live in
// checkoutIgnoredEntryIsDisposable: *.xcodeproj, *.tsbuildinfo, and src/runner-go/orbit.
var checkoutBuildOutput = map[string]bool{
	"dist":                 true,
	"dist-bin":             true,
	"build":                true,
	".build":               true,
	"target":               true,
	".next":                true,
	".turbo":               true,
	"coverage":             true,
	"tsconfig.tsbuildinfo": true,
	".swiftpm":             true,
	"DerivedData":          true,
	".kotlin":              true,
	".gradle-user-home":    true,
	"orbit-uploads":        true,
	".DS_Store":            true,
}

// checkoutIgnoredEntryIsDisposable reports whether an ignored path is a rebuildable
// dependency or build/cache output. Matching is by basename for the named lists,
// by suffix for generated Xcode projects and TypeScript incremental state, and by
// the repo-relative path of the runner's own `go build` binary. Unknown ignored
// files (a local .env, notes.local, an untracked dump) stay off this list.
func checkoutIgnoredEntryIsDisposable(entry string) bool {
	rel := strings.TrimSuffix(filepath.ToSlash(strings.TrimSpace(entry)), "/")
	if rel == "" {
		return false
	}
	name := filepath.Base(rel)
	if checkoutDependencyDirs[name] || checkoutBuildOutput[name] {
		return true
	}
	if strings.HasSuffix(name, ".xcodeproj") || strings.HasSuffix(name, ".tsbuildinfo") {
		return true
	}
	return rel == "src/runner-go/orbit"
}

// errKeepCheckout ends a walk of a checkout that has already said it stays.
var errKeepCheckout = errors.New("the checkout stays")

// checkoutIdleSince is when a linked worktree that has been left alone for idle was last written, and
// false for anything else. What counts is the newest modification time of the
// directories and files under it, itself included and checkoutDependencyDirs left out: modification times
// are what a write leaves and a `git status` does not, and a directory's covers a file deleted from it.
//
// A .git file is what a linked worktree has. A directory there is a repository of its own, which no
// sweep may delete, and with neither `git -C` goes on up and answers for whatever holds this one. A
// repository nested in the checkout (.git anywhere below its root, a submodule's included) also keeps
// it: `git status` cannot see the commits in one that is ignored, and they would go with the directory.
// checkoutHasNothingToLose looks for one in the dependency directories, which this does not enter. So does
// any error. A file gone between listing and reading was being written or removed just then.
//
// The walk stops at the first recent write. With no idle time to wait out, as gcResumableCheckouts asks, only
// a write since the walk began is recent, so it reads the whole checkout: on a host with 157 checkouts at a
// load of about 20, reading all of them took 49 to 101 seconds. So the sweep walks only the checkouts it is
// about to take, oldest first (checkoutLastActivity), never all of them.
func checkoutIdleSince(path string, idle time.Duration) (time.Time, bool) {
	if info, err := os.Lstat(filepath.Join(path, ".git")); err != nil || !info.Mode().IsRegular() {
		return time.Time{}, false
	}
	cutoff := time.Now().Add(-idle)
	var newest time.Time
	err := filepath.WalkDir(path, func(entry string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Name() == ".git" {
			if filepath.Dir(entry) == path {
				return nil
			}
			return errKeepCheckout
		}
		if checkoutDependencyDirs[d.Name()] {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if info.ModTime().After(cutoff) {
			return errKeepCheckout
		}
		if info.ModTime().After(newest) {
			newest = info.ModTime()
		}
		return nil
	})
	return newest, err == nil
}

// holdsRepository says whether a repository is nested anywhere under dir, or that it cannot say.
func holdsRepository(dir string) bool {
	err := filepath.WalkDir(dir, func(_ string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Name() == ".git" {
			return errKeepCheckout
		}
		return nil
	})
	return err != nil
}

// checkoutHasNothingToLose asks git whether everything in a checkout exists somewhere else or can be made
// again, and whether it would come back as it is. It stands on branch, the one its session comes back on,
// with its fork point recorded, no operation half done, nothing uncommitted, unpushed or ignored but a
// reinstall or a rebuild's output. It only reads, and anything git cannot answer counts as no.
//
// inDependencies also looks for a repository nested in an ignored dependency directory, whose commits
// nothing else sees. That lists by far the most files in a checkout, which took a first look over 69 idle
// checkouts from about 28 seconds to between 33 and 88. So only the look at a checkout
// about to go asks it.
//
// branchKeeps, under a storage budget's floor (underBudgetFloor), counts a commit on branch as kept whether or
// not a remote has it: the branch and its commits stay in the repository when the checkout goes, and the
// checkout comes back from the branch (restoreAbsentCheckout), a park checkpoint undone as on any resume.
func checkoutHasNothingToLose(path, branch string, inDependencies, branchKeeps bool) bool {
	return checkoutHasNothingToLoseReason(path, branch, inDependencies, branchKeeps) == ""
}

// checkoutHasNothingToLoseReason is checkoutHasNothingToLose with the conservative reason an
// on-demand reclaim reports. An empty reason means every existing safety check passed.
func checkoutHasNothingToLoseReason(path, branch string, inDependencies, branchKeeps bool) string {
	ctx, cancel := context.WithTimeout(context.Background(), checkoutProbeTimeout)
	defer cancel()
	gitDir, err := gitPathOut(gitCtx(ctx, path, "rev-parse", "--absolute-git-dir"))
	if err != nil || gitDir == "" {
		return "not-a-worktree"
	}
	// Per-worktree state in that directory goes with the checkout: somebody's lock on it, and every
	// half-done operation, some of which leave nothing for `git status` to report.
	for _, name := range []string{"locked", "rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "sequencer"} {
		if _, err := os.Lstat(filepath.Join(gitDir, name)); !errors.Is(err, os.ErrNotExist) {
			return "git-operation-in-flight"
		}
	}
	// A resume checks out the session's branch (setupWorktree), and the control plane's Adopt settles a
	// checkout that moved to another (checkoutBelongsTo). A move only the checkout knows about would
	// be lost, with what it would have told a person.
	head, err := gitCtx(ctx, path, "symbolic-ref", "--quiet", "--short", "HEAD")
	if err != nil || head != branch {
		return "branch-mismatch"
	}
	// Without this a resume falls back on the merge-base with the shared checkout's HEAD, which is not
	// the fork point of a branch forked from anything else (resolveBaseSha).
	if _, err := gitCtx(ctx, path, "rev-parse", "--verify", "--quiet", baseRefName(filepath.Base(path))); err != nil {
		return "base-ref-missing"
	}
	// Any line but an ignored entry on the lists is something that exists nowhere else. A name git has to
	// quote is off the lists too, and only keeps a checkout that could have gone. --untracked-files is
	// spelled out because a repository's own configuration can turn that answer off:
	// status.showUntrackedFiles=no reads a checkout full of new files as clean.
	//
	// --ignored=matching and not plain --ignored, which walks every ignored directory to see what is in it
	// (over 159 checkouts here 55 seconds against 7, and 12 for the slowest), and calls a
	// directory holding nothing but ignored files by that directory's name, which may be one on the lists.
	status, err := gitCtx(ctx, path, "status", "--porcelain", "--ignored=matching", "--untracked-files=normal")
	if err != nil {
		return "status-unknown"
	}
	for _, line := range strings.Split(status, "\n") {
		if line == "" {
			continue
		}
		entry, ignored := strings.CutPrefix(line, "!! ")
		name := filepath.Base(strings.TrimSuffix(entry, "/"))
		if !ignored {
			return "dirty"
		}
		if !checkoutIgnoredEntryIsDisposable(entry) {
			return "unregenerable-files"
		}
		if inDependencies && checkoutDependencyDirs[name] && holdsRepository(filepath.Join(path, entry)) {
			return "nested-repository"
		}
	}
	// `git status` says nothing about a file marked assume-unchanged or skip-worktree, whatever has been
	// done to it. Anything but H in this listing is one, except a skip-worktree path with nothing on disk,
	// which is how a sparse checkout leaves a path out: what it holds is in the index, and status reads that.
	// -z, so that a name git would quote is looked for on disk as it is.
	tracked, err := gitCtx(ctx, path, "ls-files", "-v", "-z")
	if err != nil {
		return "index-unknown"
	}
	for _, line := range strings.Split(tracked, "\x00") {
		if line == "" || line[0] == 'H' {
			continue
		}
		if name, ok := strings.CutPrefix(line, "S "); ok && checkoutAbsent(filepath.Join(path, name)) {
			continue
		}
		return "index-flags"
	}
	// With no remote this counts all of history, so a repository with nowhere to push to keeps them. With
	// branchKeeps, the session's branch is one of the places that keep them.
	kept := []string{"rev-list", "--count", "HEAD", "--not", "--remotes"}
	if branchKeeps {
		kept = append(kept, "refs/heads/"+branch)
	}
	unpushed, err := gitCtx(ctx, path, kept...)
	if err != nil {
		return "unpushed-unknown"
	}
	if unpushed != "0" {
		return "unpushed"
	}
	return ""
}

// checkoutDriven reports whether anything of this session is at work in this process: a turn, a resident
// engine, a job, or a takeover, a finalization or a supervisor being retired behind the operation fence.
// A merge or commit under way is the fence's to find out (reclaimResumableCheckout).
//
// It is narrower than ids() on purpose. A cold supervisor is none of those: it holds no permit and no
// engine and waits for a claim, and after a restart nearly every resting session has one (a restart
// of this host's runner on 2026-11-01 registered 144 of them, for 160 checkouts). Its checkout comes
// back when the claim does (restoreAbsentCheckout).
func (p *sessionPool) checkoutDriven(id string) bool {
	if p.previewMounts.protectsCheckout(id) {
		return true
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := p.sessions[id]; s != nil && (s.active || s.resident) {
		return true
	}
	if len(p.bgJobs[id]) > 0 || len(p.hostless[id]) > 0 {
		return true
	}
	state := p.worktreeOps[id]
	return state != nil && state.fenced
}

// restingSession is a session at rest whose checkout gcResumableCheckouts may judge.
type restingSession struct {
	branch string // the one its next message brings the checkout back on
	ended  bool   // it is over, though not Completed: nobody is waiting on its checkout
}

// worktreesResumable asks the sweep's question and reads the other half of the answer: which of these
// sessions are at rest on this runner, each with the branch it would come back on, as opposed to removable, which no
// longer have a use for a checkout at all. Those are the ones a message would resume, and the ones that are over,
// whether or not one would. An ended session with no branch is left out: nothing could bring its checkout back. A
// control plane too old to answer leaves the fields out, and nothing is resumable (see docs/runner-troubleshooting.md).
func (t *Transport) worktreesResumable(ids []string) (map[string]restingSession, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	r, err := t.worktreesJudgement(ids)
	if err != nil {
		return nil, err
	}
	resting := make(map[string]restingSession, len(r.Resumable))
	for _, session := range r.Resumable {
		resting[session.ID] = restingSession{branch: session.Branch}
	}
	for _, session := range r.Ended {
		if session.Branch != "" {
			resting[session.ID] = restingSession{branch: session.Branch, ended: true}
		}
	}
	return resting, nil
}

// gcResumableCheckouts is the second half of a sweep. It reclaims the checkouts of sessions that can resume, those of
// ended sessions first and the oldest first within each, while the disk is still under its floor after gcWorktrees or
// more than maxRetainedResumableCheckouts of them are on disk, and stops once neither holds. Ended ones go first because
// nobody is waiting on them, and by the same rule, because nobody marked them Completed: a message may still resume
// one, and what only its checkout holds would be gone. A session comes back from one of these with a new checkout of its branch,
// so what it loses is installed dependencies and build output, which a reinstall and a rebuild put back. Nothing that
// exists nowhere else goes.
//
// A checkout goes only if all of these hold: the control plane answers that its session is resumable
// (worktreesResumable; that half is the only thing asked of it), nothing of the session is at work here
// (checkoutDriven), no process or mount is in it (occupiedCheckouts), nothing was written in it while the sweep read it
// (checkoutIdleSince) and it has nothing to lose (checkoutHasNothingToLose), a commit on the session's own branch
// counting as kept: the branch and its commits stay in the repository when the checkout goes, and the checkout comes
// back from the branch. All of that is asked again immediately before it goes. These were a storage budget's rules
// until 2026-11-23; a machine's own floor asked for two weeks unwritten and a remote for every commit as well, and as
// the runner pushes no session branch, that kept nearly every resting checkout that did any work.
//
// "Oldest" is checkoutLastActivity, which costs two stats, and not the newest write in the checkout, which costs a walk
// of all of it: the sweep walks a checkout only when it is about to take it, never all of them.
//
// Its budget (resumableSweepBudget) starts with the first checkout that goes, or that could not be judged or taken, and
// once it is spent the sweep stops between two checkouts. The next sweep judges what is left afresh, which starts with
// the oldest. A checkout the rule keeps does not count: that time takes nothing off the disk, and if it stopped a sweep
// it would stop the next at the same checkouts, and what is behind them would never be reached.
//
// It reports whether it looked and found nothing: the rule kept every checkout and the disk is still under its floor.
// A git command that failed or timed out on a checkout is the rule keeping it (checkoutHasNothingToLose), and a look it
// could not finish is not this (reclaimResumableCheckout). With that it answers the reading that found the disk still
// under its floor, which says how long the wait that follows is (worktreeSweeper.sweepResumable). Over the cap alone
// it never reports nothing found, so it waits for nothing: what it re-reads each sweep is the checkouts past the cap
// that the rule kept.
// checkoutHasNothingToLoseFn and checkoutIdleSinceFn are swappable in tests to assert that
// gcResumableCheckouts never probes the next candidate once resumableSweepBudget is spent.
var (
	checkoutHasNothingToLoseFn = checkoutHasNothingToLose
	checkoutIdleSinceFn        = checkoutIdleSince
)

func gcResumableCheckouts(t *Transport, pool *sessionPool, pressure worktreeGCPressure) (bool, worktreeGCPressure) {
	pressure = pressure.again()
	root := worktreesDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return false, pressure
	}
	var names []string
	for _, e := range entries {
		if e.IsDir() && !isScratchCheckoutName(e.Name()) && !strings.HasPrefix(e.Name(), reclaimingCheckoutPrefix) && !pool.checkoutDriven(e.Name()) {
			names = append(names, e.Name())
		}
	}
	if !pressure.belowGCWatermark() && len(names) <= maxRetainedResumableCheckouts {
		return false, pressure
	}
	resumable, err := t.worktreesResumable(names)
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping every resumable checkout:", err)
		return false, pressure
	}
	// resting counts the checkouts on disk the control plane called resumable, the ones the cap is on.
	resting := 0
	for _, name := range names {
		if _, ok := resumable[name]; ok {
			resting++
		}
	}
	if !pressure.belowGCWatermark() && resting <= maxRetainedResumableCheckouts {
		return false, pressure
	}
	occupied, err := occupiedCheckouts(root)
	if err != nil {
		logln("gc: cannot tell what else is in a checkout here, keeping every resumable checkout:", err)
		return false, pressure
	}
	type candidate struct {
		name    string
		session restingSession
		active  time.Time
	}
	var candidates []candidate
	for _, name := range names {
		if session, ok := resumable[name]; ok && !occupied[name] {
			candidates = append(candidates, candidate{name: name, session: session, active: checkoutLastActivity(filepath.Join(root, name))})
		}
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		if a, b := candidates[i].session.ended, candidates[j].session.ended; a != b {
			return a
		}
		return candidates[i].active.Before(candidates[j].active)
	})
	// spending is when the first checkout began that went, or that could not be judged or taken. It stays zero for
	// as long as the rule has kept every one.
	var spending time.Time
	// look takes the checkout if the rule lets it go, holding it throughout (checkout_hold.go). stop is the budget spent.
	look := func(i int, c candidate) (taken, stop bool) {
		// Check the sweep budget before probing the next candidate so a slow git/walk probe is
		// never started once the budget is already spent.
		if !spending.IsZero() {
			if elapsed := pool.clock.Now().Sub(spending); elapsed >= resumableSweepBudget {
				logln(fmt.Sprintf("gc: stopping this sweep of resumable checkouts after %s, its budget is %s; the next sweep goes on with the oldest of the %d left",
					elapsed.Round(time.Second), resumableSweepBudget, len(candidates)-i))
				return false, true
			}
		}
		release, ok := pool.holdCheckoutForSweep(c.name)
		if !ok {
			return false, false
		}
		defer release()
		if pool.checkoutDriven(c.name) {
			return false, false // it has started since the candidates were listed
		}
		// The first look, git's questions before the walk, which reads the whole checkout.
		path := filepath.Join(root, c.name)
		if !checkoutHasNothingToLoseFn(path, c.session.branch, false, true) {
			return false, false
		}
		if _, idle := checkoutIdleSinceFn(path, 0); !idle {
			return false, false
		}
		now := pool.clock.Now()
		taken, err := reclaimResumableCheckout(t, pool, root, c.name, pressure.storage, resumableReclaimReason(pressure))
		release()
		if (taken || err != nil) && spending.IsZero() {
			spending = now
		}
		return taken, false
	}
	for i, c := range candidates {
		taken, stop := look(i, c)
		if stop || pool.sweepingStopped() {
			return false, pressure
		}
		if !taken {
			continue
		}
		resting--
		if pressure = pressure.again(); !pressure.belowGCWatermark() && resting <= maxRetainedResumableCheckouts {
			return false, pressure
		}
	}
	if !spending.IsZero() {
		return false, pressure
	}
	pressure = pressure.again()
	return pressure.belowGCWatermark(), pressure
}

// resumableReclaimReason says why gcResumableCheckouts takes a checkout on this reading.
func resumableReclaimReason(p worktreeGCPressure) string {
	switch {
	case p.underBudgetFloor():
		return "under the storage budget's floor"
	case p.belowFloor():
		return "under the free-space floor"
	case p.belowGCWatermark():
		return "under the free-space high watermark"
	default:
		return fmt.Sprintf("over the cap of %d resting checkouts", maxRetainedResumableCheckouts)
	}
}

// checkoutLastActivity is when a checkout was last worked in, as far as two stats can tell: the newer of its directory's
// modification time and that of its HEAD's reflog, which every commit the runner makes at the end of a turn writes.
// Not the index, which a `git status` may rewrite, the sweep's own included. A time it cannot read is the zero time,
// sorted as oldest: the sweep's rule still has to let the checkout go.
func checkoutLastActivity(path string) time.Time {
	var newest time.Time
	if info, err := os.Stat(path); err == nil {
		newest = info.ModTime()
	}
	dotGit, err := os.ReadFile(filepath.Join(path, ".git"))
	if err != nil {
		return newest
	}
	gitDir, ok := strings.CutPrefix(strings.TrimSpace(string(dotGit)), "gitdir: ")
	if !ok {
		return newest
	}
	if !filepath.IsAbs(gitDir) {
		gitDir = filepath.Join(path, gitDir)
	}
	if info, err := os.Stat(filepath.Join(gitDir, "logs", "HEAD")); err == nil && info.ModTime().After(newest) {
		newest = info.ModTime()
	}
	return newest
}

// reclaimResumableCheckout judges one checkout a second time and removes it. The session's branch stays,
// and so does its base ref: unlike a finished session's, its next diff still needs that fork point, and
// the merge-base a resume would otherwise heal it from is wrong for a branch forked from anything but
// the shared checkout's HEAD (resolveBaseSha).
//
// A merge or commit is kept out by the fence for as long as this takes, and a claim's start by the hold on the
// checkout, which the caller has (checkout_hold.go).
//
// False with no error is the rule keeping it. An error says this checkout could not be judged or taken at all,
// which is no answer about it and starts no wait: on a disk too full to write the mark, the next sweep may be able to.
//
// Under a storage budget, storage counts the checkout's bytes once it is gone (checkoutStorage.removing); nil counts
// nothing. reason is why it goes, for the log (resumableReclaimReason).
func reclaimResumableCheckout(t *Transport, pool *sessionPool, root, name string, storage *checkoutStorage, reason string) (bool, error) {
	return reclaimResumableCheckoutWithBranchPolicy(t, pool, root, name, storage, reason, true)
}

// reclaimResumableCheckoutWithBranchPolicy applies the same fenced reclamation with the caller's
// choice of whether the session branch alone preserves commits (scheduled GC), or a remote must
// preserve them too (manual reclaim).
func reclaimResumableCheckoutWithBranchPolicy(t *Transport, pool *sessionPool, root, name string, storage *checkoutStorage, reason string, branchKeeps bool) (bool, error) {
	if pool.checkoutDriven(name) {
		return false, nil
	}
	operation, endFence := pool.beginWorktreeTakeover(name)
	defer endFence()
	if operation != nil {
		return false, nil
	}
	answer, err := t.worktreesResumable([]string{name})
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping checkout", name+":", err)
		return false, err
	}
	session, ok := answer[name]
	if !ok {
		return false, nil
	}
	branch := session.branch
	occupied, err := occupiedCheckouts(root)
	if err != nil {
		return false, err
	}
	if occupied[name] {
		return false, nil
	}
	path := filepath.Join(root, name)
	lastWrite, idle := checkoutIdleSince(path, 0)
	if !idle || !checkoutHasNothingToLose(path, branch, true, branchKeeps) {
		return false, nil
	}
	if _, err := git(path, "update-ref", absentRefName(name), "refs/heads/"+branch); err != nil {
		logln("gc: keeping checkout", name+": marking it reclaimed failed:", err)
		return false, err
	}
	repo := gitCommonDir(path)
	if _, err := vacateWorktreeForDeletion(path, worktreeDeleteOptions{
		repoDir: repo,
		storage: storage,
	}); err != nil {
		_, _ = git(path, "update-ref", "-d", absentRefName(name))
		logln("gc: keeping checkout", name+": moving it aside failed:", err)
		return false, err
	}
	endFence()
	kind := "resumable"
	if session.ended {
		kind = "ended"
	}
	logln(fmt.Sprintf("gc: reclaimed checkout %s — %s session, clean, its work on its branch, last written %s ago, no process or job in it; %s; its branch and base ref are kept",
		name, kind, humanDuration(time.Since(lastWrite)), reason))
	return true, nil
}

// absentRefName marks a session whose checkout the runner knows to be away: gcResumableCheckouts took it, or
// a restart found it gone and left it so (leaveCheckoutAbsent). It lasts until the checkout is back. All it
// decides is that ending the session is not an alarm (finalizeWorktree): a checkout that goes from under a
// supervisor standing on it, with nothing to say so, may have held work, and goes on being reported.
func absentRefName(sessionID string) string {
	return "refs/orbit-absent/" + decodeSessionID(sessionID)
}

// restoreBranchOfAbsentCheckout puts back the branch of a session whose checkout is away (absentRefName) when something
// deleted it meanwhile. Nothing in the runner deletes or prunes a session's branch, but an agent or a person working in
// the same repository can: git refuses `git branch -D` of a branch checked out somewhere, and with the checkout gone it
// no longer does. The commits are not lost, since the absent ref points where the branch did when the checkout went.
// Without the branch, though, the checkout could not come back on it (restoreAbsentCheckout), and a claim would start
// the session on a new branch instead (setupWorktree). A branch that is there is left as it is.
func restoreBranchOfAbsentCheckout(repoRoot, sessionID, branch string) {
	if branch == "" || branchExists(repoRoot, branch) {
		return
	}
	tip, err := git(repoRoot, "rev-parse", "--verify", "--quiet", absentRefName(sessionID)+"^{commit}")
	if err != nil || tip == "" {
		return
	}
	if _, err := git(repoRoot, "branch", branch, tip); err != nil {
		logln(fmt.Sprintf("session %s — its branch %s is gone while its checkout is away, and putting it back at %s failed: %v", sessionID, branch, shortSha(tip), err))
		return
	}
	logln(fmt.Sprintf("session %s — its branch %s was gone while its checkout was away; put it back at %s, where it stood when the checkout went", sessionID, branch, shortSha(tip)))
}

// checkoutAbsent reports that nothing stands at path.
func checkoutAbsent(path string) bool {
	_, err := os.Lstat(path)
	return errors.Is(err, os.ErrNotExist)
}

// leaveCheckoutAbsent is what setupCheckout does for a session at rest whose branch exists and whose checkout
// is not on disk, whatever took it: it describes that checkout to the supervisor and does not make it. A
// restart registers a cold supervisor for every resting session, and making them here puts each one back, with
// a fresh modification time on every file so that gcResumableCheckouts cannot come back for two weeks. A restart on
// 2026-11-03 made 58 on one host, 67 GB of its disk, and on another undid the removal of 135 by hand.
// The session's next claim makes it (restoreAbsentCheckout).
func leaveCheckoutAbsent(job *ClaimedSession, repoRoot, wtPath, execDir, base string) string {
	state := worktreeState(wtPath)
	if base != "" {
		_, _ = git(repoRoot, "update-ref", baseRefName(job.SessionID), base)
	}
	if _, err := git(repoRoot, "update-ref", absentRefName(job.SessionID), "refs/heads/"+job.Branch); err != nil {
		logln(fmt.Sprintf("session %s — could not record that its checkout is away, so ending it before its next turn reports a capture failure it did not have: %v", job.SessionID, err))
	}
	job.WT = &Worktree{Path: wtPath, Branch: job.Branch, BaseSha: base, RepoDir: repoRoot, Session: job.SessionID}
	job.IsolationStatus = isoWorktree
	if state == NonGitResidue {
		logln(fmt.Sprintf("session %s — non-git residue at %s; its checkout stays away until its next turn (branch %s)", job.SessionID, wtPath, job.Branch))
	} else {
		logln(fmt.Sprintf("session %s — its checkout is not on disk and stays away until its next turn (branch %s)", job.SessionID, job.Branch))
	}
	return execDir
}

// absentCheckout is the checkout this session's supervisor stands on, when that is not a valid
// worktree on disk: nothing at its path, or non-git residue there that a partial removal left
// behind. An engine woken in one of those works in a directory that holds none of the session's
// files. Nil otherwise.
func (p *sessionPool) absentCheckout(id string) *Worktree {
	p.mu.Lock()
	var wt *Worktree
	if s := p.sessions[id]; s != nil && s.job != nil {
		wt = s.job.WT
		if wt == nil && isCandidateCommit(s.job) {
			wt = s.job.Detached
		}
	}
	p.mu.Unlock()
	if wt == nil || worktreeState(wt.Path) == ValidWorktree {
		return nil
	}
	return wt
}

// refuseSupervisorCheckout makes the refusal the supervisor's own, where activatePrepared carries it onto
// the claim it activates: its engine would otherwise fail to start in a directory that is not there,
// which says nothing of why.
func (p *sessionPool) refuseSupervisorCheckout(id string, refusal *SourcePinRefusal) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := p.sessions[id]; s != nil && s.job != nil {
		s.job.SourceRefusal = refusal
	}
}

// recordCheckoutCreation makes how the supervisor's checkout came back its own, which activatePrepared carries onto
// the claim it activates, as it carries the checkout itself.
func (p *sessionPool) recordCheckoutCreation(id, how string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if s := p.sessions[id]; s != nil && s.job != nil {
		s.job.CheckoutCreation = how
	}
}

// restoreAbsentCheckout puts back the checkout of a session whose claim is about to wake its supervisor,
// whatever took it. Everything else that supervisor knows about the checkout still stands, and the caller
// holds the checkout (checkout_hold.go), so no sweep takes it meanwhile. A checkout that cannot come back ends the run with
// the reason (the run's next message tries again), and never runs it anywhere else.
func restoreAbsentCheckout(pool *sessionPool, job *ClaimedSession) {
	wt := pool.absentCheckout(job.SessionID)
	if wt == nil {
		return
	}
	if isCandidateCommit(job) {
		// Detached at its pin, with no branch to come back from: made as a first claim makes it.
		setupCandidateCommitWorktree(job, wt.RepoDir, false)
		if job.checkoutContext().Err() != nil {
			return
		}
		pool.refuseSupervisorCheckout(job.SessionID, job.SourceRefusal)
		pool.recordCheckoutCreation(job.SessionID, job.CheckoutCreation)
		if job.SourceRefusal == nil {
			syncManagedVolume("the session's checkout", wt.Path)
		}
		return
	}
	branch := job.Branch
	if branch == "" {
		branch = wt.Branch
	}
	if worktreeState(wt.Path) == NonGitResidue {
		if err := moveAsideNonGitResidue(job.SessionID, wt.Path, wt.RepoDir); err != nil {
			refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("the session's checkout could not be restored from %s: %v", branch, err))
			pool.refuseSupervisorCheckout(job.SessionID, job.SourceRefusal)
			return
		}
	}
	// Whatever took the checkout may have left git believing it is still there.
	_, _ = git(wt.RepoDir, "worktree", "prune")
	restoreBranchOfAbsentCheckout(wt.RepoDir, job.SessionID, branch)
	cloned, err := addSessionCheckoutCtx(job.checkoutContext(), job.SessionID, wt.RepoDir, wt.Path, wt.baseSha(), wt.Path, branch)
	if err != nil {
		if job.checkoutContext().Err() != nil {
			return
		}
		refuseSourceWorktree(job, sourceRefusalCheckoutFailed, fmt.Sprintf("the session's checkout could not be restored from %s: %v", branch, err))
		pool.refuseSupervisorCheckout(job.SessionID, job.SourceRefusal)
		return
	}
	job.SourceRefusal = nil
	pool.refuseSupervisorCheckout(job.SessionID, nil)
	job.CheckoutCreation = checkoutCreation(cloned)
	pool.recordCheckoutCreation(job.SessionID, job.CheckoutCreation)
	_, _ = git(wt.RepoDir, "update-ref", "-d", absentRefName(job.SessionID))
	logln(fmt.Sprintf("session %s — restored its checkout %s (branch %s)", job.SessionID, wt.Path, branch))
	uncommitParkCheckpoint(wt)
	syncManagedVolume("the session's checkout", wt.Path)
}

// absentCheckoutNotice is what `orbit resume` says instead of failing to start in workDir, the
// checkout of this session that is not on disk, and "" for any other directory. The session's next
// message brings the checkout back (setupWorktree, restoreAbsentCheckout).
func absentCheckoutNotice(sessionID, workDir string) string {
	checkout := filepath.Join(worktreesDir(), sessionID)
	if workDir != checkout && !strings.HasPrefix(workDir, checkout+string(filepath.Separator)) {
		return ""
	}
	if worktreeState(checkout) == ValidWorktree {
		return ""
	}
	return fmt.Sprintf("this session's checkout is not on this machine (%s): the runner removes an idle session's checkout when the disk is short, and keeps its branch. "+
		"Its next message brings the checkout back: `orbit session send %s --message TEXT --resume-if-ended`, then run `orbit resume %s` again",
		workDir, publicID(sessionID), publicID(sessionID))
}

// worktreesRemovableBatch is how many ids the control plane judges in one worktrees-removable call.
const worktreesRemovableBatch = 1000

// worktreesRemovableInBatches asks worktreesRemovable about every id, a batch at a time, because the
// control plane reads only the first 1000 of a request. Any failed batch fails the whole question:
// a sweep keeps what it could not confirm.
func worktreesRemovableInBatches(t *Transport, ids []string) ([]string, error) {
	var removable []string
	for len(ids) > 0 {
		batch := ids[:min(len(ids), worktreesRemovableBatch)]
		ids = ids[len(batch):]
		got, err := t.worktreesRemovable(batch)
		if err != nil {
			return nil, err
		}
		removable = append(removable, got...)
	}
	return removable, nil
}

// gcUploads removes per-session attachment scratch dirs (writeUpload) of sessions the control plane
// says are over. A session missing from the pool is not gone: a dormant one is not in it, and its
// uploads stay until the server calls it removable (the same answer that frees its checkout). A query
// that fails keeps every directory. Uploads live outside the worktree, so they get their own sweep.
func gcUploads(t *Transport, live map[string]bool) {
	entries, err := os.ReadDir(uploadsRootDir())
	if err != nil {
		return
	}
	var ids []string
	for _, e := range entries {
		if !e.IsDir() || live[e.Name()] {
			continue
		}
		ids = append(ids, e.Name())
	}
	removable, err := worktreesRemovableInBatches(t, ids)
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping all uploads dirs:", err)
		return
	}
	for _, id := range removable {
		// Only a name this sweep asked about, never a path the reply made up.
		if !slices.Contains(ids, id) {
			continue
		}
		_ = os.RemoveAll(filepath.Join(uploadsRootDir(), id))
		logln("gc: removed orphan uploads dir", id)
	}
}
