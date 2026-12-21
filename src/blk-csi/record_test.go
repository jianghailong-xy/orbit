package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"os"
	"strconv"
	"testing"
	"time"
)

var update = flag.Bool("update", false, "rewrite testdata/record-*.json")

// The admission policy that ties a record to its plugin's node matches the record's exact bytes
// (deploy/managed-runner/blk-csi/admission-policy.yaml), and its test sends these files to an API server. A record that
// no longer looks like them needs both changed: otherwise the API refuses every record and no VM runner starts.
func TestRecordFixtures(t *testing.T) {
	at := time.Date(2026, 12, 22, 2, 3, 4, 118e6, time.UTC)
	const runner = "3f8b2c7e-5b1e-4c1a-9d1e-000000000042"
	s := start{Runner: runner, Generation: 4, Pod: identity{"mr-" + runner, "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55"},
		Node: identity{"vm-node.1", "5ad2c1e0-77d9-4c7e-9b1a-2f3e4d5c6b77"}, PVCUID: "0195c0de-0000-7000-8000-0000000000d1",
		VolumeHandle: "0001-0009-orbit-0000000000000001-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c",
		Image:        image{"kubernetes", "", "csi-vol-7f3a9b2c-4d5e-4f6a-8b9c-0d1e2f3a4b5c"}}
	d := &daemon{Unit: "orbit-blk-" + runner + ".service", InvocationID: "a1b2c3d4e5f6478899aabbccddeeff00", PID: 23177, StartedAt: at, RBDOpen: openFlag(true), Watcher: &watcher{"192.168.1.14:0/3812477220", "3812477220"}}
	running := s
	running.Daemon = d
	beforeOpen := *d
	beforeOpen.RBDOpen = openFlag(false)
	beforeOpen.Watcher = nil
	starting := s
	starting.Daemon = &beforeOpen
	opening := beforeOpen
	opening.RBDOpen = openFlag(true)
	openRequested := s
	openRequested.Daemon = &opening
	checks := func(s start, proof string) []string {
		last := "ceph lists no watcher on " + s.Image.String()
		if proof == beforeRBDOpen {
			last = "QSD has no RBD block node and never exported " + s.Image.String()
		}
		return []string{
			"unit " + s.unit() + " is not active",
			"pid " + strconv.Itoa(s.Daemon.PID) + " (started " + s.Daemon.StartedAt.Format(time.RFC3339Nano) + ") is gone",
			"no process on " + s.Node.Name + " serves " + s.Image.String(),
			"unit " + s.unit() + " cgroup is empty",
			last,
		}
	}
	for name, r := range map[string]record{
		"reserved":   {Version: 1, Start: s},
		"starting":   {Version: 1, Start: starting},
		"opening":    {Version: 1, Start: openRequested},
		"running":    {Version: 1, Start: running},
		"incomplete": {Version: 1, Start: s, Stop: &stop{Verdict: notStopped, JudgedAt: at, Holders: []string{"incomplete daemon identity"}}},
		"notstopped": {Version: 1, Start: running, Stop: &stop{Verdict: notStopped, JudgedAt: at, Daemon: d,
			Holders: []string{`cannot inspect unit: exit <1> "x" \ ` + "\n", "ceph watcher"}}},
		"stopped-before-open": {Version: 1, Start: starting, Stop: &stop{Verdict: stopped, JudgedAt: at, Daemon: starting.Daemon, Proof: beforeRBDOpen, Checks: checks(starting, beforeRBDOpen)}},
		"stopped-opening":     {Version: 1, Start: openRequested, Stop: &stop{Verdict: stopped, JudgedAt: at, Daemon: openRequested.Daemon, Proof: nodeAndCeph, Checks: checks(openRequested, nodeAndCeph)}},
		"stopped":             {Version: 1, Start: running, Stop: &stop{Verdict: stopped, JudgedAt: at, Daemon: d, Proof: nodeAndCeph, Checks: checks(running, nodeAndCeph)}},
	} {
		got, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		path := "testdata/record-" + name + ".json"
		if *update {
			if err := os.WriteFile(path, got, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if want, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Errorf("%s: %v\n%s", path, err, got)
		}
	}
}
