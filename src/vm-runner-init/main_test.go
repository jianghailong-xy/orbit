//go:build linux

package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func wantVerdict(t *testing.T, err error, code int, name string) {
	t.Helper()
	var v *verdict
	if !errors.As(err, &v) || v.code != code || v.name != name {
		t.Fatalf("got %v, want %s with code %d", err, name, code)
	}
}

func TestParseCmdline(t *testing.T) {
	got, err := parseCmdline("console=hvc0 virtio_blk.ignore_wce=1 orbit.cpus=2 orbit.memory_mib=4608 orbit.format=1 init=/x -- orbit.cpus=9\n")
	if want := (options{cpus: 2, memoryMiB: 4608, format: true, runner: true}); err != nil || got != want {
		t.Fatalf("got %+v, %v", got, err)
	}
	if got, err := parseCmdline("orbit.cpus=1 orbit.memory_mib=512 orbit.format=0 orbit.runner=0"); err != nil || got.format || got.runner {
		t.Fatalf("got %+v, %v", got, err)
	}
	for _, line := range []string{"", "orbit.cpus=2", "orbit.memory_mib=512", "orbit.cpus=0 orbit.memory_mib=512",
		"orbit.cpus=2 orbit.memory_mib=x", "orbit.cpus=2 orbit.memory_mib=512 orbit.format=yes",
		"orbit.cpus=2 orbit.memory_mib=512 orbit.fromat=1"} {
		_, err := parseCmdline(line)
		wantVerdict(t, err, exitInit, "bad-cmdline")
	}
}

func TestSystemRAM(t *testing.T) {
	// A 4608 MiB guest under Cloud Hypervisor v54.1.
	const iomem = `00000000-00000fff : Reserved
00001000-0009ffff : System RAM
000a0000-000fffff : PCI Bus 0000:00
00100000-bfffffff : System RAM
  01000000-01ffffff : Kernel code
100000000-15fffffff : System RAM
`
	if got, want := systemRAM(strings.NewReader(iomem)), int64(4608<<20-388<<10); got != want {
		t.Fatalf("got %d, want %d", got, want)
	}
}

func TestWaitForPress(t *testing.T) {
	event := func(kind, code uint16, value uint32) []byte {
		b := make([]byte, 24)
		binary.LittleEndian.PutUint16(b[16:], kind)
		binary.LittleEndian.PutUint16(b[18:], code)
		binary.LittleEndian.PutUint32(b[20:], value)
		return b
	}
	others := slices.Concat(event(0, 0, 0), event(1, 116, 0), event(1, 30, 1))
	if err := waitForPress(bytes.NewReader(others)); err == nil {
		t.Fatal("took another event for a press")
	}
	if err := waitForPress(bytes.NewReader(append(others, event(1, 116, 1)...))); err != nil {
		t.Fatal(err)
	}
}

func configDisk(change map[string]string) fstest.MapFS {
	disk := fstest.MapFS{}
	files := map[string]string{
		"bootstrap/token":      "runner-secret\n",
		"bootstrap/generation": "7\n",
		"drive/token":          "drive-secret",
		"instance/generation":  "7",
		"instance/pod-uid":     "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55",
		"env": "ORBIT_RUNNER_SERVER_URL=https://orbit.example/a?b=c\nORBIT_RUNNER_NAME=Ann's runner\n" +
			"ORBIT_RUNNER_MAX_CONCURRENT=4\nORBIT_RUNNER_EXPECTED_ID=3f8b2c7e-5b1e-4c1a-9d1e-000000000042\n",
	}
	for name, text := range change {
		files[name] = text
	}
	for name, text := range files {
		if text != "absent" {
			disk[name] = &fstest.MapFile{Data: []byte(text)}
		}
	}
	return disk
}

func TestParseConfig(t *testing.T) {
	cfg, err := parseConfig(configDisk(nil))
	if err != nil {
		t.Fatal(err)
	}
	env := cfg.runnerEnv("HOME=/home/orbit\nPATH=/usr/bin\n")
	for _, want := range []string{"HOME=/home/orbit", "PATH=/usr/bin", "ORBIT_RUNNER_NAME=Ann's runner",
		"ORBIT_RUNNER_SERVER_URL=https://orbit.example/a?b=c", "ORBIT_RUNNER_CREDENTIAL_FILE=/run/orbit-bootstrap/token",
		"ORBIT_MANAGED_RUNNER_GENERATION=7", "ORBIT_MANAGED_RUNNER_POD_UID=9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55"} {
		if !slices.Contains(env, want) {
			t.Errorf("the runner's environment has no %s: %q", want, env)
		}
	}
	if all := strings.Join(env, "\n"); strings.Contains(all, "secret") {
		t.Errorf("a credential is in the runner's environment: %s", all)
	}
	if cfg, err := parseConfig(configDisk(map[string]string{"drive/token": "absent"})); err != nil || cfg.driveToken != "" {
		t.Errorf("without a Drive credential: %+v, %v", cfg, err)
	}
	const aliases = "10.66.0.4\torbit.example\tlink.orbit.example\n10.66.0.5\tother.example"
	if cfg, err := parseConfig(configDisk(map[string]string{"hosts": aliases + "\n"})); err != nil || cfg.hosts != aliases {
		t.Errorf("with host aliases: %+v, %v", cfg, err)
	}

	env4 := string(configDisk(nil)["env"].Data)
	for name, change := range map[string]map[string]string{
		"no token":                {"bootstrap/token": "absent"},
		"empty token":             {"bootstrap/token": "\n"},
		"two-line token":          {"bootstrap/token": "runner-secret\nmore"},
		"empty drive token":       {"drive/token": ""},
		"empty hosts":             {"hosts": "\n"},
		"a hosts line with no ip": {"hosts": "10.66.0.4\torbit.example\norbit.example\tother.example\n"},
		"another generation":      {"bootstrap/generation": "6"},
		"malformed generation":    {"instance/generation": "07", "bootstrap/generation": "07"},
		"malformed pod uid":       {"instance/pod-uid": "nope"},
		"no env":                  {"env": "absent"},
		"a key missing":           {"env": strings.Replace(env4, "ORBIT_RUNNER_NAME=Ann's runner\n", "", 1)},
		"a key empty":             {"env": strings.Replace(env4, "Ann's runner", "", 1)},
		"a key twice":             {"env": env4 + "ORBIT_RUNNER_NAME=again\n"},
		"a key nobody asked for":  {"env": env4 + "LD_PRELOAD=/home/orbit/x.so\n"},
		"a line that is no pair ": {"env": env4 + "secret\n"},
	} {
		_, err := parseConfig(configDisk(change))
		if err == nil {
			t.Errorf("%s: accepted", name)
		} else if strings.Contains(err.Error(), "runner-secret") || strings.Contains(err.Error(), "drive-secret") {
			t.Errorf("%s: the error holds a credential: %v", name, err)
		}
	}
}

func TestInstallCredentials(t *testing.T) {
	run := t.TempDir()
	cfg, err := parseConfig(configDisk(nil))
	if err != nil {
		t.Fatal(err)
	}
	if err := cfg.install(run, os.Getuid()); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"orbit-bootstrap/token": "runner-secret\n", "orbit-bootstrap/generation": "7\n",
		"orbit-drive/token": "drive-secret\n"} {
		path := filepath.Join(run, name)
		data, _ := os.ReadFile(path)
		info, err := os.Stat(path)
		if err != nil || string(data) != want || info.Mode() != 0o400 {
			t.Errorf("%s: %q, %v, %v", name, data, info, err)
		}
	}
}

func volume(t *testing.T, writes map[int64]string) string {
	t.Helper()
	f, err := os.Create(filepath.Join(t.TempDir(), "volume"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if err := f.Truncate(64 << 20); err != nil {
		t.Fatal(err)
	}
	for at, text := range writes {
		if _, err := f.WriteAt([]byte(text), at); err != nil {
			t.Fatal(err)
		}
	}
	return f.Name()
}

// The two refusals never reach mkfs.xfs, whatever the flag; the KVM tests show what it does to an empty volume.
func TestFormatTable(t *testing.T) {
	xfs := volume(t, map[int64]string{0: "XFSB"})
	for _, mayFormat := range []bool{false, true} {
		if err := formatVolume(xfs, mayFormat); err != nil {
			t.Errorf("XFS, format=%v: %v", mayFormat, err)
		}
	}
	wantVerdict(t, formatVolume(volume(t, nil), false), exitVolume, "volume-empty")
	for name, writes := range map[string]map[int64]string{
		"ext4":             {1080: "\x53\xef"},
		"data at the head": {4<<20 - 1: "x"},
		"data at the tail": {64<<20 - 1: "x"},
	} {
		path := volume(t, writes)
		if state, err := probeVolume(path); err != nil || state != volumeForeign {
			t.Errorf("%s: %v, %v", name, state, err)
		}
		wantVerdict(t, formatVolume(path, true), exitVolume, "volume-foreign")
		if err := formatVolume(path, false); err != nil {
			t.Errorf("%s without the flag is the mount's to refuse: %v", name, err)
		}
	}
	wantVerdict(t, formatVolume(filepath.Join(t.TempDir(), "none"), true), exitInit, "volume-read")
}

func TestIdleGate(t *testing.T) {
	const quiet, busy = idleCPU / idleSamples / 2, idleSample
	var g idleGate
	var used time.Duration
	step := func(n int, cpu time.Duration) (reclaims int) {
		for range n {
			used += cpu
			if g.idle(used) {
				reclaims++
			}
		}
		return reclaims
	}
	if n := step(3*idleSamples, busy); n != 0 {
		t.Errorf("%d reclaims while busy", n)
	}
	if n := step(idleSamples-1, quiet); n != 0 {
		t.Errorf("%d reclaims before the window has passed", n)
	}
	if n := step(1, quiet); n != 1 {
		t.Errorf("%d reclaims at the end of the window", n)
	}
	if n := step(3*idleSamples, quiet); n != 3 {
		t.Errorf("%d reclaims in three more quiet windows", n)
	}
	step(1, busy)
	if n := step(idleSamples-1, quiet); n != 0 {
		t.Errorf("%d reclaims in a window with work in it", n)
	}
}

func TestFileCache(t *testing.T) {
	if got := fileCache("anon 5\nfile 100\nfile_mapped 7\nshmem 30\nslab_reclaimable 4\n"); got != 74 {
		t.Errorf("got %d", got)
	}
}

func TestSplitStep(t *testing.T) {
	for d, want := range map[time.Duration][2]int64{
		1500 * time.Millisecond: {1, 5e8}, -250 * time.Millisecond: {-1, 75e7}, -2 * time.Second: {-2, 0}, 0: {0, 0},
	} {
		if sec, nsec := splitStep(d); [2]int64{sec, nsec} != want {
			t.Errorf("%v: %d s %d ns", d, sec, nsec)
		}
	}
}

// A slew makes up what it was set for by the next reading: 100 µs in 10 s is 10 ppm.
func TestSlewRate(t *testing.T) {
	for behind, ppm := range map[time.Duration]int64{100 * time.Microsecond: 10, -100 * time.Microsecond: -10, clockStep: 5000, 0: 0} {
		if rate := slewRate(behind); rate != ppm<<16 {
			t.Errorf("%v: %d, not %d ppm", behind, rate, ppm)
		}
	}
}

// The Drive's parent is told the runner's server and instance, and never a credential: it reads its own from /run.
func TestDriveArgs(t *testing.T) {
	cfg, err := parseConfig(configDisk(nil))
	if err != nil {
		t.Fatal(err)
	}
	got := strings.Join(driveArgs(cfg), " ")
	if got != "guest --server=https://orbit.example/a?b=c --generation=7 --pod-uid=9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55" {
		t.Fatalf("got %s", got)
	}
	if strings.Contains(got, "secret") {
		t.Fatal("a credential in the arguments")
	}
}

// A later mount at the point hides the earlier one: a daemon's dead mount below a new one is not what counts.
func TestLastMountType(t *testing.T) {
	info := "30 25 0:27 / /run rw,nosuid,nodev - tmpfs tmpfs rw\n" +
		"41 30 0:40 / /run/orbit-drive/drive rw,nosuid,nodev,noexec - fuse.orbit-drive orbit-drive rw,user_id=0\n" +
		"42 41 0:41 / /run/orbit-drive/drive rw,nosuid,nodev,noexec - fuse.orbit-drive orbit-drive rw,user_id=0\n"
	if got := lastMountType(info, "/run/orbit-drive/drive"); got != "fuse.orbit-drive" {
		t.Fatalf("got %q", got)
	}
	if got := lastMountType(info, "/run/orbit-drive"); got != "" {
		t.Fatalf("the parent directory is no mount: %q", got)
	}
}
