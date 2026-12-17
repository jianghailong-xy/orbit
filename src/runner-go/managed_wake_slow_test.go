//go:build linux

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A managed runner woken on a volume that reads slowly, as a well-used Orbit Cloud volume (xfs on rbd-nbd) does once
// it has just been attached: start to first heartbeat, and the runner's own "startup: … took …" lines, which say where
// that time went. Started as its Pod starts it, through the container bootstrap (startManagedContainer).
//
// Opt in with ORBIT_SLOW_VOLUME=<a directory on the slow filesystem>. ORBIT_SLOW_VOLUME_COLD is a shell command run
// before each wake to empty that filesystem's caches (remounting it, say), so that every wake reads cold;
// ORBIT_SLOW_VOLUME_RUNS sets the number of wakes (3). One way to make such a filesystem, as root: a loop device under a
// dm-delay target with a read delay, formatted xfs (seed it with no delay, then reload the table with one).
func TestManagedWakeOnASlowVolume(t *testing.T) {
	root := os.Getenv("ORBIT_SLOW_VOLUME")
	if root == "" {
		t.Skip("set ORBIT_SLOW_VOLUME to a directory on a slow filesystem to time a managed wake there")
	}
	runs := 3
	if n, err := strconv.Atoi(os.Getenv("ORBIT_SLOW_VOLUME_RUNS")); err == nil && n > 0 {
		runs = n
	}
	// The production volume this stands for: 62 checkouts in 7 repositories, 87 run directories.
	const repos, worktrees, refs, runDirs = 7, 55, 50, 87
	v := wakeVolume{home: filepath.Join(root, "home")}
	seeded := filepath.Join(root, "seeded")
	if !onDisk(seeded) {
		must(t, os.RemoveAll(v.home))
		v = newWakeVolume(t, v.home)
		v.seedRepositories(t, repos, worktrees, refs)
		v.seedRunDirs(t, runDirs)
		must(t, os.WriteFile(seeded, nil, 0o644))
	}
	for run := 0; run < runs; run++ {
		// What a start removes is put back each time, so that every wake has the same to do.
		v.seedStartupLeftovers(t, runDirs)
		v.seedTmp(t, 20, 20)
		if cold := os.Getenv("ORBIT_SLOW_VOLUME_COLD"); cold != "" {
			if out, err := exec.Command("bash", "-c", cold).CombinedOutput(); err != nil {
				t.Fatalf("emptying the slow filesystem's caches: %v\n%s", err, out)
			}
		}
		p := startManagedContainer(t, v, "")
		p.waitFor(t, 10*time.Minute, "the first heartbeat", func() bool { return !p.firstBeat().IsZero() })
		beat := p.firstBeat().Sub(p.started)
		p.waitFor(t, 20*time.Minute, "the startup volume work to finish", func() bool {
			return strings.Contains(p.logText(), "startup volume work finished")
		})
		var lines []string
		for _, line := range strings.Split(p.logText(), "\n") {
			for _, mark := range []string{"startup: ", "startup heartbeat: ", "startup volume work finished", "volume check: ", "emptied at start", "online ->", "waits for the startup volume", "waited "} {
				if strings.Contains(line, mark) {
					lines = append(lines, "  "+line)
					break
				}
			}
		}
		t.Logf("wake %d: first heartbeat at the gateway %s after the process started\n%s", run+1, beat.Round(time.Millisecond), strings.Join(lines, "\n"))
		if os.Getenv("ORBIT_WAKE_TIMING_LOGS") != "" {
			t.Logf("wake %d, the runner's log:\n%s", run+1, p.logText())
		}
		_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGTERM)
		select {
		case <-p.exited:
		case <-time.After(30 * time.Second):
			_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
			<-p.exited
		}
	}
}

// slowVolumeSessionID is run directory n's session.
func slowVolumeSessionID(n int) string { return fmt.Sprintf("0000%04d-0000-4000-8000-000000000000", n) }

// seedRunDirs makes n run directories as sessions leave them: their settings, MCP config, metadata, job output, and
// an empty bg-jobs directory in most.
func (v wakeVolume) seedRunDirs(t *testing.T, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		dir := filepath.Join(v.orbitHome(), "runs", slowVolumeSessionID(i))
		must(t, os.MkdirAll(dir, 0o700))
		for _, name := range []string{"meta.json", "settings.json", "mcp.json"} {
			must(t, os.WriteFile(filepath.Join(dir, name), []byte(`{"seeded":true}`), 0o600))
		}
		for j := 0; j < 3; j++ {
			must(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("bgj_%04d%08d.output", i, j)), []byte(strings.Repeat("output\n", 200)), 0o600))
		}
		if i%3 != 0 {
			must(t, os.MkdirAll(filepath.Join(dir, "bg-jobs"), 0o700))
		}
	}
}

// seedStartupLeftovers puts back what a start removes from the volume: the records of jobs nobody hands on (every
// tenth run directory), the Antigravity sign-in copies a killed agy left (every fourth), and an expired owner secret.
func (v wakeVolume) seedStartupLeftovers(t *testing.T, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		session := slowVolumeSessionID(i)
		dir := filepath.Join(v.orbitHome(), "runs", session)
		if i%10 == 1 {
			jobID := fmt.Sprintf("bgj_%012d", i)
			record, err := json.Marshal(map[string]interface{}{
				"version": bgJobRecordVersion, "sessionId": session, "jobId": jobID, "pid": 4_000_000 + i, "kind": bgKindJob,
				"command": "sleep 300", "outputPath": filepath.Join(dir, jobID+".output"), "startedAt": time.Now().UTC().Format(time.RFC3339Nano),
			})
			must(t, err)
			must(t, os.MkdirAll(filepath.Join(dir, "bg-jobs"), 0o700))
			must(t, os.WriteFile(filepath.Join(dir, "bg-jobs", jobID+".json"), record, 0o600))
		}
		if i%4 == 2 {
			token := antigravityTokenFile(filepath.Join(dir, "antigravity"))
			must(t, os.MkdirAll(filepath.Dir(token), 0o700))
			must(t, os.WriteFile(token, []byte(`{"token":"left"}`), 0o600))
		}
	}
	secret := filepath.Join(v.home, "secret-left.txt")
	must(t, os.WriteFile(secret, []byte("expired"), 0o600))
	var st syscall.Stat_t
	must(t, syscall.Stat(secret, &st))
	ledger, err := json.Marshal(secretLedgerFile{Version: 1, Entries: []secretLedgerEntry{{
		GrantID: "grant-expired", Path: secret, Dev: uint64(st.Dev), Ino: st.Ino, Written: true, Acked: true,
		ExpiresAt: time.Now().Add(-time.Hour),
	}}})
	must(t, err)
	path := filepath.Join(v.orbitHome(), "secret-grants", "ledger.json")
	must(t, os.MkdirAll(filepath.Dir(path), 0o700))
	must(t, os.WriteFile(path, ledger, 0o600))
}
