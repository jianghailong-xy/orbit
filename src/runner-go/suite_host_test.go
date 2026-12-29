package main

import (
	"path/filepath"
	"testing"
)

// A test that sets no ORBIT_HOME of its own finds the suite's (standOffTheHost), never the checkouts, uploads and
// config of a runner on this machine.
func TestATestWithoutAHomeOfItsOwnStaysOffTheHostsSessions(t *testing.T) {
	if suiteOrbitHome == "" || machineHome() != suiteOrbitHome {
		t.Fatalf("Orbit's home is %q, want the suite's own %q", machineHome(), suiteOrbitHome)
	}
	if got, want := worktreesDir(), filepath.Join(suiteOrbitHome, "worktrees"); got != want {
		t.Fatalf("session checkouts are looked for in %q, want %q", got, want)
	}
}
