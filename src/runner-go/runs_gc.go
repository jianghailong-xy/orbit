package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// endedRunRetention is how long an ended session's local run state (~/.orbit/runs/<id>) and
// worktree-scoped Claude transcript directory (~/.orbit/claude-accounts/<slot>/projects/<slug>)
// are kept on disk after their last write. Keeping them for 14 days preserves `orbit resume` and
// reopen convenience for recently finished sessions while preventing unbounded multi-gigabyte
// accumulation across thousands of old sessions.
const endedRunRetention = 14 * 24 * time.Hour

// dirRecentModTime returns the newest modification time of dir and its immediate entries,
// avoiding a deep recursive walk while still catching writes to files inside dir.
func dirRecentModTime(dir string) (time.Time, bool) {
	info, err := os.Stat(dir)
	if err != nil {
		return time.Time{}, false
	}
	newest := info.ModTime()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return newest, true
	}
	for _, e := range entries {
		if fi, err := e.Info(); err == nil && fi.ModTime().After(newest) {
			newest = fi.ModTime()
		}
	}
	return newest, true
}

// gcEndedRuns removes per-session scratch dirs under runsDir() (antigravity, codex-home,
// opencode-config, cursor, grok, bg-jobs, meta.json, etc.) for sessions the control plane confirms
// are ended/removable and that have not been written to for endedRunRetention.
//
// Recently ended sessions stay intact (preserving `orbit resume` and `gcSubagentRuns`'s narrower
// immediate cleanup). A failed control-plane query removes nothing.
func gcEndedRuns(t *Transport, pool *sessionPool, now time.Time) {
	live := pool.ids()
	root := runsDir()
	entries, err := os.ReadDir(root)
	if err != nil {
		return
	}
	cutoff := now.Add(-endedRunRetention)
	var staleIDs []string
	for _, e := range entries {
		if !e.IsDir() || live[e.Name()] {
			continue
		}
		lastMod, ok := dirRecentModTime(filepath.Join(root, e.Name()))
		if !ok || lastMod.After(cutoff) {
			continue
		}
		staleIDs = append(staleIDs, e.Name())
	}
	if len(staleIDs) == 0 {
		return
	}
	removable, err := worktreesRemovableInBatches(t, staleIDs)
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping ended run dirs:", err)
		return
	}
	staleSet := make(map[string]bool, len(staleIDs))
	for _, id := range staleIDs {
		staleSet[id] = true
	}
	removed := 0
	for _, id := range removable {
		if !staleSet[id] {
			continue
		}
		func() {
			release, ok := pool.holdCheckoutForSweep(id)
			if !ok {
				return
			}
			defer release()
			if pool.ids()[id] {
				return
			}
			dir := filepath.Join(root, id)
			if lastMod, ok := dirRecentModTime(dir); !ok || lastMod.After(cutoff) {
				return
			}
			if err := os.RemoveAll(dir); err != nil {
				logln("gc: removing ended run dir", id, "failed:", err)
				return
			}
			removed++
		}()
	}
	if removed > 0 {
		logln(fmt.Sprintf("gc: pruned %d ended run dir(s) untouched for %s", removed, humanDuration(endedRunRetention)))
	}
}

// isCanonicalUUID reports whether s is a standard 36-character lowercase/hex UUID (8-4-4-4-12).
func isCanonicalUUID(s string) bool {
	if len(s) != 36 {
		return false
	}
	for i := 0; i < 36; i++ {
		c := s[i]
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
			continue
		}
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')) {
			return false
		}
	}
	return true
}

// claudeWorktreeProjectSessionID extracts the session UUID from a Claude Code project directory
// name under <CLAUDE_CONFIG_DIR>/projects/ when that directory belongs to a session worktree
// under worktreesRoot (including subdirectories inside that worktree). Non-worktree projects
// (shared workspaces, probes, etc.) return ("", false).
func claudeWorktreeProjectSessionID(worktreesPrefix, projectDirName string) (string, bool) {
	rest, ok := strings.CutPrefix(projectDirName, worktreesPrefix)
	if !ok || len(rest) < 36 {
		return "", false
	}
	id := rest[:36]
	if !isCanonicalUUID(id) {
		return "", false
	}
	if len(rest) > 36 && rest[36] != '-' {
		return "", false
	}
	return id, true
}

// gcClaudeAccountProjects prunes aged-out worktree-scoped Claude Code transcript directories
// under ~/.orbit/claude-accounts/<slot>/projects/ once their session is confirmed ended/removable
// and untouched for endedRunRetention. Account credentials, settings, plugins, and non-worktree
// project directories are never touched.
func gcClaudeAccountProjects(t *Transport, pool *sessionPool, now time.Time) {
	absWorktrees, err := filepath.Abs(worktreesDir())
	if err != nil {
		return
	}
	worktreesPrefix := claudeProjectSlug(absWorktrees) + "-"
	accountsRoot := filepath.Join(machineHome(), claudeAccountKind.dirName)
	slots, err := os.ReadDir(accountsRoot)
	if err != nil {
		return
	}
	live := pool.ids()
	cutoff := now.Add(-endedRunRetention)

	type candidate struct {
		sessionID string
		path      string
	}
	var candidates []candidate
	seenIDs := make(map[string]bool)
	var ids []string
	for _, slot := range slots {
		if !slot.IsDir() {
			continue
		}
		projectsDir := filepath.Join(accountsRoot, slot.Name(), "projects")
		projEntries, err := os.ReadDir(projectsDir)
		if err != nil {
			continue
		}
		for _, pe := range projEntries {
			if !pe.IsDir() {
				continue
			}
			sessionID, ok := claudeWorktreeProjectSessionID(worktreesPrefix, pe.Name())
			if !ok || live[sessionID] {
				continue
			}
			p := filepath.Join(projectsDir, pe.Name())
			lastMod, ok := dirRecentModTime(p)
			if !ok || lastMod.After(cutoff) {
				continue
			}
			candidates = append(candidates, candidate{sessionID: sessionID, path: p})
			if !seenIDs[sessionID] {
				seenIDs[sessionID] = true
				ids = append(ids, sessionID)
			}
		}
	}
	if len(ids) == 0 {
		return
	}
	removable, err := worktreesRemovableInBatches(t, ids)
	if err != nil {
		logln("gc: worktrees-removable query failed, keeping Claude project transcript dirs:", err)
		return
	}
	removableSet := make(map[string]bool, len(removable))
	for _, id := range removable {
		removableSet[id] = true
	}
	removed := 0
	for _, c := range candidates {
		if !removableSet[c.sessionID] {
			continue
		}
		func() {
			release, ok := pool.holdCheckoutForSweep(c.sessionID)
			if !ok {
				return
			}
			defer release()
			if pool.ids()[c.sessionID] {
				return
			}
			if lastMod, ok := dirRecentModTime(c.path); !ok || lastMod.After(cutoff) {
				return
			}
			if err := os.RemoveAll(c.path); err != nil {
				logln("gc: removing Claude project dir", c.path, "failed:", err)
				return
			}
			removed++
		}()
	}
	if removed > 0 {
		logln(fmt.Sprintf("gc: pruned %d ended Claude project transcript dir(s) untouched for %s", removed, humanDuration(endedRunRetention)))
	}
}
