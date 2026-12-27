package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Cross-workspace SubAgents, the runner's two halves (docs/subagent-design.md §10.2, §10.3).
//
// The target: a runner whose heartbeat lists a remote run (remoteSubagentRuns) claims it for one of its workspaces,
// makes a temporary detached worktree of that workspace's workDir at its own HEAD (outside the workDir, under this
// machine's ~/.orbit), runs the child engine there exactly as a same-machine SubAgent runs (child mode, preamble,
// definition, permission rules: the subagentChildRunners), relays its events to the server, and removes the worktree
// at the end. A claim marked inPlace (a read-only run on a work dir that is not a git repository) runs the child in the
// workDir itself, read-only, and makes and removes no worktree. The result is text only: when the child changed anything, the runner says what it discarded
// (discardedChangesLine). The run's conversation is kept after it ends (remoteSubagentKeep), so a claim that names it
// in resumeOf continues it, in a new worktree at the same path, which is where the engine looks for it. A run the heartbeat says to stop (stopSubagentRunIds) is stopped with the same grace a
// same-machine SubAgent gets; a run this process was hosting when it stopped is reported INTERRUPTED, by the stop
// itself or, after a crash, by the next process from the record it left (recoverRemoteSubagents).
//
// The parent: a delegate call the server placed on another workspace is answered without an exec. The parent's
// runner starts no child; it reads the relayed events and writes them into the session's stream, which only it
// numbers, until the run ends (followRemoteSubagent).

// subagentRemoteResumeCapabilityV1 declares that this runner keeps a remote run's conversation and continues it on a
// claim's resumeOf: @orbit/shared's SUBAGENT_REMOTE_RESUME_V1. The server refuses a resume for a runner without it.
const subagentRemoteResumeCapabilityV1 = "subagent-remote-resume/v1"

// subagentRemoteInPlaceCapabilityV1 declares that this runner runs a read-only remote SubAgent in a work dir that is
// not a git repository, in that directory itself, on a claim's inPlace: @orbit/shared's SUBAGENT_REMOTE_IN_PLACE_V1.
// The server places no such run on a runner without it.
const subagentRemoteInPlaceCapabilityV1 = "subagent-remote-in-place/v1"

// subagentStopParent is why the target stops a remote run: its parent session stopped it or ended.
const subagentStopParent = "parent_stopped"

// remoteSubagentRecord is what the target keeps on disk while it hosts a remote run, so the next process cleans up
// and reports a run this one was hosting when it died.
type remoteSubagentRecord struct {
	RunID   string `json:"runId"`
	WorkDir string `json:"workDir"`
	// Tree is the temporary worktree the run works in; "" for a run in place, which works in WorkDir and must never
	// have it removed.
	Tree    string `json:"tree"`
	InPlace bool   `json:"inPlace,omitempty"`
	// The conversation a resume continues: its engine, the engine's id for it, and the directory holding the engine's
	// state for it. A resume runs in Tree again, which may be another run's directory's, and so may StateDir be.
	Engine        string `json:"engine,omitempty"`
	EngineSession string `json:"engineSession,omitempty"`
	StateDir      string `json:"stateDir,omitempty"`
	// Ended is set once the run is over: the record stays only for a resume, until remoteSubagentKeep has passed.
	Ended bool `json:"ended,omitempty"`
}

// remoteSubagentKeep is how long an ended remote run's conversation is kept after its last run for a resume.
const remoteSubagentKeep = 7 * 24 * time.Hour

// maxRetainedRemoteSubagents caps how many idle ended remote SubAgent conversations a roomy disk keeps, oldest
// last-used evicted first, so an unconfigured disk floor or high run volume inside 7 days stays bounded.
const maxRetainedRemoteSubagents = 64

// orphanRemoteSubagentGrace protects a freshly created <runId>/ directory before its run.json is written.
const orphanRemoteSubagentGrace = 10 * time.Minute

// remoteSubagentGCMu serializes recoverRemoteSubagents, scheduled sweeps, and makeRoom sweeps.
var remoteSubagentGCMu sync.Mutex

// readRemoteSubagentRecord reads the record a remote run left in its directory.
func readRemoteSubagentRecord(runID string) (remoteSubagentRecord, bool) {
	var rec remoteSubagentRecord
	raw, err := os.ReadFile(filepath.Join(remoteSubagentDir(runID), "run.json"))
	if err != nil || json.Unmarshal(raw, &rec) != nil {
		return remoteSubagentRecord{}, false
	}
	return rec, true
}

// endRemoteSubagentRecord keeps an ended run's directory for a resume when it holds a conversation, else removes it.
func endRemoteSubagentRecord(dir string, rec remoteSubagentRecord) {
	if rec.EngineSession == "" {
		_ = removeAllForce(dir)
		return
	}
	rec.Ended = true
	_ = writeJSONFile(filepath.Join(dir, "run.json"), rec)
}

// remoteSubagentKeptScratchEntries are the entries directly under a conversation's stateDir (<runId>/scratch) that an
// engine needs to resume a finished remote SubAgent conversation. Per-spawn files (Claude's mcp.json, settings.json,
// orbit-plugin; OpenCode's opencode-*; Kimi's kimi-home overlay) are regenerated on resume.
var remoteSubagentKeptScratchEntries = map[string]bool{
	"meta.json":    true, // Codex layout, partition, codexHome, runtimeSessionId (resolveCodexStateDir)
	"codex-home":   true, // Credential-isolated Codex state + SQLite thread DB
	"codex-state":  true, // Legacy Codex state DB
	"orbit-skills": true, // Codex managed skill root
	"antigravity":  true, // Gemini dir: conversations/*.db, brain/*, config/, GEMINI.md
	"cursor":       true, // Cursor config/, data/, home/, shell wrapper, sandbox
	"dsh-home":     true, // Sealed DSH profile + orbit-owner.json + conversation state
}

// lstatRealDir reports whether path exists as a real directory (false for symlinks, files, or errors).
func lstatRealDir(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSymlink == 0 && info.IsDir()
}

// removeAllForce removes path without following a top-level symlink. If os.RemoveAll fails with fs.ErrPermission (e.g.
// 0555 Go module caches or read-only build artifacts), it makes real directories 0700 and regular files 0600 via
// filepath.WalkDir (never following symlinks) and retries os.RemoveAll, logging any remaining error.
func removeAllForce(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err == nil && (info.Mode()&os.ModeSymlink != 0 || !info.IsDir()) {
		err = os.Remove(path)
		if err != nil && errors.Is(err, fs.ErrPermission) && info.Mode()&os.ModeSymlink == 0 {
			_ = os.Chmod(path, 0o600)
			err = os.Remove(path)
		}
		if err == nil || errors.Is(err, os.ErrNotExist) {
			return nil
		}
		logln("cleanup: could not remove", path+":", err)
		return err
	}
	err = os.RemoveAll(path)
	if err == nil || errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if errors.Is(err, fs.ErrPermission) {
		_ = filepath.WalkDir(path, func(p string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				if lstatRealDir(p) {
					_ = os.Chmod(p, 0o700)
				}
				return nil
			}
			if d.Type()&os.ModeSymlink != 0 {
				return nil
			}
			if d.IsDir() {
				_ = os.Chmod(p, 0o700)
			} else if d.Type().IsRegular() {
				_ = os.Chmod(p, 0o600)
			}
			return nil
		})
		err = os.RemoveAll(path)
		if err == nil || errors.Is(err, os.ErrNotExist) {
			return nil
		}
	}
	logln("cleanup: could not remove", path+":", err)
	return err
}

// hasAntigravityBrainScratch reports whether scratchDir holds any antigravity/antigravity-cli/brain/*/scratch entry
// without following symlinks, so gcSubagentRuns only queries sessions that actually have scratch left to prune.
func hasAntigravityBrainScratch(scratchDir string) bool {
	if strings.TrimSpace(scratchDir) == "" {
		return false
	}
	geminiDir := filepath.Join(scratchDir, "antigravity")
	if !lstatRealDir(geminiDir) {
		return false
	}
	cliDir := filepath.Join(geminiDir, "antigravity-cli")
	if !lstatRealDir(cliDir) {
		return false
	}
	brainDir := filepath.Join(cliDir, "brain")
	if !lstatRealDir(brainDir) {
		return false
	}
	entries, err := os.ReadDir(brainDir)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		convDir := filepath.Join(brainDir, entry.Name())
		if !lstatRealDir(convDir) {
			continue
		}
		if _, err := os.Lstat(filepath.Join(convDir, "scratch")); err == nil {
			return true
		}
	}
	return false
}

// pruneAntigravityBrainScratch removes <scratchDir>/antigravity/antigravity-cli/brain/*/scratch and any leftover Google
// OAuth token copy (<scratchDir>/antigravity/antigravity-cli/antigravity-oauth-token). Every intermediate component is
// verified with lstatRealDir so a symlink never escapes scratchDir. When storage != nil, removed bytes are credited via
// storage.removing/done. Reports true if anything under brain/*/scratch was removed.
func pruneAntigravityBrainScratch(scratchDir string, storage *checkoutStorage) bool {
	if strings.TrimSpace(scratchDir) == "" {
		return false
	}
	geminiDir := filepath.Join(scratchDir, "antigravity")
	if !lstatRealDir(geminiDir) {
		return false
	}
	cliDir := filepath.Join(geminiDir, "antigravity-cli")
	if !lstatRealDir(cliDir) {
		return false
	}
	_ = removeAntigravityToken(geminiDir)
	brainDir := filepath.Join(cliDir, "brain")
	if !lstatRealDir(brainDir) {
		return false
	}
	entries, err := os.ReadDir(brainDir)
	if err != nil {
		return false
	}
	removed := false
	for _, entry := range entries {
		convDir := filepath.Join(brainDir, entry.Name())
		if !lstatRealDir(convDir) {
			continue
		}
		target := filepath.Join(convDir, "scratch")
		info, err := os.Lstat(target)
		if err != nil {
			continue
		}
		var removal checkoutRemoval
		if info.Mode()&os.ModeSymlink == 0 {
			removal = storage.removing(target)
		}
		if removeAllForce(target) == nil {
			removal.done()
			removed = true
		}
	}
	return removed
}

// pruneRemoteSubagentDir removes non-conversation entries from one run directory dir:
//   - Anything directly under dir except "run.json" and (when dir owns rec.StateDir) real directory "scratch"
//     (tearing down processes first if a leftover "tree" is present and !rec.InPlace).
//   - Anything directly under <dir>/scratch not in remoteSubagentKeptScratchEntries (using removeKimiHomeOverlay for
//     "kimi-home", and rejecting symlinks masquerading as kept directories), plus brain/*/scratch inside
//     <dir>/scratch/antigravity.
//
// Credits storage (when non-nil) for every removed path and reports whether anything was removed.
func pruneRemoteSubagentDir(dir string, rec remoteSubagentRecord, storage *checkoutStorage) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	scratch := filepath.Join(dir, "scratch")
	ownsState := rec.StateDir == "" || filepath.Clean(rec.StateDir) == filepath.Clean(scratch)
	removed := false
	for _, entry := range entries {
		name := entry.Name()
		p := filepath.Join(dir, name)
		if name == "run.json" {
			continue
		}
		if strings.HasPrefix(name, reclaimingCheckoutPrefix) && worktreeAsyncDeleter.tracks(p) {
			continue
		}
		if name == "scratch" && ownsState && lstatRealDir(p) {
			continue
		}
		if name == "tree" && !rec.InPlace && lstatRealDir(p) {
			teardownWorktreeProcesses(p)
		}
		info, err := os.Lstat(p)
		if err != nil {
			continue
		}
		var removal checkoutRemoval
		if info.Mode()&os.ModeSymlink == 0 {
			removal = storage.removing(p)
		}
		if removeAllForce(p) == nil {
			removal.done()
			removed = true
		}
	}
	if !ownsState || !lstatRealDir(scratch) {
		return removed
	}
	scratchEntries, err := os.ReadDir(scratch)
	if err != nil {
		return removed
	}
	for _, entry := range scratchEntries {
		name := entry.Name()
		p := filepath.Join(scratch, name)
		if remoteSubagentKeptScratchEntries[name] {
			if name == "meta.json" {
				if info, err := os.Lstat(p); err == nil && info.Mode().IsRegular() {
					continue
				}
			} else if lstatRealDir(p) {
				continue
			}
		}
		if name == "kimi-home" {
			_ = removeKimiHomeOverlay(p)
			if _, err := os.Lstat(p); errors.Is(err, os.ErrNotExist) {
				removed = true
				continue
			}
		}
		info, err := os.Lstat(p)
		if err != nil {
			continue
		}
		var removal checkoutRemoval
		if info.Mode()&os.ModeSymlink == 0 {
			removal = storage.removing(p)
		}
		if removeAllForce(p) == nil {
			removal.done()
			removed = true
		}
	}
	if pruneAntigravityBrainScratch(scratch, storage) {
		removed = true
	}
	return removed
}

// canonicalPathSpellings returns path's cleaned spelling plus its symlink-resolved spelling (falling back to resolving
// the parent directory when path itself no longer exists, so macOS /var -> /private/var still matches).
func canonicalPathSpellings(path string) []string {
	clean := filepath.Clean(path)
	if clean == "" || clean == "." {
		return nil
	}
	spellings := []string{clean}
	if eval, err := filepath.EvalSymlinks(clean); err == nil {
		eval = filepath.Clean(eval)
		if eval != clean {
			spellings = append(spellings, eval)
		}
	} else if parentEval, err := filepath.EvalSymlinks(filepath.Dir(clean)); err == nil {
		joined := filepath.Clean(filepath.Join(parentEval, filepath.Base(clean)))
		if joined != clean {
			spellings = append(spellings, joined)
		}
	}
	return spellings
}

// pathStrictlyUnder reports whether candidate is strictly beneath any prefix in prefixes (comparing both cleaned and
// symlink-resolved spellings).
func pathStrictlyUnder(candidate string, prefixes []string) bool {
	for _, cand := range canonicalPathSpellings(candidate) {
		for _, prefix := range prefixes {
			if strings.HasPrefix(cand, prefix+string(filepath.Separator)) {
				return true
			}
		}
	}
	return false
}

// sameCanonicalPath reports whether a and b share a cleaned or symlink-resolved spelling.
func sameCanonicalPath(a, b string) bool {
	as, bs := canonicalPathSpellings(a), canonicalPathSpellings(b)
	for _, x := range as {
		for _, y := range bs {
			if x == y {
				return true
			}
		}
	}
	return false
}

// listedGitWorktrees returns the worktree paths `git -C repoRoot worktree list --porcelain` reports, preferring `-z`
// and falling back to line-delimited output on Git < 2.36.
func listedGitWorktrees(repoRoot string) []string {
	var paths []string
	if out, err := gitNulOutput(repoRoot, "worktree", "list", "--porcelain", "-z"); err == nil {
		for _, rec := range strings.Split(string(out), "\x00") {
			if raw, ok := strings.CutPrefix(rec, "worktree "); ok {
				if p, err := gitPathOut(raw, nil); err == nil && p != "" {
					paths = append(paths, p)
				}
			}
		}
		return paths
	}
	out, err := git(repoRoot, "worktree", "list", "--porcelain")
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimRight(line, "\r")
		if raw, ok := strings.CutPrefix(line, "worktree "); ok {
			if p, err := gitPathOut(raw, nil); err == nil && p != "" {
				paths = append(paths, p)
			}
		}
	}
	return paths
}

// unregisterRemoteSubagentWorktrees cleans up any git worktrees of workDir registered anywhere inside roots (e.g.
// <runId>/tree, <runId>/verify-wt, <runId>/scratch/verify-wt, or brain/<id>/scratch/head), locked or not, without
// walking roots or running git inside untrusted SubAgent directories.
func unregisterRemoteSubagentWorktrees(workDir string, roots ...string) {
	workDir = strings.TrimSpace(workDir)
	if workDir == "" || len(roots) == 0 {
		return
	}
	repoRoot, err := gitPathOut(git(workDir, "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		return
	}
	var prefixes []string
	for _, r := range roots {
		if strings.TrimSpace(r) == "" {
			continue
		}
		prefixes = append(prefixes, canonicalPathSpellings(r)...)
	}
	if len(prefixes) == 0 {
		return
	}
	for _, wt := range listedGitWorktrees(repoRoot) {
		if sameCanonicalPath(wt, repoRoot) || !pathStrictlyUnder(wt, prefixes) {
			continue
		}
		teardownWorktreeProcesses(wt)
		_, _ = git(repoRoot, "worktree", "unlock", wt)
		_, _ = git(repoRoot, "worktree", "remove", "--force", wt)
		_ = removeAllForce(wt)
	}
	_, _ = git(repoRoot, "worktree", "prune")
}

// remoteSubagentOwnerDir returns the conversation-owning run directory under remoteSubagentsDir() when rec.StateDir
// belongs to another run's directory (a resumed run), or "" otherwise.
func remoteSubagentOwnerDir(dir string, rec remoteSubagentRecord) string {
	if rec.StateDir == "" {
		return ""
	}
	owner := filepath.Clean(filepath.Dir(rec.StateDir))
	if sameCanonicalPath(owner, dir) {
		return ""
	}
	if !pathStrictlyUnder(owner, canonicalPathSpellings(remoteSubagentsDir())) {
		return ""
	}
	return owner
}

// cleanupFinishedRemoteSubagent runs at the end of a hosted run (while takeTree(busy) is still held) and during startup
// crash recovery: removes rec.Tree (if !rec.InPlace), prunes dir and—when rec.StateDir lives under an earlier run's
// directory—that owner directory too, then unregisters any stray or locked git worktrees under them.
func cleanupFinishedRemoteSubagent(dir string, rec remoteSubagentRecord) {
	if !rec.InPlace && rec.Tree != "" {
		if rec.WorkDir != "" {
			removeRemoteSubagentTree(rec.WorkDir, rec.Tree)
		} else {
			teardownWorktreeProcesses(rec.Tree)
			_ = removeAllForce(rec.Tree)
		}
	}
	pruneRemoteSubagentDir(dir, rec, nil)
	roots := []string{dir}
	if owner := remoteSubagentOwnerDir(dir, rec); owner != "" {
		pruneRemoteSubagentDir(owner, rec, nil)
		roots = append(roots, owner)
	}
	if rec.WorkDir != "" {
		unregisterRemoteSubagentWorktrees(rec.WorkDir, roots...)
	}
}

type remoteSubagentMember struct {
	dir     string
	rec     remoteSubagentRecord
	hasRec  bool
	touched time.Time
}

type remoteSubagentGroup struct {
	root       string
	members    []remoteSubagentMember
	live       bool
	lastActive time.Time
}

// evictRemoteSubagentGroup removes every directory belonging to one conversation group, pointer directories before the
// state-owning root, crediting storage for each removed directory and unregistering any leftover git worktrees.
func evictRemoteSubagentGroup(g *remoteSubagentGroup, storage *checkoutStorage, reason string) {
	members := append([]remoteSubagentMember(nil), g.members...)
	sort.Slice(members, func(i, j int) bool {
		iRoot := sameCanonicalPath(members[i].dir, g.root)
		jRoot := sameCanonicalPath(members[j].dir, g.root)
		if iRoot != jRoot {
			return !iRoot
		}
		return members[i].dir < members[j].dir
	})
	workDirRoots := map[string][]string{}
	for _, m := range members {
		if m.hasRec && !m.rec.InPlace && m.rec.Tree != "" && lstatRealDir(m.rec.Tree) {
			teardownWorktreeProcesses(m.rec.Tree)
		}
		if m.hasRec && m.rec.WorkDir != "" {
			workDirRoots[m.rec.WorkDir] = append(workDirRoots[m.rec.WorkDir], m.dir)
		}
		removal := storage.removing(m.dir)
		if removeAllForce(m.dir) == nil {
			removal.done()
			logln("gc: removed the conversation of remote SubAgent", filepath.Base(m.dir), "—", reason)
		}
	}
	for wd, roots := range workDirRoots {
		unregisterRemoteSubagentWorktrees(wd, roots...)
	}
}

// gcRemoteSubagentConversations reconciles ~/.orbit/remote-subagents:
//   - Groups entries by shared conversation root (filepath.Dir(rec.StateDir) when inside remoteSubagentsDir(), else
//     the entry's own directory) and protects any group that is live in memory, has a non-ended member, or holds a
//     recent unreadable/missing run.json.
//   - Step A (TTL + count cap): evicts non-live groups past remoteSubagentKeep and oldest surplus past
//     maxRetainedRemoteSubagents.
//   - Step B (idle prune): prunes stray/non-conversation files (including Antigravity brain/*/scratch and pre-upgrade
//     leaks) from remaining non-live groups before evicting conversations.
//   - Step C (disk pressure): refreshes pressure via pressure.again() and evicts remaining non-live groups oldest
//     last-used first until back above the floor.
func gcRemoteSubagentConversations(now time.Time, pressure worktreeGCPressure) {
	remoteSubagentGCMu.Lock()
	defer remoteSubagentGCMu.Unlock()

	base := remoteSubagentsDir()
	entries, err := os.ReadDir(base)
	if err != nil {
		return
	}
	basePrefixes := canonicalPathSpellings(base)
	active := remoteSubagents.activeRootDirs()

	groupsByRoot := map[string]*remoteSubagentGroup{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Clean(filepath.Join(base, entry.Name()))
		info, statErr := os.Stat(filepath.Join(dir, "run.json"))
		rec, ok := readRemoteSubagentRecord(entry.Name())

		root := dir
		if ok && rec.StateDir != "" {
			cand := filepath.Clean(filepath.Dir(rec.StateDir))
			if pathStrictlyUnder(cand, basePrefixes) {
				root = cand
			}
		}

		var touched time.Time
		if statErr == nil {
			touched = info.ModTime()
		} else if dirInfo, err := entry.Info(); err == nil {
			touched = dirInfo.ModTime()
		}

		memberLive := active[dir] || active[root] ||
			(ok && !rec.Ended) ||
			(!ok && (touched.IsZero() || now.Sub(touched) < orphanRemoteSubagentGrace))

		g := groupsByRoot[root]
		if g == nil {
			g = &remoteSubagentGroup{root: root}
			groupsByRoot[root] = g
		}
		g.members = append(g.members, remoteSubagentMember{dir: dir, rec: rec, hasRec: ok, touched: touched})
		if memberLive {
			g.live = true
		}
		if touched.After(g.lastActive) {
			g.lastActive = touched
		}
	}

	var idle []*remoteSubagentGroup
	for _, g := range groupsByRoot {
		if !g.live {
			idle = append(idle, g)
		}
	}
	sort.Slice(idle, func(i, j int) bool {
		if !idle[i].lastActive.Equal(idle[j].lastActive) {
			return idle[i].lastActive.Before(idle[j].lastActive)
		}
		return idle[i].root < idle[j].root
	})

	// Step A: TTL expiry and retention count cap.
	kept := idle[:0]
	for _, g := range idle {
		if !g.lastActive.IsZero() && now.Sub(g.lastActive) >= remoteSubagentKeep {
			evictRemoteSubagentGroup(g, pressure.storage, "expired")
			continue
		}
		kept = append(kept, g)
	}
	if surplus := len(kept) - maxRetainedRemoteSubagents; surplus > 0 {
		for _, g := range kept[:surplus] {
			evictRemoteSubagentGroup(g, pressure.storage, "over the retention cap")
		}
		kept = kept[surplus:]
	}

	// Step B: prune stray files and brain/*/scratch on remaining idle groups before evicting conversations.
	for _, g := range kept {
		workDirRoots := map[string][]string{}
		for _, m := range g.members {
			if pruneRemoteSubagentDir(m.dir, m.rec, pressure.storage) {
				if m.hasRec && m.rec.WorkDir != "" {
					workDirRoots[m.rec.WorkDir] = append(workDirRoots[m.rec.WorkDir], m.dir)
				}
			}
		}
		for wd, roots := range workDirRoots {
			unregisterRemoteSubagentWorktrees(wd, roots...)
		}
	}

	// Step C: disk-pressure eviction, refreshing pressure first so space freed by gcWorktrees and Steps A–B counts.
	if len(kept) == 0 {
		return
	}
	pressure = pressure.again()
	for len(kept) > 0 && pressure.belowGCWatermark() {
		g := kept[0]
		kept = kept[1:]
		reason := "under the free-space floor"
		if !pressure.belowFloor() {
			reason = "under the free-space high watermark"
		}
		evictRemoteSubagentGroup(g, pressure.storage, reason)
		pressure = pressure.again()
	}
}

func remoteSubagentsDir() string { return filepath.Join(machineHome(), "remote-subagents") }

func remoteSubagentDir(runID string) string { return filepath.Join(remoteSubagentsDir(), runID) }

// remoteSubagentClaim is the server's answer to a claim (RemoteSubagentClaim).
type remoteSubagentClaim struct {
	SyncRef       string `json:"syncRef"`
	SyncBaseSHA   string `json:"syncBaseSha"`
	TargetMachine string `json:"targetWorkspaceMachineId"`
	Readonly      bool   `json:"readonly"`
	// ResumeOf is the earlier run of this runner whose conversation this one continues; "" for a new one.
	ResumeOf         string          `json:"resumeOf"`
	RunID            string          `json:"runId"`
	SessionID        string          `json:"sessionId"`
	ToolUseID        string          `json:"toolUseId"`
	WorkspaceID      string          `json:"workspaceId"`
	WorkDir          string          `json:"workDir"`
	Type             string          `json:"type"`
	DefinitionSource string          `json:"definitionSource"`
	Description      string          `json:"description"`
	Background       bool            `json:"background"`
	Prompt           string          `json:"prompt"`
	Exec             AgentExecConfig `json:"exec"`
	// ParentPermissionMode is the parent session's mode, which a read-only child's requests are answered by
	// (readonlySubagentAnswer); "" from a server that does not send it, when the child's own mode stands in.
	ParentPermissionMode string `json:"parentPermissionMode"`
	// InPlace runs the child read-only in WorkDir itself, which is not a git repository: no worktree is made.
	InPlace bool `json:"inPlace"`
	// NoMachineLogin and NoMachineSetup, of this machine, cf. ClaimedSession.
	NoMachineLogin bool `json:"noMachineLogin"`
	NoMachineSetup bool `json:"noMachineSetup"`
}

// remoteSubagentParent is the parent session's claim as far as a remote child needs one, and the child's exec:
// approvals are filed under the parent's id (the server lets this runner, the run's target, file them), and the
// server's exec is the child's engine and mode. The parent's mode is the one the claim names, as it was at the claim:
// a read-only child's requests are answered by it (readonlySubagentAnswer), and the child's Plan gate reads it, as a
// local child's reads the parent's socket — this machine hosts no socket for the parent session. A server that does
// not name it leaves the child's own mode in its place.
func remoteSubagentParent(claim remoteSubagentClaim, cwd string) (AgentExecConfig, *ClaimedSession) {
	childExec := claim.Exec
	childExec.Env = map[string]string{}
	for k, v := range claim.Exec.Env {
		childExec.Env[k] = v
	}
	parentMode := firstNonEmpty(strings.TrimSpace(claim.ParentPermissionMode), strings.TrimSpace(childExec.PermissionMode))
	if parentMode != "" {
		childExec.Env[envSubagentRemoteMode] = parentMode
	}
	parent := &ClaimedSession{
		SessionID: claim.SessionID, Provider: childExec.Provider, Agent: childExec, WorkDir: cwd,
		WatchesDisabled: true, WikiDisabled: true, NoMachineLogin: claim.NoMachineLogin, NoMachineSetup: claim.NoMachineSetup,
	}
	parent.Agent.PermissionMode = parentMode
	return childExec, parent
}

// remoteSubagentTask is one remote run this process hosts.
type remoteSubagentTask struct {
	runID  string
	cancel context.CancelFunc
	done   chan struct{}

	// Under remoteSubagentHost.mu.
	cmd        *exec.Cmd
	stopReason string
}

// remoteSubagentHost is the remote runs this process hosts, by run id.
type remoteSubagentHost struct {
	mu   sync.Mutex
	runs map[string]*remoteSubagentTask
	// ending are the runs this process reports STOPPED without having hosted them (an unclaimed run whose parent
	// ended), so a heartbeat that lists one again before the report lands does not send it twice.
	ending map[string]bool
	// trees are the worktree paths a hosted run works in: two resumes of one conversation would share one.
	trees map[string]bool
}

var remoteSubagents = &remoteSubagentHost{runs: map[string]*remoteSubagentTask{}, ending: map[string]bool{}, trees: map[string]bool{}}

// takeTree reserves a worktree path for a hosted run; false while another run works in it.
func (h *remoteSubagentHost) takeTree(tree string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.trees[tree] {
		return false
	}
	h.trees[tree] = true
	return true
}

func (h *remoteSubagentHost) releaseTree(tree string) {
	h.mu.Lock()
	delete(h.trees, tree)
	h.mu.Unlock()
}

// activeRootDirs returns the cleaned paths under remoteSubagentsDir() that this process is currently claiming, hosting,
// or reserving a tree/stateDir in (both h.runs and filepath.Dir(busy) for every busy in h.trees).
func (h *remoteSubagentHost) activeRootDirs() map[string]bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	active := make(map[string]bool, len(h.runs)+len(h.trees))
	for id := range h.runs {
		active[filepath.Clean(remoteSubagentDir(id))] = true
	}
	for busy := range h.trees {
		if busy == "" {
			continue
		}
		active[filepath.Clean(filepath.Dir(busy))] = true
	}
	return active
}

// onHeartbeat acts on what one heartbeat said of the remote runs this runner is the target of: claims the new
// ones (not while draining) once a slot in pool is free, and stops the ones whose parent stopped them or ended.
func (h *remoteSubagentHost) onHeartbeat(t *Transport, claim, stop []string, draining bool, pools ...*sessionPool) {
	var pool *sessionPool
	if len(pools) > 0 {
		pool = pools[0]
	}
	stopping := map[string]bool{}
	for _, id := range stop {
		stopping[id] = true
		if !h.stop(id, subagentStopParent) {
			h.reportUnhosted(t, id)
		}
	}
	if draining {
		return
	}
	for _, id := range claim {
		if id == "" || stopping[id] {
			continue
		}
		h.mu.Lock()
		_, hosted := h.runs[id]
		var task *remoteSubagentTask
		if !hosted {
			ctx, cancel := context.WithCancel(context.Background())
			task = &remoteSubagentTask{runID: id, cancel: cancel, done: make(chan struct{})}
			h.runs[id] = task
			go func() {
				defer func() {
					h.mu.Lock()
					delete(h.runs, id)
					h.mu.Unlock()
					cancel()
					close(task.done)
				}()
				// As a session does: not before the start's work on the volume — its checkouts, the jobs handed on,
				// the leftover sign-in copies and expired secrets — has ended (startupVolume).
				if !awaitStartupVolume(ctx, "remote SubAgent run "+id) {
					return
				}
				runRemoteSubagent(ctx, t, pool, task)
			}()
		}
		h.mu.Unlock()
	}
}

// stop asks a hosted run to stop, for reason: SIGINT to its child's process group, then, subagentStopGrace later,
// the kill. False when this process does not host it.
func (h *remoteSubagentHost) stop(runID, reason string) bool {
	h.mu.Lock()
	task := h.runs[runID]
	if task == nil {
		h.mu.Unlock()
		return false
	}
	first := task.stopReason == ""
	if first {
		task.stopReason = reason
	}
	cmd := task.cmd
	h.mu.Unlock()
	if !first {
		return true
	}
	logln("stopping remote SubAgent", runID, "("+reason+")")
	if cmd != nil {
		_ = interruptSessionProcessGroup(cmd)
		time.AfterFunc(subagentStopGrace, task.cancel)
	} else {
		// Queued waiting for a runner slot or before child spawn: unblock immediately.
		task.cancel()
	}
	return true
}

// stopAll ends every hosted run as the runner process stops (INTERRUPTED), and waits for each to be reported, at
// most the grace and subagentStopReportWait.
func (h *remoteSubagentHost) stopAll(reason string) {
	h.mu.Lock()
	var tasks []*remoteSubagentTask
	for _, task := range h.runs {
		tasks = append(tasks, task)
	}
	h.mu.Unlock()
	for _, task := range tasks {
		h.stop(task.runID, reason)
	}
	deadline := time.After(subagentStopGrace + subagentStopReportWait)
	for _, task := range tasks {
		select {
		case <-task.done:
		case <-deadline:
			logln("remote SubAgents were not all reported before the runner stopped; the next start reports them")
			return
		}
	}
}

// reportUnhosted ends a run the server says to stop that this process does not host: one its parent stopped
// before it was claimed here. A run another process of this runner hosted is reported by its record.
func (h *remoteSubagentHost) reportUnhosted(t *Transport, runID string) {
	h.mu.Lock()
	if h.ending[runID] {
		h.mu.Unlock()
		return
	}
	h.ending[runID] = true
	h.mu.Unlock()
	go func() {
		defer func() {
			// Kept a while, so a heartbeat answered before the report landed does not send it again.
			time.Sleep(time.Minute)
			h.mu.Lock()
			delete(h.ending, runID)
			h.mu.Unlock()
		}()
		reportRemoteSubagentEnd(t, runID, subagentStatusStopped,
			"The SubAgent was stopped before it started on the workspace it was handed to.", nil, 0, "", nil)
	}()
}

// recoverRemoteSubagents cleans up after remote runs a previous process of this runner was hosting when it ended
// without reporting them: removes their worktrees and reports them INTERRUPTED (a run that was reported is not
// changed by a second report), keeping a conversation for a resume as an ended run's is. Ended runs' records are
// left as they are, and the ones past remoteSubagentKeep removed. Run once as the runner starts.
func recoverRemoteSubagents(t *Transport) {
	entries, err := os.ReadDir(remoteSubagentsDir())
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		dir := filepath.Join(remoteSubagentsDir(), entry.Name())
		rec, _ := readRemoteSubagentRecord(entry.Name())
		if rec.Ended {
			continue
		}
		if rec.RunID == "" {
			rec.RunID = entry.Name()
		}
		cleanupFinishedRemoteSubagent(dir, rec)
		logln("remote SubAgent", rec.RunID, "was running when this runner last stopped; reporting it interrupted")
		if reportRemoteSubagentEnd(t, rec.RunID, subagentStatusInterrupted,
			"The SubAgent was interrupted: the runner of the workspace it ran on stopped (a restart or an update) before "+
				"it ended. Nothing it changed there comes back.", nil, 0, "", nil) {
			endRemoteSubagentRecord(dir, rec)
		}
	}
	gcRemoteSubagentConversations(time.Now(), worktreeGCPressure{})
}

// runRemoteSubagent waits for a concurrency slot in pool, claims one remote run, and runs it to its reported end.
func runRemoteSubagent(ctx context.Context, t *Transport, pool *sessionPool, task *remoteSubagentTask) {
	if err := pool.acquireSubagentSlot(ctx, task.runID, "", false); err != nil {
		remoteSubagents.mu.Lock()
		stopReason := task.stopReason
		remoteSubagents.mu.Unlock()
		if stopReason == subagentStopParent {
			reportRemoteSubagentEnd(t, task.runID, subagentStatusStopped,
				"The SubAgent was stopped before it started on the workspace it was handed to.", nil, 0, "", nil)
		}
		return
	}
	defer pool.releaseSubagentSlot(task.runID)
	var claim remoteSubagentClaim
	if err := t.do(ctx, "POST", "/runner/subagent-runs/"+url.PathEscape(task.runID)+"/claim", map[string]interface{}{}, &claim, 30*time.Second); err != nil {
		// A 409 is the server ending it (stopped, or the workspace cannot run it); anything else is tried again at
		// the next heartbeat, which lists the run until a claim lands.
		logln("could not claim remote SubAgent", task.runID+":", err)
		return
	}
	if claim.RunID == "" {
		claim.RunID = task.runID
	}
	status, result, cost, usage, failed, sha := runClaimedRemoteSubagent(ctx, t, task, claim)
	reportRemoteSubagentEnd(t, claim.RunID, status, result, usage, cost, sha, failed)
	rec, _ := readRemoteSubagentRecord(claim.RunID)
	endRemoteSubagentRecord(remoteSubagentDir(claim.RunID), rec)
}

// runClaimedRemoteSubagent runs a claimed run in a temporary worktree and removes it, answering the run's end.
func runClaimedRemoteSubagent(ctx context.Context, t *Transport, task *remoteSubagentTask, claim remoteSubagentClaim) (string, string, float64, *TokenUsage, *ExecResult, string) {
	fail := func(why string) (string, string, float64, *TokenUsage, *ExecResult, string) {
		return subagentStatusFailed, "The SubAgent failed: " + why, 0, nil, nil, ""
	}
	workDir := strings.TrimSpace(expandTilde(claim.WorkDir))
	synced := claim.SyncRef != "" || claim.SyncBaseSHA != "" || claim.TargetMachine != ""
	if synced && (claim.InPlace || claim.SyncBaseSHA == "" || claim.SyncRef != "refs/orbit/sync/"+publicID(claim.SessionID)+"/"+publicID(claim.RunID)) {
		return fail("invalid cross-machine sync claim")
	}
	if workDir == "" {
		return fail("the workspace it was handed to has no work directory.")
	}
	dir := remoteSubagentDir(claim.RunID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fail("could not make its scratch directory: " + err.Error())
	}
	scratch := filepath.Join(dir, "scratch")
	_ = os.MkdirAll(scratch, 0o700)
	// A new conversation runs in this run's own tree. A resume runs in the tree of the run that opened the
	// conversation, at the same path, which is where the engine finds it, and on that run's engine state. A run in
	// place has no tree: it works in workDir, which is never removed.
	rec := remoteSubagentRecord{RunID: claim.RunID, WorkDir: workDir, Tree: filepath.Join(dir, "tree"), StateDir: scratch, InPlace: claim.InPlace}
	if claim.InPlace {
		rec.Tree = ""
	}
	if claim.ResumeOf != "" {
		prev, ok := readRemoteSubagentRecord(claim.ResumeOf)
		if !ok || !prev.Ended || prev.EngineSession == "" {
			return fail("this runner no longer has the conversation of the SubAgent it was to continue (an ended one's is" +
				" kept for up to 7 days after its last run, while disk space allows). Start a new SubAgent with the full brief instead.")
		}
		if prev.InPlace != claim.InPlace {
			return fail("its work directory has become or stopped being a git repository since that SubAgent ran, so its" +
				" conversation is not where the engine would look for it. Start a new SubAgent with the full brief instead.")
		}
		rec.Tree, rec.StateDir, rec.Engine, rec.EngineSession = prev.Tree, prev.StateDir, prev.Engine, prev.EngineSession
	}
	tree := rec.Tree
	cwd := tree
	// Two runs may not continue one conversation at once: its worktree, or for a run in place its engine state.
	busy := tree
	if claim.InPlace {
		cwd, busy = workDir, rec.StateDir
	}
	if !remoteSubagents.takeTree(busy) {
		return fail("another run is already continuing that SubAgent's conversation; resume it once that run has ended.")
	}
	defer remoteSubagents.releaseTree(busy)
	// Recorded before the worktree exists, so a crash while it is made still leaves the next start a record to clean.
	_ = writeJSONFile(filepath.Join(dir, "run.json"), rec)
	defer func() {
		cleanupFinishedRemoteSubagent(dir, rec)
	}()
	if claim.ResumeOf != "" && !claim.InPlace {
		// A worktree an earlier run of the conversation left behind, of the work dir it had then.
		if prev, ok := readRemoteSubagentRecord(claim.ResumeOf); ok {
			removeRemoteSubagentTree(firstNonEmpty(prev.WorkDir, workDir), tree)
		}
	}
	if claim.InPlace {
		if info, err := os.Stat(workDir); err != nil || !info.IsDir() {
			return fail(fmt.Sprintf("the work directory %s of the workspace it was handed to does not exist on this machine.", workDir))
		}
	} else {
		base := "HEAD"
		if synced {
			local := "refs/orbit/remote/" + publicID(claim.RunID)
			if _, err := networkGit(workDir, networkGitTimeout, "fetch", "--no-tags", "--no-write-fetch-head", "origin", claim.SyncRef+":"+local); err != nil {
				return fail("fetching sync ref: " + err.Error())
			}
			defer git(workDir, "update-ref", "-d", local)
			fetched, err := git(workDir, "rev-parse", "--verify", local+"^{commit}")
			if err != nil || fetched != claim.SyncBaseSHA {
				return fail("the fetched sync ref does not match syncBaseSha")
			}
			base = fetched
		}
		if err := addRemoteSubagentTree(claim.RunID, workDir, tree, base); err != nil {
			return fail(err.Error())
		}
	}

	// The definition as the target workspace has it, read from the directory the child runs in.
	def, err := findSubagentDefinition(sessionSubagentDefinitions(cwd), claim.Type)
	if err != nil {
		return fail(err.Error())
	}
	if claim.InPlace || claim.Readonly {
		// Nothing discards what a run in place writes: it is read-only whatever the definition found here says.
		def.Readonly = true
	}
	writeBack := synced && !def.Readonly
	if writeBack {
		def.Prompt += fmt.Sprintf("\nYou are working on machine %s at %s. Orbit will commit and sync your changes automatically. Stay on the detached HEAD and do not run git push.", claim.TargetMachine, claim.SyncBaseSHA)
	}
	childExec, parent := remoteSubagentParent(claim, cwd)
	engine := subagentEngine(childExec, parent)
	runChild, ok := subagentChildRunners[engine]
	if !ok {
		return fail(fmt.Sprintf("SubAgents cannot run on the %s engine on this runner.", engine))
	}
	prompt := claim.Prompt
	if claim.ResumeOf != "" {
		if rec.Engine != engine {
			return fail(fmt.Sprintf("its conversation is on %s, and this workspace now runs SubAgents on %s. Start a new"+
				" SubAgent with the full brief instead.", rec.Engine, engine))
		}
		if err := subagentResumeRefusal(&subagentRecord{RunID: claim.ResumeOf, Engine: rec.Engine, EngineSession: rec.EngineSession}); err != nil {
			return fail(err.Error())
		}
		if synced {
			prompt = fmt.Sprintf("(From Orbit: your worktree has been rebuilt at %s.)\n\n%s", claim.SyncBaseSHA, prompt)
		} else if !claim.InPlace {
			head, _ := git(tree, "rev-parse", "--short", "HEAD")
			prompt = fmt.Sprintf("(From Orbit: you continue in a new worktree of this workspace at %s. The worktree you"+
				" worked in before was discarded when you ended, so anything you changed there is gone.)\n\n%s", head, prompt)
		}
	} else {
		rec.Engine = engine
		if engine == providerClaude {
			if rec.EngineSession, err = randomUUID(); err != nil {
				return fail(err.Error())
			}
		}
		_ = writeJSONFile(filepath.Join(dir, "run.json"), rec)
	}
	relay := newRemoteSubagentRelay(t, claim.RunID)
	go relay.run()
	spawned := func(cmd *exec.Cmd) {
		remoteSubagents.mu.Lock()
		task.cmd = cmd
		stopping := task.stopReason != ""
		remoteSubagents.mu.Unlock()
		if stopping {
			_ = interruptSessionProcessGroup(cmd)
		}
	}
	remoteSubagents.mu.Lock()
	stopped := task.stopReason != ""
	remoteSubagents.mu.Unlock()
	var res ExecResult
	limit, limitNote := "", ""
	isResume := claim.ResumeOf != ""
	spent := 0.0
	where := "in a worktree of"
	if claim.InPlace {
		where = "read-only in"
	}
	for attempt := 1; !stopped && ctx.Err() == nil; attempt++ {
		logln(fmt.Sprintf("remote SubAgent %s — running %s %s %s", claim.RunID, engine, where, workDir))
		var conversation string
		res, conversation, err = runChild(withSubagentApprovals(ctx, claim.RunID), subagentChild{
			t: t, parent: parent, exec: childExec, def: def, runID: claim.RunID, description: claim.Description, engineSession: rec.EngineSession,
			resume: isResume, cwd: cwd, scratch: scratch, stateDir: rec.StateDir, prompt: prompt,
			emit: relay.add, spawned: spawned,
		})
		spent += res.CostUsd
		if conversation != "" && conversation != rec.EngineSession {
			// The conversation the engine opened, which a resume continues.
			rec.EngineSession = conversation
			_ = writeJSONFile(filepath.Join(dir, "run.json"), rec)
		}
		remoteSubagents.mu.Lock()
		stopping := task.stopReason != ""
		remoteSubagents.mu.Unlock()
		if ctx.Err() != nil || stopping {
			break
		}
		var limited bool
		if limit, limited = subagentLimitFailure(res, err); !limited {
			break
		}
		if (isSubagentLoginFailure(limit) || (res.Failure != nil && res.Failure.Kind == failureCredentialRefused)) &&
			!hasInjectedCredentials(engine, childExec.Env) {
			noteEngineSignedOut()
		}
		if isResume {
			break
		}
		next, ferr := nextRemoteSubagentCandidate(t, claim.RunID, limit, res, def)
		if ferr != nil {
			if !isTransportHTTPStatus(ferr, http.StatusNotFound) {
				limitNote = "It was not moved to another candidate: " + ferr.Error()
			}
			break
		}
		nextEngine := subagentEngine(next.Exec, parent)
		nextRunChild, ok := subagentChildRunners[nextEngine]
		if !ok {
			err = fmt.Errorf("SubAgents cannot run on the %s engine on this runner.", nextEngine)
			limit, limitNote = "", ""
			break
		}
		// Reset scratch before the new engine starts so it never reads state from the failed attempt while
		// keeping rec.StateDir == scratch for pruneRemoteSubagentDir.
		_ = removeAllForce(scratch)
		_ = os.MkdirAll(scratch, 0o700)
		childExec, engine, runChild = next.Exec, nextEngine, nextRunChild
		rec.Engine = engine
		rec.EngineSession = ""
		rec.StateDir = scratch
		if engine == providerClaude {
			if rec.EngineSession, err = randomUUID(); err != nil {
				limit, limitNote = "", ""
				break
			}
		}
		_ = writeJSONFile(filepath.Join(dir, "run.json"), rec)
		isResume, limit = false, ""
	}
	relay.close(15 * time.Second)

	remoteSubagents.mu.Lock()
	stopReason := task.stopReason
	remoteSubagents.mu.Unlock()
	status, result := subagentStatusDone, strings.TrimSpace(res.Result)
	switch {
	case stopReason == subagentStopRunnerStopped:
		status = subagentStatusInterrupted
		result = strings.TrimSpace("The SubAgent was interrupted: the runner of the workspace it ran on stopped (a restart" +
			" or an update).\n" + result)
	case stopReason != "" || ctx.Err() != nil:
		status = subagentStatusStopped
		if result == "" {
			result = "The SubAgent was stopped by its parent session."
		}
	case limit != "":
		status = subagentStatusFailed
		if limitNote != "" {
			result = strings.TrimSpace(limit + "\n" + limitNote)
		} else {
			result = limit
		}
	case err != nil:
		status = subagentStatusFailed
		result = strings.TrimSpace("The SubAgent failed: " + err.Error() + "\n" + result)
	case res.Status != stSucceeded || isAPIError(result) || isSubagentLoginFailure(result):
		status = subagentStatusFailed
		if result == "" {
			result = "The SubAgent failed: " + firstNonEmpty(res.ErrorMsg, res.Subtype, "no result")
		}
	}
	var sha string
	if writeBack && status == subagentStatusDone {
		var note string
		sha, note, err = syncRemoteSubagentChanges(tree, workDir, claim)
		if note != "" {
			result += "\n\n" + note
		}
		if err != nil {
			status = subagentStatusFailed
			result += "\n\nCould not sync changes: " + err.Error()
		}
	} else if !claim.InPlace {
		if line := discardedChangesLine(remoteSubagentTreeChanges(tree)); line != "" {
			result = strings.TrimSpace(result + "\n\n" + line)
		}
	}
	// spawnClaude makes the parent session's uploads dir; on this machine nothing else uses it.
	_ = os.Remove(uploadsDir(claim.SessionID))
	if status != subagentStatusFailed {
		return status, result, spent, res.Usage, nil, sha
	}
	return status, result, spent, res.Usage, &res, ""
}

func syncRemoteSubagentChanges(tree, workDir string, claim remoteSubagentClaim) (string, string, error) {
	if _, err := git(tree, "symbolic-ref", "--quiet", "HEAD"); err == nil {
		return "", "", errors.New("the child switched branches; write-back requires a detached worktree")
	}
	vetted, err := vetSyncWorktree(tree)
	if err != nil {
		return "", "", err
	}
	notes := vetted.Notes
	if withheld := vetted.WithheldPaths(); len(withheld) > 0 {
		notes = append(notes, "Withheld paths: "+strings.Join(withheld, ", "))
	}
	note := strings.Join(notes, "\n")
	if err := stageVettedPaths(tree, vetted); err != nil {
		return "", note, err
	}
	index, err := git(tree, "diff", "--cached", "--raw")
	if err != nil {
		return "", note, err
	}
	if index != "" {
		// Orbit's own sync commit always carries Orbit's identity; a machine's
		// configured identity is the owner's, and can be private.
		args := []string{"-c", "commit.gpgsign=false", "-c", "user.name=Orbit", "-c", "user.email=orbit@local"}
		if _, err := git(tree, append(args, "commit", "--no-verify", "-m", "Sync remote SubAgent changes")...); err != nil {
			return "", note, err
		}
	}
	head, err := git(tree, "rev-parse", "--verify", "HEAD^{commit}")
	if err != nil || head == claim.SyncBaseSHA {
		return "", note, err
	}
	if _, err := git(tree, "merge-base", "--is-ancestor", claim.SyncBaseSHA, head); err != nil {
		return "", note, errors.New("the child HEAD no longer descends from the sync base")
	}
	if _, err := networkGit(workDir, networkGitTimeout, "push", "--no-follow-tags", "--force-with-lease="+claim.SyncRef+":"+claim.SyncBaseSHA, "origin", head+":"+claim.SyncRef); err != nil {
		return "", note, err
	}
	return head, note, nil
}

// addRemoteSubagentTree makes the temporary detached worktree of workDir at base, leaving out what the
// repository's checkout-exclude declares, as a session checkout does, and populating via copy-on-write clones when the
// filesystem supports them. Refuses a workDir that is not a git repository.
func addRemoteSubagentTree(runID, workDir, tree, base string) error {
	head, err := git(workDir, "rev-parse", "--verify", "--quiet", base+"^{commit}")
	if err != nil || head == "" {
		return fmt.Errorf("the work directory %s of the workspace it was handed to is not a git repository with a commit, so it cannot run there in a worktree of its own (SUBAGENT_WORKSPACE_NOT_GIT).", workDir)
	}
	repoRoot, err := gitPathOut(git(workDir, "rev-parse", "--show-toplevel"))
	if err != nil || repoRoot == "" {
		repoRoot = workDir
	}
	declared, _ := sessionCheckoutExclusions(repoRoot, head)
	parentDir := filepath.Dir(tree)
	_ = os.MkdirAll(parentDir, 0o700)
	args := []string{"--detach", tree, head}
	if why := whyNotClonedAt(parentDir, repoRoot); why == "" {
		cloned, added, err := makeSessionCheckout("subagent "+runID, repoRoot, tree, head, declared, true, args)
		if err == nil {
			logln(fmt.Sprintf("remote SubAgent %s — checkout cloned %d file(s) from %s", runID, cloned, repoRoot))
			return nil
		}
		if !added {
			removeRemoteSubagentTree(repoRoot, tree)
			return fmt.Errorf("could not make a worktree of %s at %s: %s", workDir, shortSha(head), gitStderr(err))
		}
		logln(fmt.Sprintf("remote SubAgent %s — checkout plain: %s", runID, whyCloneFailed(repoRoot, err)))
	}
	if _, _, err := makeSessionCheckout("subagent "+runID, repoRoot, tree, head, declared, false, args); err != nil {
		removeRemoteSubagentTree(repoRoot, tree)
		return fmt.Errorf("could not make a worktree of %s at %s: %s", workDir, shortSha(head), gitStderr(err))
	}
	return nil
}

// removeRemoteSubagentTree removes the temporary worktree, and git's record of it in workDir.
func removeRemoteSubagentTree(workDir, tree string) {
	teardownWorktreeProcesses(tree)
	removePartialCheckout(workDir, tree)
	if _, err := os.Lstat(tree); err == nil {
		_ = removeAllForce(tree)
		_, _ = git(workDir, "worktree", "prune")
	}
}

// remoteSubagentTreeChanges is every path the child left changed in its worktree, tracked or not, sorted.
func remoteSubagentTreeChanges(tree string) []string {
	out, err := exec.Command("git", "-C", tree, "status", "--porcelain=v1", "-z", "--untracked-files=all").Output()
	if err != nil {
		return nil
	}
	return parsePorcelainZPaths(string(out))
}

// parsePorcelainZPaths reads `git status --porcelain=v1 -z`: entries "XY path", a rename or copy followed by its
// source path, which is not named again.
func parsePorcelainZPaths(out string) []string {
	seen := map[string]bool{}
	var paths []string
	fields := strings.Split(out, "\x00")
	for i := 0; i < len(fields); i++ {
		entry := fields[i]
		if len(entry) < 4 {
			continue
		}
		code, path := entry[:2], entry[3:]
		if code[0] == 'R' || code[0] == 'C' {
			i++ // the source of the rename or copy
		}
		if !seen[path] {
			seen[path] = true
			paths = append(paths, path)
		}
	}
	sort.Strings(paths)
	return paths
}

// discardedChangesMaxPaths is how many paths the discarded-changes line names before it counts the rest.
const discardedChangesMaxPaths = 20

// discardedChangesLine is what a remote run's result ends with when its child changed anything (§10.2): nothing
// came back, and the parent is told what did not. "" when nothing changed.
func discardedChangesLine(paths []string) string {
	if len(paths) == 0 {
		return ""
	}
	named := paths
	more := ""
	if len(named) > discardedChangesMaxPaths {
		named = named[:discardedChangesMaxPaths]
		more = fmt.Sprintf(", and %d more", len(paths)-discardedChangesMaxPaths)
	}
	noun := "files"
	if len(paths) == 1 {
		noun = "file"
	}
	return fmt.Sprintf("Discarded changes: %d %s (%s%s)", len(paths), noun, strings.Join(named, ", "), more)
}

// reportRemoteSubagentEnd sends a remote run's end, tried again while the control plane does not answer. True once
// the server has it (a 404 or 409 included: there is nothing more to tell it). A failed run's child result, when it
// ran, rides along: how its adapter classified the failure and its admission, which account health reads (§10.3).
func reportRemoteSubagentEnd(t *Transport, runID, status, result string, usage *TokenUsage, costUsd float64, sha string, res *ExecResult) bool {
	body := map[string]interface{}{
		"status": status, "resultSummary": result, "changedFiles": []string{}, "costUsd": costUsd, "wake": false,
	}
	if sha != "" {
		body["syncResultSha"] = sha
	}
	if res != nil {
		if text := strings.TrimSpace(firstNonEmpty(res.ErrorMsg, res.Result)); text != "" {
			body["error"] = text
		}
		if res.Failure != nil {
			body["failure"] = res.Failure
		}
		if res.Admission != nil {
			body["admission"] = *res.Admission
		}
	}
	if usage != nil {
		body["usage"] = usage
	}
	return reportRunEnd("remote SubAgent "+runID, func() error {
		err := t.do(nil, "PATCH", "/runner/subagent-runs/"+url.PathEscape(runID), body, nil, 15*time.Second)
		if isTransportHTTPStatus(err, http.StatusNotFound) || isTransportHTTPStatus(err, http.StatusConflict) {
			return nil
		}
		return err
	}) == nil
}

// ── The relay ────────────────────────────────────────────────────────────────────────────────────────────

// remoteSubagentRelay sends a remote child's events to the server in order, numbered from 1, in batches. A batch the
// server did not take is sent again (it keeps each seq once).
type remoteSubagentRelay struct {
	t     *Transport
	runID string

	mu      sync.Mutex
	pending []map[string]interface{}
	seq     int
	wake    chan struct{}
	closing chan struct{}
	done    chan struct{}
}

// remoteRelayBatchMax is the most events one POST carries (SUBAGENT_RELAY_BATCH_MAX on the server).
const remoteRelayBatchMax = 200

var remoteRelayInterval = 500 * time.Millisecond

func newRemoteSubagentRelay(t *Transport, runID string) *remoteSubagentRelay {
	return &remoteSubagentRelay{t: t, runID: runID, wake: make(chan struct{}, 1), closing: make(chan struct{}), done: make(chan struct{})}
}

// add queues one child event, if it is one the parent's stream carries (rewriteSubagentEvent's kinds).
func (r *remoteSubagentRelay) add(eventType string, payload map[string]interface{}) {
	if _, ok := rewriteSubagentEvent(r.runID, "", eventType, payload); !ok {
		return
	}
	r.mu.Lock()
	r.seq++
	r.pending = append(r.pending, map[string]interface{}{"seq": r.seq, "type": eventType, "payload": payload})
	full := len(r.pending) >= remoteRelayBatchMax
	r.mu.Unlock()
	if full {
		select {
		case r.wake <- struct{}{}:
		default:
		}
	}
}

func (r *remoteSubagentRelay) run() {
	defer close(r.done)
	ticker := time.NewTicker(remoteRelayInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
		case <-r.wake:
		case <-r.closing:
			return
		}
		r.flush()
	}
}

// flush sends what is queued, a batch at a time; false when a batch was not taken.
func (r *remoteSubagentRelay) flush() bool {
	for {
		r.mu.Lock()
		n := len(r.pending)
		if n > remoteRelayBatchMax {
			n = remoteRelayBatchMax
		}
		batch := append([]map[string]interface{}(nil), r.pending[:n]...)
		r.mu.Unlock()
		if len(batch) == 0 {
			return true
		}
		err := r.t.do(nil, "POST", "/runner/subagent-runs/"+url.PathEscape(r.runID)+"/events",
			map[string]interface{}{"events": batch}, nil, 30*time.Second)
		if err != nil && !isTransportHTTPStatus(err, http.StatusBadRequest) {
			if !errors.Is(err, context.Canceled) {
				logln("relaying events of remote SubAgent", r.runID, "failed:", err)
			}
			return false
		}
		// Taken, or refused as malformed, which no retry would change.
		r.mu.Lock()
		r.pending = r.pending[len(batch):]
		r.mu.Unlock()
	}
}

// close stops the loop and sends what is left, trying until wait has passed.
func (r *remoteSubagentRelay) close(wait time.Duration) {
	close(r.closing)
	<-r.done
	deadline := time.Now().Add(wait)
	for !r.flush() && time.Now().Before(deadline) {
		time.Sleep(time.Second)
	}
}

// ── The parent's half ────────────────────────────────────────────────────────────────────────────────────

// remoteSubagentEventsPage is the server's page of a remote run's relayed events (RemoteSubagentEventsPage),
// already nested under the delegate call.
type remoteSubagentEventsPage struct {
	SyncResultSha string `json:"syncResultSha"`
	Events        []struct {
		Seq     int                    `json:"seq"`
		Type    string                 `json:"type"`
		Payload map[string]interface{} `json:"payload"`
	} `json:"events"`
	Status        string  `json:"status"`
	ResultSummary *string `json:"resultSummary"`
}

var remoteSubagentPollInterval = time.Second

// followRemoteSubagent writes a remote run's relayed events into the parent session's stream until the run ends,
// then ends it here as runSubagent ends a local one. The target reported the end to the server, so nothing is sent.
func (s *bgJobService) followRemoteSubagent(ctx context.Context, run *subagentRun) {
	defer run.cancel()
	after := 0
	status, result := "", ""
	failures := 0
	for status == "" {
		var page remoteSubagentEventsPage
		path := "/runner/sessions/" + s.sessionID + "/subagents/" + url.PathEscape(run.id) + "/events?after=" + strconv.Itoa(after)
		err := s.t.do(ctx, "GET", path, nil, &page, 30*time.Second)
		switch {
		case ctx.Err() != nil:
			status, result = subagentStatusStopped, "The SubAgent was stopped because the session ended; it may still be stopping on the workspace it ran on."
			continue
		case err != nil && isTransportHTTPStatus(err, http.StatusNotFound):
			status, result = subagentStatusFailed, "The SubAgent run is gone from the server."
			continue
		case err != nil:
			failures++
			if failures%30 == 1 {
				logln("reading the events of remote SubAgent", run.id, "failed:", err)
			}
		default:
			failures = 0
			for _, event := range page.Events {
				if event.Seq > after {
					after = event.Seq
				}
				if event.Payload != nil {
					s.bg.emit(event.Type, event.Payload)
				}
			}
			// The end only once every event before it was read: a full page may have more behind it.
			if page.Status != "" && page.Status != subagentStatusRunning && len(page.Events) == 0 {
				status = page.Status
				if page.ResultSummary != nil {
					result = *page.ResultSummary
				}
				if run.parentSync != nil {
					s.subagents.syncMu.Lock()
					note, receivedSHA := run.parentSync.finish(s.execDir, page.SyncResultSha)
					s.subagents.syncMu.Unlock()
					if note != "" {
						result = strings.TrimSpace(result + "\n\n" + note)
					}
					body := map[string]interface{}{"status": status, "resultSummary": result, "syncFinished": true}
					if receivedSHA != "" {
						body["syncReceivedSha"] = receivedSHA
					}
					if err := s.reportParentSync(run.id, body); err != nil {
						logln("reporting parent sync completion", run.id, err)
					}
				}
				continue
			}
			if len(page.Events) > 0 {
				continue // read on at once
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(remoteSubagentPollInterval):
		}
	}

	s.subagents.mu.Lock()
	run.endedAt = time.Now()
	run.status, run.result = status, result
	answeredElsewhere := run.background || run.detached
	s.subagents.mu.Unlock()
	// A workflow's call is answered to its script (subagent_workflow.go), not as a background_task.
	if run.workflowID == "" && (answeredElsewhere || status == subagentStatusStopped || status == subagentStatusInterrupted) {
		bgStatus := map[string]string{subagentStatusDone: bgStatusCompleted, subagentStatusFailed: bgStatusFailed}[status]
		if bgStatus == "" {
			bgStatus = bgStatusKilled
		}
		s.bg.emit(evBackgroundTask, map[string]interface{}{
			"toolUseId": run.toolUseID, "status": bgStatus, "summary": "SubAgent " + run.id + " " + strings.ToLower(status),
			"output": result, "subagentRunId": run.id,
		})
	}
	s.bg.subagentsLive.Add(-1)
	s.subagents.mu.Lock()
	close(run.done)
	s.subagents.mu.Unlock()
}

// requestRemoteStop asks the server to stop a remote run; its target stops the child (§10.3). wake false says the
// run's end owes the parent no wake.
func (s *bgJobService) requestRemoteStop(runID string, wake bool) {
	for attempt := 1; attempt <= 3; attempt++ {
		err := s.t.do(nil, "POST", "/runner/sessions/"+s.sessionID+"/subagents/"+url.PathEscape(runID)+"/stop", map[string]interface{}{"wake": wake}, nil, 15*time.Second)
		if err == nil || !isRetryableTransportError(err) {
			if err != nil {
				logln("could not stop remote SubAgent", runID+":", err)
			}
			return
		}
		time.Sleep(time.Duration(attempt) * time.Second)
	}
}
