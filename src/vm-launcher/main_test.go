//go:build linux

package main

import (
	"bytes"
	"errors"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
	"time"
)

const (
	token      = "runner-credential-of-the-test"
	driveToken = "drive-credential-of-the-test"
)

func podEnv(change map[string]string) func(string) string {
	env := map[string]string{
		"VCPUS": "4", "MEM": "5368709120", "ORBIT_FORMAT": "1", "ORBIT_RUNNER": "1",
		"ORBIT_RUNNER_SERVER_URL": "https://orbit.invalid", "ORBIT_RUNNER_NAME": "orbit managed",
		"ORBIT_RUNNER_MAX_CONCURRENT": "3", "ORBIT_RUNNER_EXPECTED_ID": "3f8b2c7e-5b1e-4c1a-9d1e-000000000042",
		"ORBIT_MANAGED_RUNNER_GENERATION": "7", "ORBIT_MANAGED_RUNNER_POD_UID": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55",
	}
	for k, v := range change {
		env[k] = v
	}
	return func(key string) string { return env[key] }
}

func wantOutcome(t *testing.T, err error, code int, name string) {
	t.Helper()
	var o *outcome
	if !errors.As(err, &o) || o.code != code || o.name != name {
		t.Fatalf("got %v, want %s with code %d", err, name, code)
	}
}

func TestReadSpec(t *testing.T) {
	s, err := readSpec(podEnv(nil))
	if err != nil || *s != (spec{cpus: 4, memoryMiB: 5120, format: true, runner: true}) {
		t.Fatalf("got %+v, %v", s, err)
	}
	for _, bad := range []map[string]string{{"VCPUS": ""}, {"VCPUS": "0"}, {"MEM": "5G"}, {"MEM": "5368709121"},
		{"ORBIT_FORMAT": ""}, {"ORBIT_FORMAT": "yes"}, {"ORBIT_RUNNER": ""}} {
		_, err := readSpec(podEnv(bad))
		wantOutcome(t, err, exitSpec, "pod-spec")
	}
}

func testLauncher(t *testing.T) *launcher {
	dir := t.TempDir()
	l := &launcher{run: dir + "/run", image: dir + "/image", bootstrap: dir + "/bootstrap", scratch: dir + "/scratch",
		hosts: dir + "/hosts", volumeSocket: dir + "/blk.sock", press: 50 * time.Millisecond, stopBudget: 10 * time.Second}
	for _, d := range []string{l.run, l.image, l.bootstrap, l.scratch} {
		if err := os.Mkdir(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for name, data := range map[string]string{"token": token, "generation": "7", "drive-token": driveToken} {
		if err := os.WriteFile(filepath.Join(l.bootstrap, name), []byte(data), 0o444); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(l.hosts, []byte(podHosts), 0o644); err != nil {
		t.Fatal(err)
	}
	return l
}

// As the kubelet writes it for a Pod with no hostAliases.
const podHosts = "# Kubernetes-managed hosts file.\n127.0.0.1\tlocalhost\n10.42.0.9\tmr-3f8b2c7e\n"

func TestConfigFiles(t *testing.T) {
	l := testLauncher(t)
	files, err := l.configFiles(podEnv(nil))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, f := range files {
		got[f.path] = string(f.data)
	}
	for path, want := range map[string]string{
		"bootstrap/token": token, "bootstrap/generation": "7", "drive/token": driveToken,
		"instance/generation": "7", "instance/pod-uid": "9c31f2d4-0a4b-4c63-8a25-7d2f0b1a3c55",
		"env": "ORBIT_RUNNER_SERVER_URL=https://orbit.invalid\nORBIT_RUNNER_NAME=orbit managed\n" +
			"ORBIT_RUNNER_MAX_CONCURRENT=3\nORBIT_RUNNER_EXPECTED_ID=3f8b2c7e-5b1e-4c1a-9d1e-000000000042\n",
	} {
		if got[path] != want {
			t.Errorf("/%s is %q, want %q", path, got[path], want)
		}
	}
	if len(got) != 6 {
		t.Errorf("%d files", len(got))
	}
	const aliases = "10.66.0.4\torbit.invalid\tlink.orbit.invalid\n"
	if err := os.WriteFile(l.hosts, []byte(podHosts+"\n# Entries added by HostAliases.\n"+aliases), 0o644); err != nil {
		t.Fatal(err)
	}
	files, err = l.configFiles(podEnv(nil))
	if last := files[len(files)-1]; err != nil || len(files) != 7 || last.path != "hosts" || string(last.data) != aliases {
		t.Errorf("with host aliases: %q, %v", last, err)
	}

	for _, bad := range []map[string]string{{"ORBIT_RUNNER_NAME": ""}, {"ORBIT_RUNNER_NAME": "a\nORBIT_X=1"}, {"ORBIT_MANAGED_RUNNER_POD_UID": ""}} {
		_, err := l.configFiles(podEnv(bad))
		wantOutcome(t, err, exitSpec, "pod-spec")
	}
	os.Remove(l.bootstrap + "/drive-token")
	if files, err = l.configFiles(podEnv(nil)); err != nil || slices.ContainsFunc(files, func(f configFile) bool { return f.path == "drive/token" }) {
		t.Fatalf("without a Drive: %v", err)
	}
	os.Remove(l.bootstrap + "/token")
	_, err = l.configFiles(podEnv(nil))
	wantOutcome(t, err, exitSpec, "pod-spec")
}

func TestArguments(t *testing.T) {
	l := production()
	args := l.arguments(&spec{cpus: 4, memoryMiB: 5120, format: true, runner: true})
	line := strings.Fields(args[slices.Index(args, "--cmdline")+1])
	for _, want := range []string{"init_on_alloc=1", "virtio_blk.ignore_wce=1", "orbit.cpus=4", "orbit.memory_mib=5120", "orbit.format=1"} {
		if !slices.Contains(line, want) {
			t.Errorf("no %s on the kernel command line", want)
		}
	}
	disks := args[slices.Index(args, "--disk")+1:][:3]
	if !strings.Contains(disks[0], "blk.sock,num_queues=2,") || !strings.HasPrefix(disks[1], "path=/run/vm/config.img,readonly=on") ||
		!strings.HasPrefix(disks[2], "path=/scratch/") {
		t.Errorf("disks %q", disks)
	}
	if slices.Contains(args, "--vsock") {
		t.Error("the production VM has no vsock device")
	}

	fill := strings.Join(l.arguments(&spec{cpus: 1, memoryMiB: 1024, format: false}), " ")
	for _, no := range []string{"config.img", "/scratch", "--net", "ip=", "orbit.format=1"} {
		if strings.Contains(fill, no) {
			t.Errorf("a pool fill without the flag has %s", no)
		}
	}
	if !strings.Contains(fill, "virtio_blk.ignore_wce=1") || !strings.Contains(fill, "init_on_alloc=1") || !strings.Contains(fill, "orbit.runner=0") {
		t.Error(fill)
	}
}

func TestConclude(t *testing.T) {
	lost, network := ended(exitBackend, "volume-lost", ""), ended(exitCrash, "network-lost", "")
	stopped, refusedVolume := ended(exitClean, "stopped", ""), ended(exitVolume, "volume-empty", "")
	for _, c := range []struct {
		verdict, why *outcome
		panic        string
		code         int
		text         string
	}{
		{nil, nil, "", exitCrash, "guest-died"},
		{stopped, nil, "", exitClean, "stopped"},
		{refusedVolume, nil, "", exitVolume, "volume-empty"},
		{nil, lost, "", exitBackend, "volume-lost"},
		{stopped, lost, "", exitClean, "stopped"}, // the volume was already unmounted
		{stopped, network, "", exitCrash, "network-lost"},
		{refusedVolume, network, "", exitVolume, "volume-empty"},
		{nil, ended(exitCrash, "guest-panic", "x"), "VFS: no root", exitCrash, "guest-panic: VFS: no root"},
		{nil, nil, "said by the runner", exitCrash, "guest-died"},
	} {
		if got := conclude(c.verdict, c.why, "exit status 0", c.panic); got.code != c.code || !strings.HasPrefix(got.Error(), c.text) {
			t.Errorf("verdict %v, why %v: got %d %v", c.verdict, c.why, got.code, got)
		}
	}
}

func TestVerdict(t *testing.T) {
	l := testLauncher(t)
	for text, want := range map[string]string{
		"": "", "orbit-exit 0 stop": "", "orbit-exit 75 forged x\n": "",
		"orbit-exit 70 cpu-mismatch asked for 4 CPUs, the kernel has 2\r\n": "cpu-mismatch: asked for 4 CPUs, the kernel has 2",
	} {
		os.WriteFile(l.verdictFile(), []byte(text), 0o600)
		got := ""
		if v := l.verdict(); v != nil {
			got = v.Error()
		}
		if got != want {
			t.Errorf("%q: got %q, want %q", text, got, want)
		}
	}
}

func TestMessage(t *testing.T) {
	got := message(ended(1, "guest-panic", "a\x1b[31m\nb %s", strings.Repeat("é", 600)))
	if strings.ContainsAny(got, "\x1b\n") || len([]rune(got)) != 500 {
		t.Fatalf("got %q", got)
	}
}

func TestLines(t *testing.T) {
	var out bytes.Buffer
	var seen []string
	w := &lines{out: &out, see: func(s string) { seen = append(seen, s) }}
	for _, p := range []string{"one\ntw", "o\n", strings.Repeat("x", 70<<10), "\nthree\n"} {
		w.Write([]byte(p))
	}
	if !slices.Equal(seen, []string{"one", "two", "", "three"}) || out.Len() != 8+70<<10+7 {
		t.Fatalf("saw %d lines, passed on %d bytes", len(seen), out.Len())
	}
}

// fakeVMM stands in for Cloud Hypervisor: a shell script with the launcher's file descriptors and arguments.
func fakeVMM(t *testing.T, l *launcher, script string) {
	t.Helper()
	script = "#!/bin/sh\nVERDICT=" + l.verdictFile() + "\nBLK=" + l.volumeSocket + "\nNET=" + l.netSocket() + "\n" + script
	if err := os.WriteFile(l.image+"/cloud-hypervisor", []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

func listen(t *testing.T, path string) net.Listener {
	t.Helper()
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	return ln
}

func TestSupervise(t *testing.T) {
	const disconnected = `echo "INFO -- vhost-user backend for socket %s disconnected, attempting reconnection" >&2; `
	onVolume, onNet := strings.Replace(disconnected, "%s", "$BLK", 1), strings.Replace(disconnected, "%s", "$NET", 1)
	for name, c := range map[string]struct {
		script string
		stop   bool
		code   int
		text   string
	}{
		"a verdict":                   {`echo "orbit-exit 71 volume-empty no file system" > $VERDICT`, false, 71, "volume-empty: no file system"},
		"no verdict":                  {`exit 0`, false, 1, "guest-died"},
		"the volume disconnects":      {onVolume + `exec sleep 60`, false, 75, "volume-lost"},
		"a panic":                     {`echo "[1.0] Kernel panic - not syncing: no init"; echo '{"source":"vm","event":"rebooting","properties":null}' >&3; exec sleep 60`, false, 1, "guest-panic: no init"},
		"a panic only on the console": {`echo "Kernel panic - not syncing: a runner's log"; echo "orbit-exit 0 runner-ended ok" > $VERDICT`, false, 0, "runner-ended"},
		"a stop":                      {`until [ -e $VERDICT.pressed ]; do sleep 0.05; done; echo "orbit-exit 0 stopped asked to stop" > $VERDICT`, true, 0, "stopped"},
		"the network disconnects":     {onNet + `until [ -e $VERDICT.pressed ]; do sleep 0.05; done; echo "orbit-exit 0 stopped asked to stop" > $VERDICT`, false, 1, "network-lost"},
		"the network, in a stop":      {`until [ -e $VERDICT.pressed ]; do sleep 0.05; done; ` + onNet + `sleep 0.2; echo "orbit-exit 0 stopped asked to stop" > $VERDICT`, true, 0, "stopped"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			l := testLauncher(t)
			listen(t, l.volumeSocket)
			fakeVMM(t, l, c.script)
			stop := make(chan os.Signal, 1)
			go serveButton(l)
			if c.stop {
				stop <- syscall.SIGTERM
			}
			start := time.Now()
			end := l.supervise(&spec{cpus: 1, memoryMiB: 512, runner: true}, stop)
			if end.code != c.code || !strings.HasPrefix(end.Error(), c.text) {
				t.Errorf("got %d %v, want %d %s", end.code, end, c.code, c.text)
			}
			if took := time.Since(start); took > 9*time.Second {
				t.Errorf("took %v", took)
			}
		})
	}
}

// serveButton answers the API once the launcher has started its VMM, and loses the first press, as a booting guest does.
func serveButton(l *launcher) {
	time.Sleep(100 * time.Millisecond)
	ln, err := net.Listen("unix", l.apiSocket())
	if err != nil {
		return
	}
	presses := 0
	http.Serve(ln, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && r.URL.Path == "/api/v1/vm.power-button" {
			if presses++; presses == 2 {
				os.WriteFile(l.verdictFile()+".pressed", nil, 0o600)
			}
		}
		w.WriteHeader(http.StatusNoContent)
	}))
}

func TestStopBudget(t *testing.T) {
	l := testLauncher(t)
	l.stopBudget = 300 * time.Millisecond
	listen(t, l.volumeSocket)
	fakeVMM(t, l, "exec sleep 60")
	stop := make(chan os.Signal, 1)
	stop <- syscall.SIGTERM
	wantOutcome(t, l.supervise(&spec{cpus: 1, memoryMiB: 512, runner: true}, stop), exitCrash, "stop-timeout")
}

// A daemon that dies before the VMM is connected says nothing in the VMM's log.
func TestDeadDaemon(t *testing.T) {
	l := testLauncher(t)
	ln := listen(t, l.volumeSocket)
	fakeVMM(t, l, "exec sleep 60")
	time.AfterFunc(200*time.Millisecond, func() { ln.Close() })
	start := time.Now()
	wantOutcome(t, l.supervise(&spec{cpus: 1, memoryMiB: 512, runner: true}, nil), exitBackend, "volume-lost")
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("took %v", took)
	}
}

func TestPrepare(t *testing.T) {
	l := testLauncher(t)
	_, err := l.prepare(podEnv(nil), nil)
	wantOutcome(t, err, exitSpec, "image-file")
	for _, name := range []string{"cloud-hypervisor", "vmlinux", "rootfs.erofs"} {
		os.WriteFile(filepath.Join(l.image, name), nil, 0o644)
	}
	stop := make(chan os.Signal, 1)
	stop <- syscall.SIGTERM
	_, err = l.prepare(podEnv(nil), stop)
	wantOutcome(t, err, exitClean, "stopped")

	// A pool fill needs the volume and nothing else.
	listen(t, l.volumeSocket)
	if _, err = l.prepare(podEnv(map[string]string{"ORBIT_RUNNER": "0"}), nil); err != nil {
		t.Fatal(err)
	}
	if left, _ := filepath.Glob(l.run + "/*"); len(left) != 0 {
		t.Fatalf("a pool fill made %v", left)
	}
}
