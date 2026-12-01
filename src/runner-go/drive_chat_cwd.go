package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A Drive chat works in the owner's drive itself (docs/drive-chat-runs-on-cloud.md, owner ruling O2): its workspace's
// workDir is /home/orbit/Drive, the link to the FUSE mount the drive's CSI plugin keeps at driveMountPath. Working
// inside a mount needs what working in a local directory does not:
//
//   - S7a: a mount that is not there is refused, never made. setupCheckout makes a missing workDir, which here would
//     run the chat in a plain local /home/orbit/Drive (no link), fail it on chdir (a dangling link), or run it in the
//     empty directory under a mount point whose daemon is gone. So a Drive chat takes no checkout at all
//     (prepareDriveChatDir), and every engine start asks driveChatCwdRefusal first: the mount in mountinfo, the
//     workDir resolving into it, and a stat of the mount root that answers in time and without ENOTCONN (a
//     connection aborted without an unmount keeps its mountinfo line). The session's uploads directory, its scratch,
//     is made before any engine or background job of it starts, whatever the engine.
//   - S7b: an engine whose cwd is inside the mount keeps the dead mount after a daemon or plugin restart and gets
//     ENOTCONN. A warm engine is checked before a turn is handed to it (sessionPool.activatePrepared): its
//     /proc/<pid>/cwd against the live directory by device and inode (driveEngineCwdStale); a stale one is recycled,
//     and the cold start that replaces it resumes the conversation in a fresh process. A Drive chat's background
//     jobs start in its uploads directory, so a remount does not strand them.
//   - S7c: Claude Code is started with `--setting-sources user` (claude_spawn.go): nothing the drive holds is its
//     project configuration. The control plane runs a Drive chat on no other engine.
//   - S7d: the git and statfs probes and the repository and slash-command scans skip a workDir on the drive (onDrive):
//     its top-level .git is no repository of the workspace's, its quota no free disk, and a hung mount would stall the
//     single-flight probe.
//
// The runner declares driveChatCwdCapabilityV1 for all of it, and the control plane hands a Drive chat only to a
// runner that does (S7e). @orbit/shared's DRIVE_CHAT_CWD_V1 is the same string.
const driveChatCwdCapabilityV1 = "drive-chat-cwd/v1"

// driveNotMountedMessage is what a Drive chat's turn fails with while the drive is not there to work in.
const driveNotMountedMessage = "Drive is not mounted on Orbit Cloud right now"

// driveStatTimeout bounds every look this file takes at the mount: a hung FUSE daemon never answers.
var driveStatTimeout = 5 * time.Second

// driveMountStat is os.Stat, a var so a test can answer as a dead FUSE connection does (ENOTCONN).
var driveMountStat = os.Stat

// withinDriveTimeout runs look, giving up after driveStatTimeout. A look still blocked in the kernel is left to finish
// on its own goroutine: nothing waits for it.
func withinDriveTimeout[T any](what string, look func() (T, error)) (T, error) {
	type answer struct {
		value T
		err   error
	}
	done := make(chan answer, 1)
	go func() {
		value, err := look()
		done <- answer{value, err}
	}()
	select {
	case got := <-done:
		return got.value, got.err
	case <-time.After(driveStatTimeout):
		var zero T
		return zero, fmt.Errorf("%s: no answer in %s", what, driveStatTimeout)
	}
}

// statWithin is driveMountStat(path), given up on after driveStatTimeout.
func statWithin(path string) (os.FileInfo, error) {
	return withinDriveTimeout("stat "+path, func() (os.FileInfo, error) { return driveMountStat(path) })
}

// onDrive reports whether dir names the drive or a path inside it, by any of its spellings (~/Drive, the link, the
// mount, the plain directory around it), read off the path alone: no stat, readlink or walk touches the mount.
func onDrive(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	clean := filepath.Clean(expandTilde(dir))
	for _, root := range []string{driveHomePath, driveMountPath, driveParentPath} {
		if clean == root || strings.HasPrefix(clean, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

// isDriveChat reports whether the claim is a Drive chat's: one the control plane says is (the claim's driveChat), or
// any session whose workDir names the drive.
func isDriveChat(job *ClaimedSession) bool {
	return job != nil && (job.DriveChat || onDrive(job.WorkDir))
}

// driveChatCwdRefusal is why a Drive chat cannot start an engine in workDir now, or "": the drive mounted (mountinfo),
// workDir resolving into the mount, and the mount root answering a stat in time without ENOTCONN. Nothing is made.
func driveChatCwdRefusal(workDir string) string {
	if !driveMounted() {
		return driveNotMountedMessage
	}
	resolved, err := withinDriveTimeout("resolve "+workDir, func() (string, error) {
		return filepath.EvalSymlinks(expandTilde(workDir))
	})
	if err != nil || (resolved != driveMountPath && !strings.HasPrefix(resolved, driveMountPath+string(filepath.Separator))) {
		return driveNotMountedMessage
	}
	if info, err := statWithin(driveMountPath); err != nil || !info.IsDir() {
		return driveNotMountedMessage
	}
	return ""
}

// prepareDriveChatDir is setupCheckout for a Drive chat: its workDir as it stands — never made, never probed for git,
// no worktree — and its uploads directory made, before anything of the session starts. Whether the drive is mounted is
// asked at each engine start (runSessionProcess), so a supervisor registered while the drive is away is not refused for
// good: its next message finds the drive back.
func prepareDriveChatDir(job *ClaimedSession, workDir string) string {
	job.IsolationStatus = isoShared
	ensureDriveChatUploadsDir(job.SessionID)
	return workDir
}

// ensureDriveChatUploadsDir makes the session's uploads directory, a Drive chat's scratch (the guidance names it).
func ensureDriveChatUploadsDir(sessionID string) {
	if err := os.MkdirAll(uploadsDir(sessionID), 0o755); err != nil {
		logln(fmt.Sprintf("session %s — cannot make its uploads directory %s: %v", sessionID, uploadsDir(sessionID), err))
	}
}

// sessionEngines is each session's latest engine process, by decoded session id: what a Drive chat's remount check
// reads (driveEngineCwdStale). Written where every engine is started (startSessionEngine).
var sessionEngines sync.Map

func noteSessionEngine(sessionID string, pid int) {
	if sessionID == "" || pid <= 0 {
		return
	}
	sessionEngines.Store(decodeSessionID(sessionID), pid)
}

func sessionEnginePID(sessionID string) int {
	if pid, ok := sessionEngines.Load(decodeSessionID(sessionID)); ok {
		return pid.(int)
	}
	return 0
}

// procRoot is /proc, a var so a test can stand a process's cwd link up in a directory of its own.
var procRoot = "/proc"

// driveEngineCwdStale reports whether the engine process pid stands on a drive that is not the one there now: its
// working directory (/proc/<pid>/cwd) and execDir, looked up afresh, differ by device or inode — the drive was mounted
// again since it started, or the mount under it is gone — or its working directory answers ENOTCONN (a connection that
// died under it) or does not answer at all. A process that is gone stands on nothing, and is not stale.
func driveEngineCwdStale(pid int, execDir string) bool {
	if pid <= 0 {
		return false
	}
	cwd, err := statWithin(filepath.Join(procRoot, strconv.Itoa(pid), "cwd"))
	if errors.Is(err, fs.ErrNotExist) {
		return false
	}
	// ENOTCONN, or no answer at all: whatever it stands on is not a drive that works.
	if err != nil {
		return true
	}
	live, err := statWithin(execDir)
	if err != nil {
		return true
	}
	return !os.SameFile(cwd, live)
}
