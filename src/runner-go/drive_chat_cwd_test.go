package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A Drive chat works in the mounted drive (drive_chat_cwd.go; docs/drive-chat-runs-on-cloud.md S7a-S7e). These tests
// stand the drive up as an Orbit Cloud Pod has it, under a directory of their own: the plain parent directory, the
// mount point below it, ~/Drive a link to the mount point, and a mountinfo that lists the FUSE mount (or does not).

type fakeDrive struct {
	parent, mount, home, mountinfo string
}

func newFakeDrive(t *testing.T) *fakeDrive {
	t.Helper()
	root := t.TempDir()
	d := &fakeDrive{parent: filepath.Join(root, "run", "orbit-drive")}
	d.mount = filepath.Join(d.parent, "drive")
	d.home = filepath.Join(root, "home", "orbit", "Drive")
	d.mountinfo = filepath.Join(root, "mountinfo")
	for _, dir := range []string{d.mount, filepath.Dir(d.home)} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(d.mount, d.home); err != nil {
		t.Fatal(err)
	}
	d.setMounted(t, true)
	parent, mount, home, info := driveParentPath, driveMountPath, driveHomePath, mountinfoPath
	driveParentPath, driveMountPath, driveHomePath, mountinfoPath = d.parent, d.mount, d.home, d.mountinfo
	stat, timeout := driveMountStat, driveStatTimeout
	t.Cleanup(func() {
		driveParentPath, driveMountPath, driveHomePath, mountinfoPath = parent, mount, home, info
		driveMountStat, driveStatTimeout = stat, timeout
	})
	return d
}

// setMounted writes the Pod's mountinfo: the root filesystem, and the drive's FUSE mount when mounted.
func (d *fakeDrive) setMounted(t *testing.T, mounted bool) {
	t.Helper()
	lines := "22 1 8:2 / / rw,relatime shared:1 - ext4 /dev/sda2 rw\n"
	if mounted {
		lines += fmt.Sprintf("481 22 0:61 / %s rw,nosuid,nodev,relatime shared:250 - fuse.orbit-drive orbit-drive rw,user_id=10001,group_id=10001\n", d.mount)
	}
	if err := os.WriteFile(d.mountinfo, []byte(lines), 0o644); err != nil {
		t.Fatal(err)
	}
}

// remount stands a new mount at the mount point, as a daemon or plugin restart does: the directory an engine started
// in (moved aside here, as the dead mount is detached) is no longer the one the path names.
func (d *fakeDrive) remount(t *testing.T) {
	t.Helper()
	if err := os.Rename(d.mount, d.mount+".dead"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(d.mount, 0o755); err != nil {
		t.Fatal(err)
	}
}

func entriesOf(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	sort.Strings(names)
	return names
}

func driveChatJob(t *testing.T, workDir string) *ClaimedSession {
	t.Helper()
	job := claudeSpawnJob(t)
	job.DriveChat = true
	job.WorkDir = workDir
	return job
}

// S7a: a drive that is not there to work in fails the turn with the plan's sentence, and nothing is made in its place —
// not ~/Drive (no link), not the mount point (a dangling link), and nothing in the empty directory under a mount point
// whose daemon is gone; a connection that died keeps its mountinfo line and is caught by the stat.
func TestDriveChatRefusesAnUnmountedDriveWithoutMakingIt(t *testing.T) {
	cases := []struct {
		name    string
		breakIt func(t *testing.T, d *fakeDrive)
		after   func(t *testing.T, d *fakeDrive)
	}{
		{"no link", func(t *testing.T, d *fakeDrive) {
			if err := os.Remove(d.home); err != nil {
				t.Fatal(err)
			}
		}, func(t *testing.T, d *fakeDrive) {
			if _, err := os.Lstat(d.home); !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("~/Drive was made: %v", err)
			}
		}},
		{"dangling link", func(t *testing.T, d *fakeDrive) {
			d.setMounted(t, false)
			if err := os.Remove(d.mount); err != nil {
				t.Fatal(err)
			}
		}, func(t *testing.T, d *fakeDrive) {
			if _, err := os.Lstat(d.mount); !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("the mount point was made: %v", err)
			}
			if info, err := os.Lstat(d.home); err != nil || info.Mode()&os.ModeSymlink == 0 {
				t.Fatalf("~/Drive is no longer the link: %v", err)
			}
		}},
		{"unmounted mount point", func(t *testing.T, d *fakeDrive) { d.setMounted(t, false) }, func(t *testing.T, d *fakeDrive) {
			if names := entriesOf(t, d.mount); len(names) != 0 {
				t.Fatalf("written under the empty mount point: %v", names)
			}
		}},
		{"ENOTCONN", func(t *testing.T, d *fakeDrive) {
			driveMountStat = func(path string) (os.FileInfo, error) {
				if path == d.mount {
					return nil, &fs.PathError{Op: "stat", Path: path, Err: syscall.ENOTCONN}
				}
				return os.Stat(path)
			}
		}, func(t *testing.T, d *fakeDrive) {}},
		{"a mount that does not answer", func(t *testing.T, d *fakeDrive) {
			driveStatTimeout = 50 * time.Millisecond
			driveMountStat = func(path string) (os.FileInfo, error) {
				if path == d.mount {
					time.Sleep(time.Second)
				}
				return os.Stat(path)
			}
		}, func(t *testing.T, d *fakeDrive) {}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			d := newFakeDrive(t)
			if refusal := driveChatCwdRefusal(d.home); refusal != "" {
				t.Fatalf("the mounted drive was refused: %q", refusal)
			}
			c.breakIt(t, d)
			if refusal := driveChatCwdRefusal(d.home); refusal != driveNotMountedMessage {
				t.Fatalf("refusal = %q, want %q", refusal, driveNotMountedMessage)
			}
			// What the claim does in place of a checkout: it names the workDir and makes nothing of it.
			job := driveChatJob(t, d.home)
			if dir := prepareDriveChatDir(job, d.home); dir != d.home || job.IsolationStatus != isoShared {
				t.Fatalf("prepareDriveChatDir = %q (%s), want %q, shared", dir, job.IsolationStatus, d.home)
			}
			c.after(t, d)
		})
	}
	if driveNotMountedMessage != "Drive is not mounted on Orbit Cloud right now" {
		t.Fatalf("the message is %q", driveNotMountedMessage)
	}
}

// S7a, through a real session loop: the first turn of a Drive chat whose drive is not mounted fails with the plan's
// sentence, no engine is spawned, and ~/Drive is not made.
func TestDriveChatFirstTurnFailsWhileTheDriveIsNotMounted(t *testing.T) {
	isolateClaudeRegionEnv(t)
	d := newFakeDrive(t)
	if err := os.Remove(d.home); err != nil {
		t.Fatal(err)
	}
	rig := prepareRegionRig(t, regionAnswerAllowed, nil)
	job := driveChatJob(t, d.home)
	job.Agent.Env = anthropicKey()
	rig.startIn(job, d.home, answersTwoTurns...)
	rig.awaitEnd()
	if errs := rig.errors(); !slices.Contains(errs, driveNotMountedMessage) {
		t.Fatalf("errors = %q, want %q", errs, driveNotMountedMessage)
	}
	if n := len(rig.fake.Spawns()); n != 0 {
		t.Fatalf("claude was spawned %d times in a drive that is not there", n)
	}
	if _, err := os.Lstat(d.home); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("~/Drive was made: %v", err)
	}
	if rig.wasHandedOut("turn-1") && rig.settledTurn("turn-1") != nil && rig.settledTurn("turn-1").Status == stSucceeded {
		t.Fatal("the turn ran")
	}
}

// S7a: a Drive chat's uploads directory, its scratch, exists before its first turn, whichever engine runs it: the claim
// makes it, before any engine or background job of the session starts.
func TestDriveChatUploadsDirExistsAtTheFirstTurnForEveryEngine(t *testing.T) {
	d := newFakeDrive(t)
	var engines []string
	for engine := range providerRuntimes {
		engines = append(engines, engine)
	}
	sort.Strings(engines)
	if len(engines) < 7 {
		t.Fatalf("engines = %v", engines)
	}
	for _, engine := range engines {
		t.Run(engine, func(t *testing.T) {
			job := driveChatJob(t, d.home)
			job.SessionID = "0193d2a4-7b1c-7e55-9a1b-3c4d5e6f7a8b"
			job.Agent.Provider = engine
			if _, err := os.Stat(uploadsDir(job.SessionID)); !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("the uploads directory is there before the claim: %v", err)
			}
			prepareDriveChatDir(job, d.home)
			info, err := os.Stat(uploadsDir(job.SessionID))
			if err != nil || !info.IsDir() {
				t.Fatalf("no uploads directory for a %s Drive chat: %v", engine, err)
			}
			if want := filepath.Join(os.Getenv("ORBIT_HOME"), "uploads", job.SessionID); uploadsDir(job.SessionID) != want {
				t.Fatalf("uploadsDir = %q, want %q (the guidance names it)", uploadsDir(job.SessionID), want)
			}
		})
	}
}

// startIn is regionRig.start with the session's working directory named: a Drive chat's is the drive.
func (r *regionRig) startIn(job *ClaimedSession, execDir string, script ...fakeStep) {
	r.t.Helper()
	r.fake = newFakeClaude(r.t, script...)
	r.t.Setenv("PATH", r.fake.Dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	t := r.t
	r.job = job
	r.queue(RunInboxResponse{TurnID: "turn-1", Kind: "message", Content: "rename the widget"})
	r.pool = newSessionPool(2)
	ctx, cancel := context.WithCancel(context.Background())
	live, added := r.pool.register(job, cancel, true)
	if !added {
		t.Fatal("the session was not registered")
	}
	r.live = live
	go func() {
		defer close(r.done)
		runInteractiveSession(NewTransport(r.server.URL, "runner-token"), job, ctx, context.Background(), execDir, nil, r.pool, live)
		r.pool.finish(live)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-r.done:
		case <-time.After(30 * time.Second):
			t.Error("the supervisor did not return after its session was cancelled")
		}
	})
}

func argvHas(argv []string, pair ...string) bool {
	for i := 0; i+len(pair) <= len(argv); i++ {
		if slices.Equal(argv[i:i+len(pair)], pair) {
			return true
		}
	}
	return false
}

func sameDir(t *testing.T, a, b string) bool {
	t.Helper()
	left, err := os.Stat(a)
	if err != nil {
		return false
	}
	right, err := os.Stat(b)
	return err == nil && os.SameFile(left, right)
}

// S7b, through a real session loop: a Drive chat's warm engine stands in the drive it started in. After a remount the
// next message's claim recycles it, and the cold start that takes its place resumes the conversation (--resume) in a
// fresh process standing in the drive as it is now, and the turn runs there.
func TestDriveChatRemountRecyclesTheWarmEngineAndResumes(t *testing.T) {
	isolateClaudeRegionEnv(t)
	d := newFakeDrive(t)
	rig := prepareRegionRig(t, regionAnswerAllowed, nil)
	job := driveChatJob(t, d.home)
	job.Agent.Env = anthropicKey()
	rig.startIn(job, d.home, answersTwoTurns...)
	if done := rig.awaitSettled("turn-1"); done.Status != stSucceeded {
		t.Fatalf("turn-1 settled %s / %q", done.Status, done.Subtype)
	}
	waitUntil(t, func() bool { return !rig.pool.isActive(rig.live) }, "turn-1 never parked")
	first := rig.fake.Spawns()[0]
	if !sameDir(t, first.Cwd, d.mount) {
		t.Fatalf("the engine started in %q, not the drive", first.Cwd)
	}
	if !argvHas(first.Argv, "--setting-sources", "user") {
		t.Fatalf("a Drive chat's claude was started without --setting-sources user: %q", first.Argv)
	}
	if !slices.Contains(entriesOf(t, filepath.Dir(uploadsDir(job.SessionID))), filepath.Base(uploadsDir(job.SessionID))) {
		t.Fatal("no uploads directory at the first turn")
	}
	if sessionEnginePID(job.SessionID) != first.PID {
		t.Fatalf("the engine recorded for the session is pid %d, want %d", sessionEnginePID(job.SessionID), first.PID)
	}

	// What the real CLI leaves after turn-1, which the fake does not write: the conversation's transcript, which a
	// --resume reads (transcript_rebuild.go).
	base, err := claudeSessionAccountDir(job.Agent.Env, d.home)
	if err != nil {
		t.Fatal(err)
	}
	transcript, err := claudeTranscriptPathIn(base, d.home, job.SessionUUID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Dir(transcript), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(transcript, []byte(`{"type":"user","message":{"role":"user","content":"rename the widget"}}`+"\n"+
		`{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"renamed it"}]}}`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		if t.Failed() {
			var pids []int
			for _, spawn := range rig.fake.Spawns() {
				pids = append(pids, spawn.PID)
			}
			var frames []string
			for _, frame := range rig.fake.Stdin() {
				frames = append(frames, fmt.Sprintf("%v/%v", frame["type"], frame["pid"]))
			}
			rig.mu.Lock()
			var events []string
			for _, e := range rig.events {
				events = append(events, e.Type+"@"+e.TurnID)
			}
			handed := append([]string(nil), rig.handedOut...)
			rig.mu.Unlock()
			t.Logf("spawn pids %v; stdin %v; handed out %v; events %v; errors %q; engine pid %d",
				pids, frames, handed, events, rig.errors(), sessionEnginePID(job.SessionID))
		}
	})
	d.remount(t)
	// The next message's claim, as the control plane hands it for a session that has run a turn. Its message is queued
	// once the fresh engine is up: a control plane hands a turn the recycled engine's poller had already taken to the
	// next generation when that generation's lease is released (release-leases), which this test's stub does not do.
	claim := *rig.job
	claim.Resume = true
	if _, ok := rig.pool.activatePrepared(&claim, nil); !ok {
		t.Fatal("the claim did not activate the session")
	}
	waitUntil(t, func() bool { return len(rig.fake.Spawns()) == 2 }, "no fresh engine was started after the remount")
	rig.queue(RunInboxResponse{TurnID: "turn-2", Kind: "message", Content: secondMessage})
	if done := rig.awaitSettled("turn-2"); done.Status != stSucceeded {
		t.Fatalf("turn-2 settled %s / %q, want it run in a fresh engine", done.Status, done.Subtype)
	}
	spawns := rig.fake.Spawns()
	if len(spawns) != 2 {
		t.Fatalf("claude was spawned %d times, want twice: the engine on the dead mount is replaced", len(spawns))
	}
	second := spawns[1]
	if !argvHas(second.Argv, "--resume", job.SessionUUID) {
		t.Fatalf("the fresh engine does not resume the conversation: %q", second.Argv)
	}
	if !sameDir(t, second.Cwd, d.mount) {
		t.Fatalf("the fresh engine stands in %q, not the drive mounted now", second.Cwd)
	}
	if !processGoneWithin(first.PID, fakeClaudeTimeout) {
		t.Fatalf("the engine on the dead mount (pid %d) is still running", first.PID)
	}
}

// S7b's other side: while the drive stands, the next message goes to the warm engine.
func TestDriveChatWarmEngineIsReusedWhileTheDriveStands(t *testing.T) {
	isolateClaudeRegionEnv(t)
	d := newFakeDrive(t)
	rig := prepareRegionRig(t, regionAnswerAllowed, nil)
	job := driveChatJob(t, d.home)
	job.Agent.Env = anthropicKey()
	rig.startIn(job, d.home, answersTwoTurns...)
	rig.awaitSettled("turn-1")
	waitUntil(t, func() bool { return !rig.pool.isActive(rig.live) }, "turn-1 never parked")
	rig.queue(RunInboxResponse{TurnID: "turn-2", Kind: "message", Content: secondMessage})
	claim := *rig.job
	claim.Resume = true
	if _, ok := rig.pool.activatePrepared(&claim, nil); !ok {
		t.Fatal("the claim did not activate the session")
	}
	if done := rig.awaitSettled("turn-2"); done.Status != stSucceeded {
		t.Fatalf("turn-2 settled %s / %q", done.Status, done.Subtype)
	}
	if n := len(rig.fake.Spawns()); n != 1 {
		t.Fatalf("claude was spawned %d times, want once: nothing changed under the warm engine", n)
	}
}

// S7b, the check itself: a process's cwd against the directory as it is named now, by device and inode.
func TestDriveEngineCwdStaleReadsTheProcessCwdByDeviceAndInode(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("/proc/<pid>/cwd is Linux's")
	}
	d := newFakeDrive(t)
	cmd := exec.Command("sleep", "60")
	cmd.Dir = d.home
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _, _ = cmd.Process.Wait() })
	pid := cmd.Process.Pid
	if driveEngineCwdStale(pid, d.home) {
		t.Fatal("an engine standing in the drive mounted now is stale")
	}
	if driveEngineCwdStale(0, d.home) {
		t.Fatal("no engine is stale")
	}
	t.Run("ENOTCONN", func(t *testing.T) {
		driveMountStat = func(path string) (os.FileInfo, error) {
			if strings.HasSuffix(path, "/cwd") {
				return nil, &fs.PathError{Op: "stat", Path: path, Err: syscall.ENOTCONN}
			}
			return os.Stat(path)
		}
		defer func() { driveMountStat = os.Stat }()
		if !driveEngineCwdStale(pid, d.home) {
			t.Fatal("an engine whose cwd answers ENOTCONN is not stale")
		}
	})
	d.remount(t)
	if !driveEngineCwdStale(pid, d.home) {
		t.Fatal("an engine standing on the drive mounted before is not stale")
	}
	_ = cmd.Process.Kill()
	_, _ = cmd.Process.Wait()
	if driveEngineCwdStale(pid, d.home) {
		t.Fatal("an engine that is gone is stale")
	}
}

// S7c: Claude Code takes only the user's settings in a Drive chat, so nothing the drive holds is project
// configuration; every other session keeps its project's.
func TestDriveChatClaudeStartsWithUserSettingsOnly(t *testing.T) {
	d := newFakeDrive(t)
	if args := claudeCommandArgs(driveChatJob(t, d.home), t.TempDir(), true); !argvHas(args, "--setting-sources", "user") {
		t.Fatalf("a Drive chat's argv: %q", args)
	}
	inDrive := claudeSpawnJob(t)
	inDrive.WorkDir = filepath.Join(d.home, "Projects")
	if args := claudeCommandArgs(inDrive, t.TempDir(), true); !argvHas(args, "--setting-sources", "user") {
		t.Fatalf("a session working in the drive: %q", args)
	}
	plain := claudeSpawnJob(t)
	plain.WorkDir = t.TempDir()
	if args := claudeCommandArgs(plain, t.TempDir(), true); slices.Contains(args, "--setting-sources") {
		t.Fatalf("a session outside the drive lost its project settings: %q", args)
	}
	check := driveChatJob(t, d.home)
	check.Agent.ScheduledCheckOnly = true
	if args := claudeCommandArgs(check, t.TempDir(), true); !argvHas(args, "--setting-sources", "") || argvHas(args, "--setting-sources", "user") {
		t.Fatalf("a check-only run keeps its own switch: %q", args)
	}
}

// S7d: the git and statfs probes and the repository and slash-command scans leave the drive alone; another workspace is
// probed as before.
func TestDriveChatProbesSkipTheDrive(t *testing.T) {
	d := newFakeDrive(t)
	for _, dir := range []string{d.mount, filepath.Join(d.mount, ".claude", "commands")} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if out, err := exec.Command("git", "init", "-q", d.mount).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
	repo := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", repo).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v: %s", err, out)
	}
	probes := scanAgentDirs(context.Background(), []AgentDirTarget{
		{AgentID: "drive", WorkDir: d.home},
		{AgentID: "repo", WorkDir: repo},
	})
	if len(probes) != 2 {
		t.Fatalf("probes = %+v", probes)
	}
	drive, other := probes[0], probes[1]
	if !drive.Exists || drive.IsGitRepo || drive.FreeBytes != nil || drive.TotalBytes != nil || drive.RepoURL != "" {
		t.Fatalf("the drive was probed: %+v", drive)
	}
	if !other.Exists || !other.IsGitRepo || other.FreeBytes == nil {
		t.Fatalf("another workspace was not probed: %+v", other)
	}
	d.setMounted(t, false)
	if gone := scanAgentDirs(context.Background(), []AgentDirTarget{{AgentID: "drive", WorkDir: d.home}}); gone[0].Exists {
		t.Fatalf("an unmounted drive reads as there: %+v", gone[0])
	}

	agents := &runnerAgentList{agents: []RunnerAgent{{ID: "drive", WorkDir: d.home}, {ID: "repo", WorkDir: repo}}}
	agents.noteSessionDir("drive", d.home)
	for _, dir := range agents.repoDirs() {
		if onDrive(dir.Dir) {
			t.Fatalf("the repository scan reads the drive: %+v", agents.repoDirs())
		}
	}
	if roots := agents.assetRoots(); len(roots) != 1 || roots[0].agentID != "repo" {
		t.Fatalf("the slash-command scan reads the drive: %+v", roots)
	}
	for _, spelling := range []string{d.home, d.home + "/Projects", d.mount, d.parent} {
		if !onDrive(spelling) {
			t.Fatalf("%q is not read as the drive", spelling)
		}
	}
	for _, elsewhere := range []string{repo, d.home + ".local-2026", "", filepath.Dir(d.home)} {
		if onDrive(elsewhere) {
			t.Fatalf("%q is read as the drive", elsewhere)
		}
	}
}

// S7b: a Drive chat's background jobs start in its uploads directory and are kept out of the drive; another session's
// start in its working directory as before.
func TestDriveChatBackgroundJobsStartInTheUploadsDir(t *testing.T) {
	d := newFakeDrive(t)
	job := driveChatJob(t, d.home)
	dir, others := bgJobDirs(job, d.home)
	if dir != uploadsDir(job.SessionID) || len(others) != 0 {
		t.Fatalf("bgJobDirs = %q, %q, want the uploads directory alone", dir, others)
	}
	svc := &bgJobService{execDir: dir, extraDirs: others}
	if got, err := svc.resolveDir(""); err != nil || got != uploadsDir(job.SessionID) {
		t.Fatalf("a job naming no cwd starts in %q (%v)", got, err)
	}
	if got, err := svc.resolveDir(d.home); err == nil {
		t.Fatalf("a job may start in the drive: %q", got)
	}
	plain := claudeSpawnJob(t)
	work := t.TempDir()
	plain.WorkDir = work
	if dir, others := bgJobDirs(plain, work); dir != work || !slices.Contains(others, uploadsDir(plain.SessionID)) {
		t.Fatalf("another session's jobs: %q, %q", dir, others)
	}
}

// S7b: Cursor's sandbox is given the drive through the mount's parent, never a bind of the mount a working directory
// in the drive resolves to, which would keep the dead mount after a remount.
func TestCursorSandboxBindsTheDriveParentNotTheMount(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("bwrap binds are Linux's")
	}
	d := newFakeDrive(t)
	t.Setenv("ORBIT_HOME", t.TempDir())
	if err := os.MkdirAll(runnerCacheRoot(), 0o700); err != nil {
		t.Fatal(err)
	}
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "bwrap"), []byte("#!/bin/sh\nexit 0\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	sandbox, reason := detectCursorSandbox(context.Background(), nil, d.home)
	if sandbox == nil {
		t.Fatalf("no sandbox: %s", reason)
	}
	if !slices.Contains(sandbox.roots, d.parent) {
		t.Fatalf("roots %q do not grant the drive's parent %q", sandbox.roots, d.parent)
	}
	for _, root := range sandbox.roots {
		if root == d.mount || strings.HasPrefix(root, d.mount+"/") {
			t.Fatalf("roots %q bind the mount itself", sandbox.roots)
		}
	}
}

// S7e: the runner declares drive-chat-cwd/v1, spelled as the control plane gates the claim on it.
func TestRunnerDeclaresDriveChatCwd(t *testing.T) {
	if !strings.Contains(","+runnerCapabilitiesV1+",", ","+driveChatCwdCapabilityV1+",") {
		t.Fatalf("runner capabilities %q do not declare %s", runnerCapabilitiesV1, driveChatCwdCapabilityV1)
	}
	shared, err := os.ReadFile("../shared/src/driveChat.ts")
	if err != nil {
		t.Fatal(err)
	}
	if want := "export const DRIVE_CHAT_CWD_V1 = '" + driveChatCwdCapabilityV1 + "';"; !strings.Contains(string(shared), want) {
		t.Fatalf("@orbit/shared does not say %s", want)
	}
}
