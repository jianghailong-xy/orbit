package main

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// The run Pod's spec gives the probe targets in the environment, as managed-sandbox-pods.ts writes them.
func TestProbeTargetsFromEnv(t *testing.T) {
	t.Setenv(probeTargetsEnv, "10.0.0.1:6443,192.168.1.5:22, 169.254.169.254:80,")
	want := []string{"10.0.0.1:6443", "192.168.1.5:22", "169.254.169.254:80"}
	if got := probeTargetsFromEnv(); !reflect.DeepEqual(got, want) {
		t.Fatalf("probeTargetsFromEnv() = %q, want %q", got, want)
	}
	if err := parseProbeTargets(probeTargetsFromEnv()); err != nil {
		t.Fatalf("the Pod's targets are refused: %v", err)
	}
	t.Setenv(probeTargetsEnv, "")
	if got := probeTargetsFromEnv(); len(got) != 0 {
		t.Fatalf("an empty variable gave %q", got)
	}
	if err := parseProbeTargets(probeTargetsFromEnv()); err == nil {
		t.Fatal("no targets at all were accepted")
	}
}

// `install PATH` puts this binary at PATH, as `copy-self --to PATH` does.
func TestInstallCopiesThisBinary(t *testing.T) {
	to := filepath.Join(t.TempDir(), "init")
	if code := installMain([]string{to}); code != 0 {
		t.Fatalf("install exited %d", code)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(to)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatal("the installed copy differs from this binary")
	}
	if info, err := os.Stat(to); err != nil || info.Mode().Perm()&0o111 == 0 {
		t.Fatalf("the installed copy is not executable: %v %v", info, err)
	}
	for _, bad := range [][]string{nil, {"relative/init"}, {to, "extra"}} {
		if code := installMain(bad); code != 2 {
			t.Errorf("install %q exited %d, want 2", bad, code)
		}
	}
}
