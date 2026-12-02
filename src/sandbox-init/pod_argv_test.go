package main

import (
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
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

// The Pods the manager creates run exactly the commands the admission webhook pins, and those must be commands this
// binary takes. What keeps the two in step: managed-sandbox-admission.spec.ts admits the Pods of
// managed-sandbox-admission.fixture.json only while they are exactly what managed-sandbox-pods.ts builds, and this test
// runs the fixture's commands, with the Pod's own environment, against this package built as the Pods' binary. Run as
// nobody, where the Pod's paths do not exist, each command gets past its argv and stops at the first thing only a Pod
// has, so nothing on this host is written.
func TestThePodCommandsTheWebhookPinsRunOnThisBinary(t *testing.T) {
	if _, err := os.Stat(filepath.Join("..", "apiserver")); err != nil {
		t.Skip("not in the repository: the Pods' commands are read from the apiserver's admission fixture")
	}
	goTool, err := exec.LookPath("go")
	if err != nil {
		t.Skip("no Go toolchain to build the binary with")
	}
	for _, path := range []string{"/orbit-bin", "/target", "/.orbit"} {
		if _, err := os.Stat(path); err == nil {
			t.Skipf("%s exists on this host: the Pod's commands would find it", path)
		}
	}
	raw, err := os.ReadFile(filepath.Join("..", "apiserver", "src", "managed-runners", "managed-sandbox-admission.fixture.json"))
	if err != nil {
		t.Fatal(err)
	}
	type container struct {
		Command []string                       `json:"command"`
		Env     []struct{ Name, Value string } `json:"env"`
	}
	var fixture struct {
		Reviews map[string]struct {
			Request struct {
				Object struct {
					Spec struct{ InitContainers, Containers []container } `json:"spec"`
				} `json:"object"`
			} `json:"request"`
		} `json:"reviews"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	unpackPod := fixture.Reviews["unpack"].Request.Object.Spec
	runPod := fixture.Reviews["run"].Request.Object.Spec
	canaryPod := fixture.Reviews["canary"].Request.Object.Spec
	if len(unpackPod.InitContainers) != 1 || len(unpackPod.Containers) != 1 || len(runPod.Containers) != 1 || len(canaryPod.Containers) != 1 {
		t.Fatalf("the fixture's unpack, run and canary Pods are not the shapes this test reads: %+v %+v %+v", unpackPod, runPod, canaryPod)
	}
	install, unpack, serve, canary := unpackPod.InitContainers[0], unpackPod.Containers[0], runPod.Containers[0], canaryPod.Containers[0]

	// Where the commands find the binary: orbit-sandbox-base has it at /.orbit/init (deploy/managed-runner/sandbox-base),
	// and the unpack container runs the copy its init container installed.
	if install.Command[0] != "/.orbit/init" || serve.Command[0] != "/.orbit/init" {
		t.Errorf("the install and serve commands run %q and %q, not the base image's /.orbit/init", install.Command[0], serve.Command[0])
	}
	if len(install.Command) < 3 || unpack.Command[0] != install.Command[len(install.Command)-1] {
		t.Errorf("the unpack container runs %q, not what the init container installs (%q)", unpack.Command[0], install.Command)
	}

	dir, err := os.MkdirTemp("", "orbit-init-argv-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	if err := os.Chmod(dir, 0o755); err != nil { // nobody runs it
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "init")
	build := exec.Command(goTool, "build", "-buildvcs=false", "-o", bin, ".") // as deploy/managed-runner/sandbox-base builds it
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("go build: %v\n%s", err, out)
	}

	// run starts the binary with the Pod's argv (its first word is the binary itself) and exactly the given environment.
	run := func(argv []string, env []string) (int, string) {
		t.Helper()
		cmd := exec.Command(bin, argv[1:]...)
		cmd.Env = env
		cmd.Dir = "/"
		if os.Geteuid() == 0 {
			cmd.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: 65534, Gid: 65534}}
		}
		out, err := cmd.CombinedOutput()
		var exit *exec.ExitError
		if err != nil && !errors.As(err, &exit) {
			t.Fatalf("%q did not run: %v", argv, err)
		}
		return cmd.ProcessState.ExitCode(), string(out)
	}
	podEnv := func(c container) []string {
		var env []string
		for _, e := range c.Env {
			env = append(env, e.Name+"="+e.Value)
		}
		return env
	}
	expect := func(what string, argv []string, env []string, code int, says string) {
		t.Helper()
		got, out := run(argv, env)
		if got != code || !strings.Contains(out, says) {
			t.Errorf("%s: %q exited %d saying %q; want %d and %q (2 would be a refused argv)", what, argv, got, out, code, says)
		}
	}
	// The init container's install: argv taken, the copy stops at the Pod's emptyDir, which is not here.
	expect("install", install.Command, podEnv(install), 1, "COPY_FAILED")
	// The unpack: argv taken, the copy stops at the Pod's volume, which is not here, before it reads anything.
	expect("unpack", unpack.Command, podEnv(unpack), 1, "UNPACK_FAILED")
	// PID 1 of the run Pod: its probe targets come from its environment, and it stops at the volume it has to mount.
	if !strings.Contains(strings.Join(podEnv(serve), "\n"), probeTargetsEnv+"=") {
		t.Errorf("the run Pod gives no %s: %q", probeTargetsEnv, serve.Env)
	}
	expect("serve", serve.Command, podEnv(serve), 4, "ROOTFS_MISSING")
	// Without that environment the same command is refused at its configuration: the variable is what carried them.
	expect("serve without its environment", serve.Command, nil, 2, "no probe targets")
	// The canary: its argv taken, its targets and resolvers in its environment, every one of them parsed. It is not run
	// with that environment here, since it would probe the fixture's addresses from this host.
	if canary.Command[0] != "/.orbit/init" || len(canary.Command) != 2 || canary.Command[1] != "canary" {
		t.Errorf("the canary runs %q, not the base image's /.orbit/init canary", canary.Command)
	}
	env := podEnv(canary)
	var targets []string
	for _, e := range env {
		if name, value, _ := strings.Cut(e, "="); name == probeTargetsEnv {
			targets = strings.Split(value, ",")
		}
	}
	if err := parseProbeTargets(targets); err != nil {
		t.Errorf("the canary's targets are refused: %v", err)
	}
	if !strings.Contains(strings.Join(env, "\n"), resolversEnv+"=") {
		t.Errorf("the canary Pod gives no %s: %q", resolversEnv, canary.Env)
	}
	expect("canary without its environment", canary.Command, []string{}, 2, "no probe targets")
	expect("canary with its targets and no resolvers", canary.Command, []string{probeTargetsEnv + "=10.0.0.1:6443"}, 2, "no resolvers")
}
