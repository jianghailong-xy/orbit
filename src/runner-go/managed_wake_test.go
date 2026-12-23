//go:build linux

package main

import (
	"bufio"
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

// A managed runner woken on a volume of many checkouts, started for real: `orbit run` (cmdRun) in a process of its
// own, against the runner link tests' control plane and link gateway (link_harness_test.go, link_work_harness_test.go),
// on a volume seeded in a temporary directory whose .orbit-tmp stands in for its /tmp.

// TestManagedRunnerProcess is not a test of its own: the tests below run the test binary with
// ORBIT_TEST_RUNNER_PROCESS=1 as the runner's process.
func TestManagedRunnerProcess(t *testing.T) {
	if os.Getenv("ORBIT_TEST_RUNNER_PROCESS") != "1" {
		t.Skip("the runner process of the managed wake tests")
	}
	takeRunnerProcessTestHooks()
	cmdRun()
}

// takeRunnerProcessTestHooks sets, in a runner process the tests below start, what their environment asks for: the
// volume's /tmp, and a file whose existence the startup volume work waits for.
func takeRunnerProcessTestHooks() {
	managedTmpDir = os.Getenv("ORBIT_TEST_MANAGED_TMP")
	if hold := os.Getenv("ORBIT_TEST_HOLD_VOLUME_WORK"); hold != "" {
		startupVolumeWorkHook = func() { waitForFile(hold) }
	}
	// The start's record of a woken instance's credential and its drive link wait until this file exists.
	if hold := os.Getenv("ORBIT_TEST_HOLD_START_RECORD"); hold != "" {
		startupReadsHook = func(what string) {
			if what == "recording the instance's credential on the volume" || what == "making the drive link" {
				waitForFile(hold)
			}
		}
	}
	// The one engine whose model catalog is read: this Grok.
	if exe := os.Getenv("ORBIT_TEST_CATALOG_GROK"); exe != "" {
		catalogRuntimes = []catalogRuntime{{providerGrok, func() bool { return true }, func(ctx context.Context) ([]ModelInfo, error) {
			return fetchGrokModelCatalogWith(ctx, exe, os.Environ())
		}}}
	}
	// The drive's mount directory under this root, and ~/Drive in the volume's home.
	if root := os.Getenv("ORBIT_TEST_DRIVE_ROOT"); root != "" {
		driveParentPath = filepath.Join(root, "run", "orbit-drive")
		driveMountPath = filepath.Join(driveParentPath, "drive")
		driveHomePath = filepath.Join(os.Getenv("ORBIT_TEST_CONTAINER_ROOT"), "Drive")
		driveStaleHomePaths = nil
	}
}

// waitForFile returns once path exists.
func waitForFile(path string) {
	for {
		if _, err := os.Stat(path); err == nil {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// wakeVolume is a managed runner's data volume: HOME, with ORBIT_HOME, the repositories, the session worktrees and
// .orbit-tmp under it.
type wakeVolume struct{ home string }

func (v wakeVolume) orbitHome() string { return filepath.Join(v.home, ".orbit") }
func (v wakeVolume) tmp() string       { return filepath.Join(v.home, managedTmpSubdir) }

// newWakeVolume makes an empty volume.
func newWakeVolume(t *testing.T, root string) wakeVolume {
	t.Helper()
	v := wakeVolume{home: root}
	must(t, os.MkdirAll(filepath.Join(v.orbitHome(), "worktrees"), 0o755))
	must(t, os.MkdirAll(v.tmp(), 0o1777))
	return v
}

// seedRepositories puts repos repositories under the volume's repository root, each with refs extra branches, and
// worktrees session worktrees spread over them; with the repositories' own checkouts, repos+worktrees checkouts.
func (v wakeVolume) seedRepositories(t *testing.T, repos, worktrees, refs int) (repoDirs []string) {
	t.Helper()
	gitAt := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), "HOME="+v.home, "GIT_CONFIG_NOSYSTEM=1",
			"GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@orbit", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@orbit")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v in %s: %v\n%s", args, dir, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	root := filepath.Join(v.home, reposDirName)
	for r := 0; r < repos; r++ {
		repo := filepath.Join(root, fmt.Sprintf("repo-%d", r))
		must(t, os.MkdirAll(filepath.Join(repo, "src"), 0o755))
		gitAt(repo, "init", "-q", "-b", "main")
		for f := 0; f < 20; f++ {
			must(t, os.WriteFile(filepath.Join(repo, "src", fmt.Sprintf("file-%d.txt", f)), []byte(strings.Repeat("line\n", 50)), 0o644))
		}
		gitAt(repo, "add", "-A")
		gitAt(repo, "commit", "-q", "-m", "base")
		tip := gitAt(repo, "rev-parse", "HEAD")
		for b := 0; b < refs; b++ {
			ref := filepath.Join(repo, ".git", "refs", "heads", "orbit", fmt.Sprintf("old-%d", b))
			must(t, os.MkdirAll(filepath.Dir(ref), 0o755))
			must(t, os.WriteFile(ref, []byte(tip+"\n"), 0o644))
		}
		repoDirs = append(repoDirs, repo)
	}
	for w := 0; w < worktrees; w++ {
		repo := repoDirs[w%repos]
		gitAt(repo, "worktree", "add", "-q", "-b", fmt.Sprintf("orbit/sess-%d", w), filepath.Join(v.orbitHome(), "worktrees", fmt.Sprintf("sess-%d", w)))
	}
	return repoDirs
}

// seedTmp fills the volume's /tmp as sessions leave it: dirs directories of files files each.
func (v wakeVolume) seedTmp(t *testing.T, dirs, files int) {
	t.Helper()
	for d := 0; d < dirs; d++ {
		dir := filepath.Join(v.tmp(), fmt.Sprintf("claude-%d", d), "tasks")
		must(t, os.MkdirAll(dir, 0o700))
		for f := 0; f < files; f++ {
			must(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("out-%d.txt", f)), []byte("output\n"), 0o600))
		}
	}
}

// runnerProcess is one `orbit run` of the test binary, its log, and the gateway its link beats to.
type runnerProcess struct {
	cmd     *exec.Cmd
	started time.Time
	g       *fakeWorkGateway
	cp      *fakeLinkControlPlane
	mu      sync.Mutex
	log     strings.Builder
	exited  chan struct{}
}

func (p *runnerProcess) logText() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.log.String()
}

// firstBeat is when the gateway took the runner's first heartbeat, or zero.
func (p *runnerProcess) firstBeat() time.Time {
	p.g.mu.Lock()
	defer p.g.mu.Unlock()
	if len(p.g.arrivals) == 0 {
		return time.Time{}
	}
	return p.g.arrivals[0].at
}

func (p *runnerProcess) waitFor(t *testing.T, d time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(d)
	for !cond() {
		select {
		case <-p.exited:
			t.Fatalf("the runner exited before %s:\n%s", what, p.logText())
		default:
		}
		if time.Now().After(deadline) {
			t.Fatalf("waited %s for %s:\n%s", d, what, p.logText())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// startManagedRunner starts `orbit run` as managed instance 4 on v, its link to a fresh gateway. With hold, the
// runner's startup volume work waits until that file exists; env is added to the process's environment.
func startManagedRunner(t *testing.T, v wakeVolume, hold string, env ...string) *runnerProcess {
	t.Helper()
	g, cp, certs := newWakeLink(t)
	config, err := json.Marshal(RunnerConfig{ServerURL: cp.URL, RunnerID: "runner-1", RunnerToken: "runner-token", Name: "wake-test", MaxConcurrent: 2})
	must(t, err)
	must(t, os.WriteFile(filepath.Join(v.orbitHome(), "config.json"), config, 0o600))
	env = append(append(wakeProcessEnv(),
		"ORBIT_TEST_RUNNER_PROCESS=1", "ORBIT_TEST_MANAGED_TMP="+v.tmp(), "ORBIT_TEST_HOLD_VOLUME_WORK="+hold,
		"HOME="+v.home, "ORBIT_HOME="+v.orbitHome(), "PATH=/usr/bin:/bin", "SSL_CERT_FILE="+certs, "NO_PROXY=127.0.0.1,localhost",
		"ORBIT_NO_SELFUPDATE=1", "ORBIT_NO_ENGINE_UPDATE=1",
		envManagedRunnerGeneration+"=4", envManagedRunnerPodUID+"="+testManagedPodUID), env...)
	return spawnRunnerProcess(t, g, cp, env, v.home, "TestManagedRunnerProcess")
}

// newWakeLink is a fresh link gateway, the control plane that hands out its link, and a file holding the
// gateway's certificate for SSL_CERT_FILE.
func newWakeLink(t *testing.T) (*fakeWorkGateway, *fakeLinkControlPlane, string) {
	t.Helper()
	g := newFakeWorkGateway(t)
	cp := newFakeLinkControlPlane(t, g.linkURL())
	certs := filepath.Join(t.TempDir(), "gateway.pem")
	must(t, os.WriteFile(certs, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: g.Certificate().Raw}), 0o644))
	return g, cp, certs
}

// wakeProcessEnv is this test process's environment without what a runner process is given its own of.
func wakeProcessEnv() []string {
	env := []string{}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch strings.ToUpper(key) {
		case "HOME", "ORBIT_HOME", "PATH", "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "NO_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR",
			envManagedRunnerGeneration, envManagedRunnerPodUID:
			continue
		}
		if strings.HasPrefix(key, "ORBIT_") {
			continue
		}
		env = append(env, entry)
	}
	return env
}

// closeInheritedFilesOnExec keeps the files this test process was started with from the processes it starts. Go closes only
// the files it opened itself on an exec, so one inherited open, as flock(1) hands its lock to the command it runs, goes
// on through the runner to every engine: an engine that outlived its test kept that lock.
func closeInheritedFilesOnExec(t *testing.T) {
	t.Helper()
	entries, err := os.ReadDir("/proc/self/fd")
	must(t, err)
	for _, entry := range entries {
		if fd, err := strconv.Atoi(entry.Name()); err == nil && fd > 2 {
			syscall.CloseOnExec(fd)
		}
	}
}

// spawnRunnerProcess runs the test binary's test named run, in dir with env, as a runner process linked through g.
func spawnRunnerProcess(t *testing.T, g *fakeWorkGateway, cp *fakeLinkControlPlane, env []string, dir, run string) *runnerProcess {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^"+run+"$", "-test.timeout=0")
	cmd.Env = env
	cmd.Dir = dir
	out, err := cmd.StdoutPipe()
	must(t, err)
	cmd.Stderr = cmd.Stdout
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	closeInheritedFilesOnExec(t)
	p := &runnerProcess{cmd: cmd, g: g, cp: cp, exited: make(chan struct{})}
	p.started = time.Now()
	must(t, cmd.Start())
	go func() {
		scanner := bufio.NewScanner(out)
		scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
		for scanner.Scan() {
			p.mu.Lock()
			p.log.WriteString(scanner.Text() + "\n")
			p.mu.Unlock()
		}
		_ = cmd.Wait()
		close(p.exited)
	}()
	t.Cleanup(func() {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGTERM)
		select {
		case <-p.exited:
		case <-time.After(15 * time.Second):
			// With the engine processes it started, each of which leads a process group of its own.
			_ = terminateProcessTree(cmd.Process.Pid)
			<-p.exited
		}
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		deadline := time.Now().Add(5 * time.Second)
		for syscall.Kill(-cmd.Process.Pid, 0) == nil && time.Now().Before(deadline) {
			time.Sleep(10 * time.Millisecond)
		}
	})
	return p
}

// A woken managed runner links and sends its first heartbeat while its volume check and /tmp emptying are still held
// back; released, both run to the end afterwards and repair and remove what they always did.
func TestManagedRunnerLinksAndBeatsBeforeItsVolumeWorkEnds(t *testing.T) {
	if testing.Short() {
		t.Skip("starts a runner process")
	}
	v := newWakeVolume(t, t.TempDir())
	repos := v.seedRepositories(t, 2, 4, 5)
	v.seedTmp(t, 3, 5)
	gitDir := filepath.Join(repos[0], ".git")
	staleLock := filepath.Join(gitDir, "refs", "heads", "orbit", "sess-0.lock")
	must(t, os.WriteFile(staleLock, []byte("x\n"), 0o644))
	mainRef := filepath.Join(gitDir, "refs", "heads", "main")
	tip, err := os.ReadFile(mainRef)
	must(t, err)
	must(t, os.WriteFile(mainRef, nil, 0o644)) // a cut left main empty; its reflog still names the tip
	hold := filepath.Join(t.TempDir(), "release")

	p := startManagedRunner(t, v, hold)
	p.waitFor(t, 60*time.Second, "the first heartbeat", func() bool { return !p.firstBeat().IsZero() })
	logs := p.logText()
	for _, early := range []string{"volume check: ", "emptied at start", "startup volume work finished"} {
		if strings.Contains(logs, early) {
			t.Fatalf("the log says %q before the volume work was released:\n%s", early, logs)
		}
	}
	if !onDisk(staleLock) {
		t.Fatal("the stale lock went before the volume work was released")
	}
	t.Logf("first heartbeat %s after the start, the volume work still held back", p.firstBeat().Sub(p.started).Round(time.Millisecond))

	must(t, os.WriteFile(hold, nil, 0o644))
	p.waitFor(t, 60*time.Second, "the startup volume work to finish", func() bool {
		return strings.Contains(p.logText(), "startup volume work finished")
	})
	logs = p.logText()
	for _, want := range []string{
		"volume check: 6 checkouts in 2 repositories after start; 1 stale lock files removed, 1 branches restored, 0 checkouts damaged",
		"temporary directory " + v.tmp() + " emptied at start: removed 3 entries",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
	if onDisk(staleLock) {
		t.Error("the stale lock is still there")
	}
	if got, _ := os.ReadFile(mainRef); strings.TrimSpace(string(got)) != strings.TrimSpace(string(tip)) {
		t.Errorf("main reads %q, want it restored to %q", got, tip)
	}
	if names := tmpNames(t, v.tmp()); len(names) != 0 {
		t.Errorf("/tmp holds %v once emptied", names)
	}
}

var startupBeatAfterStart = regexp.MustCompile(`startup heartbeat: taken, ([0-9.]+[a-zµ]+) after the runner started`)
var volumeWorkTook = regexp.MustCompile(`startup volume work finished ([0-9.]+[a-zµ]+) after it began`)

// The timing the managed wake task asks for: start to first heartbeat on a volume of ~50 checkouts in several
// repositories and a full /tmp, against the same start on an empty volume. Opt in with ORBIT_WAKE_TIMING=1 (it seeds
// tens of thousands of files); ORBIT_WAKE_TIMING_ROOT puts the volumes on another filesystem than the test's
// temporary directory, ORBIT_WAKE_TIMING_RUNS sets the runs per volume.
func TestManagedWakeTimingOnAHeavyVolume(t *testing.T) {
	if os.Getenv("ORBIT_WAKE_TIMING") != "1" {
		t.Skip("set ORBIT_WAKE_TIMING=1 to time a managed wake on a heavy volume")
	}
	root := os.Getenv("ORBIT_WAKE_TIMING_ROOT")
	if root == "" {
		root = t.TempDir()
	} else {
		dir, err := os.MkdirTemp(root, "wake-timing-")
		must(t, err)
		t.Cleanup(func() { _ = os.RemoveAll(dir) })
		root = dir
	}
	runs := 3
	if n, err := strconv.Atoi(os.Getenv("ORBIT_WAKE_TIMING_RUNS")); err == nil && n > 0 {
		runs = n
	}
	const repos, worktrees, refs, tmpDirs, tmpFiles = 6, 44, 400, 200, 250 // 50 checkouts in 6 repositories
	heavy := newWakeVolume(t, filepath.Join(root, "heavy"))
	heavy.seedRepositories(t, repos, worktrees, refs)
	empty := newWakeVolume(t, filepath.Join(root, "empty"))

	type sample struct{ beat, logged, volumeWork string }
	firstBeats := map[string][]time.Duration{}
	var lines []string
	for run := 0; run < runs; run++ {
		for _, c := range []struct {
			name string
			v    wakeVolume
		}{{"heavy", heavy}, {"empty", empty}} {
			if c.name == "heavy" {
				c.v.seedTmp(t, tmpDirs, tmpFiles)
			}
			p := startManagedRunner(t, c.v, "")
			p.waitFor(t, 120*time.Second, "the first heartbeat", func() bool { return !p.firstBeat().IsZero() })
			beat := p.firstBeat().Sub(p.started)
			p.waitFor(t, 300*time.Second, "the volume check and the /tmp emptying", func() bool {
				logs := p.logText()
				return strings.Contains(logs, "checkouts in") && strings.Contains(logs, "emptied at start")
			})
			logs := p.logText()
			s := sample{beat: beat.Round(time.Millisecond).String()}
			if m := startupBeatAfterStart.FindStringSubmatch(logs); m != nil {
				s.logged = m[1]
			}
			if m := volumeWorkTook.FindStringSubmatch(logs); m != nil {
				s.volumeWork = m[1]
			}
			for _, line := range strings.Split(logs, "\n") {
				if strings.Contains(line, "volume check: ") && strings.Contains(line, "checkouts in") ||
					strings.Contains(line, "emptied at start") {
					lines = append(lines, c.name+": "+line)
				}
			}
			if os.Getenv("ORBIT_WAKE_TIMING_LOGS") != "" {
				t.Logf("%s volume, run %d, the runner's log:\n%s", c.name, run+1, logs)
			}
			firstBeats[c.name] = append(firstBeats[c.name], beat)
			t.Logf("run %d, %s volume: first heartbeat at the gateway %s after the process started (runner's own line: %s); startup volume work took %s",
				run+1, c.name, s.beat, s.logged, s.volumeWork)
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGTERM)
			select {
			case <-p.exited:
			case <-time.After(15 * time.Second):
				_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
				<-p.exited
			}
		}
	}
	for _, line := range lines {
		t.Log(line)
	}
	median := func(ds []time.Duration) time.Duration {
		sorted := append([]time.Duration(nil), ds...)
		sort.Slice(sorted, func(i, j int) bool { return sorted[i] < sorted[j] })
		return sorted[len(sorted)/2]
	}
	h, e := median(firstBeats["heavy"]), median(firstBeats["empty"])
	t.Logf("median start to first heartbeat: heavy volume (%d checkouts in %d repositories, %d files in /tmp) %s, empty volume %s, difference %s",
		repos+worktrees, repos, tmpDirs*tmpFiles, h.Round(time.Millisecond), e.Round(time.Millisecond), (h - e).Round(time.Millisecond))
	if h-e > 2*time.Second {
		t.Errorf("a heavy volume's first heartbeat came %s after an empty one's, want within 2s", (h - e).Round(time.Millisecond))
	}
}
