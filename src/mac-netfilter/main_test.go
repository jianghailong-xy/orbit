package main

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

func TestMain(m *testing.M) {
	if os.Getenv("ORBIT_NETFILTER_TEST") != "" {
		main()
	}
	os.Exit(m.Run())
}

// The program ends as its child does, and the child holds the guest's end of the network as fd 3.
func TestExitsAsItsChild(t *testing.T) {
	for script, want := range map[string]int{"exit 0": 0, "exit 7": 7, "kill -9 $$": 137, "test -S /dev/fd/3 && exit 5": 5} {
		cmd := exec.Command(os.Args[0], "--", "/bin/sh", "-c", script)
		cmd.Env = append(os.Environ(), "ORBIT_NETFILTER_TEST=1")
		out, _ := cmd.CombinedOutput()
		if got := cmd.ProcessState.ExitCode(); got != want {
			t.Errorf("%q: exit %d, want %d: %s", script, got, want, out)
		}
	}
	cmd := exec.Command(os.Args[0], "--", "/no/such/program")
	cmd.Env = append(os.Environ(), "ORBIT_NETFILTER_TEST=1")
	if out, _ := cmd.CombinedOutput(); cmd.ProcessState.ExitCode() != exitFilter || !strings.Contains(string(out), "no such file") {
		t.Errorf("a child that cannot start: %v: %s", cmd.ProcessState, out)
	}
}
