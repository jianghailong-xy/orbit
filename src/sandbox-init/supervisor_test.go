package main

import (
	"context"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// freeAddr returns a loopback address nothing listens on (a refused target).
func freeAddr(t *testing.T) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := ln.Addr().String()
	ln.Close()
	return addr
}

func listen(t *testing.T, addr string) net.Listener {
	t.Helper()
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	return ln
}

func TestEgressProofPassesWhenEveryTargetIsRefused(t *testing.T) {
	targets := []string{freeAddr(t), freeAddr(t)}
	took, connected := proveEgress(context.Background(), targets, 5*time.Second, 10*time.Millisecond, time.Second)
	if connected != nil {
		t.Fatalf("connected: %v", connected)
	}
	if took >= 5*time.Second {
		t.Errorf("took %v", took)
	}
}

// An unconfined Pod: a target still connects when the budget runs out, and the proof names it.
func TestEgressProofFailsWhileATargetConnects(t *testing.T) {
	open := listen(t, "127.0.0.1:0").Addr().String()
	targets := []string{freeAddr(t), open}
	took, connected := proveEgress(context.Background(), targets, 300*time.Millisecond, 20*time.Millisecond, time.Second)
	if !reflect.DeepEqual(connected, []string{open}) {
		t.Fatalf("connected %v, want [%s]", connected, open)
	}
	if took < 300*time.Millisecond {
		t.Errorf("gave up after %v, before the budget", took)
	}
}

// The policy arrives after the process starts: the proof waits for it, then needs a second clean round.
func TestEgressProofWaitsForThePolicy(t *testing.T) {
	ln := listen(t, "127.0.0.1:0")
	go func() { time.Sleep(150 * time.Millisecond); ln.Close() }()
	took, connected := proveEgress(context.Background(), []string{ln.Addr().String()}, 5*time.Second, 20*time.Millisecond, time.Second)
	if connected != nil {
		t.Fatalf("connected: %v", connected)
	}
	if took < 150*time.Millisecond {
		t.Errorf("proven after %v, while the target still listened", took)
	}
}

func TestProbeTargetsMustBeIPAndPort(t *testing.T) {
	if err := parseProbeTargets([]string{"10.66.0.2:3300", "[fd00::1]:6443"}); err != nil {
		t.Errorf("valid targets refused: %v", err)
	}
	for _, bad := range [][]string{nil, {"kubernetes.default:443"}, {"10.0.0.1"}, {"10.0.0.1:0"}, {"10.0.0.1:x"}} {
		if err := parseProbeTargets(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

// After the proof, a refused target that starts to connect is reported at the next re-probe.
func TestReprobeReportsATargetThatBecomesReachable(t *testing.T) {
	addr := freeAddr(t)
	s := &supervisor{targets: []string{addr}, state: "confined"}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go s.reprobeLoop(ctx, 50*time.Millisecond)
	time.Sleep(200 * time.Millisecond)
	if st := s.status(); len(st.Breaches) != 0 || st.LastReprobeAt == "" {
		t.Fatalf("before: %+v", st)
	}
	listen(t, addr)
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if st := s.status(); len(st.Breaches) > 0 {
			if st.Breaches[0].Target != addr {
				t.Fatalf("breach %+v", st.Breaches[0])
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the reachable target was not reported")
}

// A sandbox's root may hold links planted by an earlier run; no mount may follow them out of the root.
func TestMountTargetsNeverFollowLinks(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	if err := os.Symlink(outside, root+"/run"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(root+"/etc", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside+"/resolv", root+"/etc/resolv.conf"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+"/proc", []byte("a file where a directory belongs"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		rel  string
		file bool
	}{{"run", false}, {"etc/resolv.conf", true}, {"proc", false}, {"sys", false}, {"etc/hosts", true}} {
		got, err := prepareMountTarget(root, c.rel, c.file)
		if err != nil {
			t.Fatalf("%s: %v", c.rel, err)
		}
		if got != filepath.Join(root, c.rel) {
			t.Errorf("%s: %s", c.rel, got)
		}
		fi, err := os.Lstat(got)
		if err != nil {
			t.Fatal(err)
		}
		if c.file && !fi.Mode().IsRegular() || !c.file && !fi.IsDir() {
			t.Errorf("%s is %v", c.rel, fi.Mode())
		}
	}
	if ents, _ := os.ReadDir(outside); len(ents) != 0 {
		t.Errorf("something was made outside the root: %v", ents)
	}

	// A link above the last component stops the start.
	root2 := t.TempDir()
	if err := os.Symlink(outside, root2+"/etc"); err != nil {
		t.Fatal(err)
	}
	if _, err := prepareMountTarget(root2, "etc/hosts", true); err == nil || !strings.Contains(err.Error(), "not a directory") {
		t.Errorf("a linked /etc: %v", err)
	}
}

func TestSetupMountsNeedsAnUnpackedRoot(t *testing.T) {
	err := setupMounts(filepath.Join(t.TempDir(), "rootfs"), "/etc/hosts")
	if err == nil || !strings.HasPrefix(err.Error(), "ROOTFS_MISSING") {
		t.Errorf("got %v", err)
	}
}

func TestCommandEnv(t *testing.T) {
	got := commandEnv([]string{"HOME=/home/x", "PGDATA=/var/lib/postgresql/data"})
	want := []string{"PGDATA=/var/lib/postgresql/data", "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/root"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q", got)
	}
	got = commandEnv([]string{"PATH=/usr/lib/postgresql/17/bin:/usr/bin"})
	want = []string{"PATH=/usr/lib/postgresql/17/bin:/usr/bin", "HOME=/root"}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %q", got)
	}
}
