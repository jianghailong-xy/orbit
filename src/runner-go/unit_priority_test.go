package main

import (
	"slices"
	"testing"
)

// A5 of the fuse-optimization plan: the runner serves a sandbox's worktree mount, and every file a
// sandbox makes waits on it. Both units this binary writes give it CPU, IO and memory priority over
// the host's batch work.
func TestARunnerUnitHasPriorityOverBatchWork(t *testing.T) {
	units := map[string]string{
		"renderSystemdUnit":  renderSystemdUnit("alice", "alice", "/home/alice/.orbit/bin/orbit", "/home/alice", "/home/alice/.orbit", "/usr/bin:/bin", nil),
		"hostRunnerTemplate": hostRunnerTemplate(),
	}
	for name, unit := range units {
		directives := unitDirectives(unit)
		service, install := slices.Index(directives, "[Service]"), slices.Index(directives, "[Install]")
		for _, want := range []string{"CPUWeight=1000", "IOWeight=1000", "MemoryLow=10%"} {
			i := slices.Index(directives, want)
			if i < service || i > install || service < 0 {
				t.Errorf("%s lacks %s inside [Service]:\n%s", name, want, unit)
			}
		}
	}
}
