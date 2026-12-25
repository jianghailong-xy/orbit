//go:build linux

package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// sessionCalls are the reclaims and claims the runner has sent, over its link or straight to the control plane.
func (p *runnerProcess) sessionCalls() []string {
	_, rpcs, _ := p.g.snapshot()
	var calls []string
	for _, rpc := range rpcs {
		if strings.Contains(rpc.path, "/sessions/reclaim") || strings.Contains(rpc.path, "/sessions/claim") {
			calls = append(calls, rpc.method+" "+rpc.path)
		}
	}
	for _, req := range p.cp.everything() {
		if strings.Contains(req.path, "/sessions/reclaim") || strings.Contains(req.path, "/sessions/claim") {
			calls = append(calls, req.method+" "+req.path)
		}
	}
	return calls
}

// feedFIFO opens the named pipe a blocked read is waiting on and writes data into it, which ends that read.
func feedFIFO(t *testing.T, path string, data []byte) {
	t.Helper()
	opened := make(chan error, 1)
	go func() {
		f, err := os.OpenFile(path, os.O_WRONLY, 0)
		if err == nil {
			_, err = f.Write(data)
			if closeErr := f.Close(); err == nil {
				err = closeErr
			}
		}
		opened <- err
	}()
	select {
	case err := <-opened:
		must(t, err)
	case <-time.After(30 * time.Second):
		t.Fatalf("nothing read %s within 30s", path)
	}
}

// A woken managed runner whose start reads the volume slowly: the record of a job in a run directory and the owner
// secret ledger are named pipes, so reading either blocks until the test writes it, as a cold read of a volume just
// attached holds the start. The runner links and sends its first heartbeat while both reads are blocked; nothing is
// reclaimed or claimed until they have ended; and released, the start still discards the record, removes the
// Antigravity sign-in copy a killed agy left and the owner secret that expired, before the reclaim.
func TestManagedRunnerLinksAndBeatsWhileItsStartupReadsAreBlocked(t *testing.T) {
	if testing.Short() {
		t.Skip("starts a runner process")
	}
	v := newWakeVolume(t, t.TempDir())
	v.seedRepositories(t, 1, 2, 1)
	runs := filepath.Join(v.orbitHome(), "runs")
	const jobSession, agySession = "00000001-0000-4000-8000-000000000000", "00000002-0000-4000-8000-000000000000"
	record := filepath.Join(runs, jobSession, "bg-jobs", "bgj_00000000b10c.json")
	must(t, os.MkdirAll(filepath.Dir(record), 0o700))
	must(t, syscall.Mkfifo(record, 0o600))
	ledger := filepath.Join(v.orbitHome(), "secret-grants", "ledger.json")
	must(t, os.MkdirAll(filepath.Dir(ledger), 0o700))
	must(t, syscall.Mkfifo(ledger, 0o600))
	token := antigravityTokenFile(filepath.Join(runs, agySession, "antigravity"))
	must(t, os.MkdirAll(filepath.Dir(token), 0o700))
	must(t, os.WriteFile(token, []byte(`{"token":"left by a killed agy"}`), 0o600))
	secret := filepath.Join(v.home, "expired-secret.txt")
	must(t, os.WriteFile(secret, []byte("expired"), 0o600))

	p := startManagedRunner(t, v, "")
	p.waitFor(t, 30*time.Second, "the first heartbeat while the start's volume reads are blocked", func() bool { return !p.firstBeat().IsZero() })
	conns, _, _ := p.g.snapshot()
	if len(conns) == 0 {
		t.Fatal("the runner beat without a link")
	}
	t.Logf("linked, and the first heartbeat %s after the start, with the job record and the secret ledger unread",
		p.firstBeat().Sub(p.started).Round(time.Millisecond))
	time.Sleep(time.Second)
	if calls := p.sessionCalls(); len(calls) > 0 {
		t.Fatalf("the runner reclaimed or claimed before the jobs handed on were adopted: %v\n%s", calls, p.logText())
	}
	if !onDisk(token) {
		t.Fatal("the Antigravity sign-in copy went before the adoption ended, out of the start's order")
	}
	if strings.Contains(p.logText(), "startup volume work finished") {
		t.Fatalf("the startup volume work finished while its reads were blocked:\n%s", p.logText())
	}

	// The record names a process that is not this runner's child: discarded, with no end report.
	rec, err := json.Marshal(map[string]interface{}{
		"version": bgJobRecordVersion, "sessionId": jobSession, "jobId": "bgj_00000000b10c", "pid": 4_000_001, "kind": bgKindJob,
		"command": "sleep 300", "outputPath": filepath.Join(runs, jobSession, "bgj_00000000b10c.output"),
		"startedAt": time.Now().UTC().Format(time.RFC3339Nano),
	})
	must(t, err)
	feedFIFO(t, record, rec)
	var st syscall.Stat_t
	must(t, syscall.Stat(secret, &st))
	led, err := json.Marshal(secretLedgerFile{Version: 1, Entries: []secretLedgerEntry{{
		GrantID: "grant-expired", Path: secret, Dev: uint64(st.Dev), Ino: st.Ino, Written: true, Acked: true,
		ExpiresAt: time.Now().Add(-time.Hour),
	}}})
	must(t, err)
	if calls := p.sessionCalls(); len(calls) > 0 {
		t.Fatalf("the runner reclaimed or claimed before the expired owner secrets were removed: %v", calls)
	}
	feedFIFO(t, ledger, led)

	p.waitFor(t, 60*time.Second, "the startup reclaim", func() bool {
		return len(p.sessionCalls()) > 0 && strings.Contains(p.logText(), "the startup reclaim waited ")
	})
	logs := p.logText()
	for _, want := range []string{
		"startup: adopting the background jobs the image before handed on took ",
		"pid 4000001 is not this runner's child",
		"startup: removing leftover Antigravity sign-in copies took ",
		"startup: removing expired owner secrets took ",
		"grant grant-expired expired while the runner was stopped; its file was removed",
	} {
		if !strings.Contains(logs, want) {
			t.Errorf("the log does not say %q:\n%s", want, logs)
		}
	}
	for path, what := range map[string]string{record: "the job record", token: "the Antigravity sign-in copy", secret: "the expired secret"} {
		if onDisk(path) {
			t.Errorf("%s is still on disk once the start's reads have ended", what)
		}
	}
}

// A stop that comes while the start's reads are still blocked ends the runner at once: after a container's start there
// is no job to adopt, so nothing the reads would find has to be ended first.
func TestManagedRunnerStopsWhileItsStartupReadsAreBlocked(t *testing.T) {
	if testing.Short() {
		t.Skip("starts a runner process")
	}
	v := newWakeVolume(t, t.TempDir())
	record := filepath.Join(v.orbitHome(), "runs", "00000001-0000-4000-8000-000000000000", "bg-jobs", "bgj_00000000b10c.json")
	must(t, os.MkdirAll(filepath.Dir(record), 0o700))
	must(t, syscall.Mkfifo(record, 0o600))
	p := startManagedRunner(t, v, "")
	p.waitFor(t, 30*time.Second, "the first heartbeat", func() bool { return !p.firstBeat().IsZero() })
	must(t, syscall.Kill(p.cmd.Process.Pid, syscall.SIGTERM))
	select {
	case <-p.exited:
	case <-time.After(20 * time.Second):
		t.Fatalf("the runner was still there 20s after its stop:\n%s", p.logText())
	}
	if !strings.Contains(p.logText(), "stop finished after ") {
		t.Fatalf("the runner did not end by its own stop:\n%s", p.logText())
	}
	if calls := p.sessionCalls(); len(calls) > 0 {
		t.Fatalf("the stopping runner reclaimed or claimed before the jobs handed on were adopted: %v", calls)
	}
}
