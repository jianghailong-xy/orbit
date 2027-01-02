//go:build linux

package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

// A managed runner woken as its Pod starts it: `orbit container run` (container_bootstrap_linux.go), which checks and
// locks the volume, adopts the instance's credential and hands on to `orbit run` in the same process.

// TestManagedContainerProcess is not a test of its own: startManagedContainer runs the test binary with
// ORBIT_TEST_CONTAINER_PROCESS=1 as the container's process. The bootstrap drops every ORBIT_ variable before it hands
// on, so what the hooks read is read first.
func TestManagedContainerProcess(t *testing.T) {
	if os.Getenv("ORBIT_TEST_CONTAINER_PROCESS") != "1" {
		t.Skip("the container process of the managed wake tests")
	}
	takeRunnerProcessTestHooks()
	b := defaultContainerBootstrap()
	b.root = os.Getenv("ORBIT_TEST_CONTAINER_ROOT")
	b.uid, b.gid = os.Geteuid(), os.Getegid()
	b.requireMountFn = func() error { return nil }
	b.orbitBin = os.Args[0]
	if err := b.dispatch([]string{"run"}); err != nil {
		fmt.Println("orbit-container:", err)
		os.Exit(1)
	}
}

// startManagedContainer starts the container's process on v as the next generation of its runner, its link to a fresh
// gateway: the generation after the one v's instance marker names, as each wake of a Cloud runner is. With hold, the
// runner's startup volume work waits until that file exists; env is added to the process's environment.
func startManagedContainer(t *testing.T, v wakeVolume, hold string, env ...string) *runnerProcess {
	t.Helper()
	g, cp, certs := newWakeLink(t)
	generation := 4
	marker := filepath.Join(v.orbitHome(), "managed-instance.json")
	if data, err := os.ReadFile(marker); err == nil {
		var previous managedInstanceMarker
		must(t, json.Unmarshal(data, &previous))
		generation = previous.Generation + 1
	}
	// The volume's retained config and identity name the server the runner was made on: this wake's.
	for _, name := range []string{"config.json", "container-identity.json"} {
		path := filepath.Join(v.orbitHome(), name)
		data, err := os.ReadFile(path)
		if os.IsNotExist(err) {
			continue
		}
		must(t, err)
		var retained map[string]any
		must(t, json.Unmarshal(data, &retained))
		retained["serverUrl"] = cp.URL
		data, err = json.Marshal(retained)
		must(t, err)
		must(t, os.WriteFile(path, data, 0o600))
	}
	issued := t.TempDir()
	must(t, os.WriteFile(filepath.Join(issued, "token"), []byte(fmt.Sprintf("generation-%d-credential", generation)), 0o400))
	must(t, os.WriteFile(filepath.Join(issued, "generation"), []byte(strconv.Itoa(generation)), 0o400))
	env = append(append(wakeProcessEnv(),
		"ORBIT_TEST_CONTAINER_PROCESS=1", "ORBIT_TEST_CONTAINER_ROOT="+v.home,
		"ORBIT_TEST_MANAGED_TMP="+v.tmp(), "ORBIT_TEST_HOLD_VOLUME_WORK="+hold,
		"PATH=/usr/bin:/bin", "SSL_CERT_FILE="+certs, "NO_PROXY=127.0.0.1,localhost",
		"ORBIT_RUNNER_SERVER_URL="+cp.URL, "ORBIT_RUNNER_NAME=wake-test", "ORBIT_RUNNER_MAX_CONCURRENT=2",
		"ORBIT_RUNNER_EXPECTED_ID="+containerTestRunnerID, "ORBIT_RUNNER_CREDENTIAL_FILE="+filepath.Join(issued, "token"),
		envManagedRunnerGeneration+"="+strconv.Itoa(generation), envManagedRunnerPodUID+"="+testManagedPodUID), env...)
	return spawnRunnerProcess(t, g, cp, env, v.home, "TestManagedContainerProcess")
}

// seedWokenVolume leaves v as a managed runner's last instance, generation 3, left it: its config with that instance's
// credential, its instance marker and its volume identity.
func seedWokenVolume(t *testing.T, v wakeVolume) {
	t.Helper()
	for name, value := range map[string]any{
		"config.json": map[string]any{
			"serverUrl": "http://127.0.0.1:1", "runnerId": containerTestRunnerID, "runnerToken": "generation-3-credential",
			"name": "wake-test", "labels": []any{}, "maxConcurrent": 2, "workDir": v.home, "autoInstallEngines": false,
		},
		"managed-instance.json": managedInstanceMarker{Generation: 3, PodUID: testManagedPodUID, RunnerID: containerTestRunnerID},
		"container-identity.json": containerIdentity{
			LayoutVersion: 1, RunnerID: containerTestRunnerID, ServerURL: "http://127.0.0.1:1", WorkDir: v.home,
		},
	} {
		data, err := json.Marshal(value)
		must(t, err)
		must(t, os.WriteFile(filepath.Join(v.orbitHome(), name), data, 0o600))
	}
}

// A woken managed runner whose start records its new credential and instance on the volume, and makes the drive link,
// slowly: both are held for seconds, as durable writes on a volume under heavy I/O hold them (2.4 s of a 3.1 s start
// with 200 ms writes). The runner links and sends its first heartbeat with the new credential while both are held, and
// nothing else uses the volume: the volume's config still holds the last instance's credential, its marker the last
// instance, there is no ~/Drive, and nothing is reclaimed or claimed. Released, the start records both, makes the link,
// and only then reclaims; its log times each step.
func TestManagedWakeBeatsWhileItsCredentialRecordAndDriveLinkAreSlow(t *testing.T) {
	if testing.Short() {
		t.Skip("starts a runner process")
	}
	v := newWakeVolume(t, t.TempDir())
	v.seedRepositories(t, 1, 2, 1)
	seedWokenVolume(t, v)
	drive := t.TempDir()
	must(t, os.MkdirAll(filepath.Join(drive, "run", "orbit-drive", "drive"), 0o755))
	hold := filepath.Join(t.TempDir(), "release")

	p := startManagedContainer(t, v, "", "ORBIT_TEST_HOLD_START_RECORD="+hold, "ORBIT_TEST_DRIVE_ROOT="+drive)
	p.waitFor(t, 30*time.Second, "the first heartbeat while the credential record and the drive link are held",
		func() bool { return !p.firstBeat().IsZero() })
	beat := p.firstBeat().Sub(p.started)
	conns, _, _ := p.g.snapshot()
	if len(conns) == 0 {
		t.Fatal("the runner beat without a link")
	}
	tokens := p.cp.requests("/api/runner/link-token")
	if len(tokens) == 0 || tokens[0].authorization != "Bearer generation-4-credential" {
		t.Fatalf("the runner linked without this instance's credential: %+v", tokens)
	}
	// Held several seconds more, the runner still uses nothing they protect.
	const held = 4 * time.Second
	time.Sleep(held)
	config := readVolumeJSON(t, filepath.Join(v.orbitHome(), "config.json"))
	marker := readVolumeJSON(t, filepath.Join(v.orbitHome(), "managed-instance.json"))
	if config["runnerToken"] != "generation-3-credential" || marker["generation"] != float64(3) {
		t.Fatalf("the credential or the instance was recorded while their record was held: config token %v, marker %v",
			config["runnerToken"], marker)
	}
	if _, err := os.Lstat(filepath.Join(v.home, "Drive")); !os.IsNotExist(err) {
		t.Fatalf("~/Drive was made while the drive link was held: %v", err)
	}
	if calls := p.sessionCalls(); len(calls) > 0 {
		t.Fatalf("the runner reclaimed or claimed before its credential was recorded on the volume: %v\n%s", calls, p.logText())
	}
	if !strings.Contains(p.logText(), "the startup reclaim waits for the start's reads of the volume") {
		t.Errorf("the log does not say the startup reclaim waits for the start's reads:\n%s", p.logText())
	}
	released := time.Now()
	must(t, os.WriteFile(hold, nil, 0o600))

	// The call reaches the gateway before the log line written ahead of it is read from the runner's pipe: wait for both.
	p.waitFor(t, 60*time.Second, "the startup reclaim", func() bool {
		return len(p.sessionCalls()) > 0 && strings.Contains(p.logText(), "the startup reclaim waited ")
	})
	config = readVolumeJSON(t, filepath.Join(v.orbitHome(), "config.json"))
	marker = readVolumeJSON(t, filepath.Join(v.orbitHome(), "managed-instance.json"))
	if config["runnerToken"] != "generation-4-credential" || marker["generation"] != float64(4) {
		t.Fatalf("the start did not record this instance: config token %v, marker %v", config["runnerToken"], marker)
	}
	if target, err := os.Readlink(filepath.Join(v.home, "Drive")); err != nil || target != filepath.Join(drive, "run", "orbit-drive", "drive") {
		t.Fatalf("~/Drive is not the drive once the start's reads ended: %q, %v", target, err)
	}
	logs := p.logText()
	var order []int
	for _, want := range []string{
		"startup: checking the volume's layout and locking it took ",
		"startup: checking the managed runner credential took ",
		"startup: checking the volume's runner identity took ",
		"startup: asking the login shell for PATH took ",
		"startup: securing and reading the runner's config took ",
		"startup: the container's checks, the environment and the runner's config, from the process's start, took ",
		"startup heartbeat: taken",
		"startup: recording the instance's credential on the volume took ",
		"startup: making the drive link took ",
		"the startup reclaim waited ",
	} {
		at := strings.Index(logs, want)
		if at < 0 {
			t.Fatalf("the log does not say %q:\n%s", want, logs)
		}
		order = append(order, at)
	}
	if !sort.IntsAreSorted(order[6:]) {
		t.Errorf("the first heartbeat, the record, the drive link and the reclaim are out of order:\n%s", logs)
	}
	t.Logf("first heartbeat %s after the start; the credential record and the drive link were held %s past it",
		beat.Round(time.Millisecond), released.Sub(p.firstBeat()).Round(time.Millisecond))
}

// readVolumeJSON is the JSON object at path.
func readVolumeJSON(t *testing.T, path string) map[string]any {
	t.Helper()
	var value map[string]any
	readJSONFile(t, path, &value)
	return value
}
