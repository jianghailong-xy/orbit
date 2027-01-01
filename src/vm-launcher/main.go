//go:build linux

// orbit-vm-launcher is PID 1 of a VM runner Pod's vmm container (docs/cloud-runner-microvm-contract.md §1, §4, §5):
// uid 10001, no capabilities, RuntimeDefault seccomp. It
//
//  1. reads what the manager asked for from its environment;
//  2. waits for the volume's and passt's sockets;
//  3. builds the read-only config disk on tmpfs from the Pod's Secret, and the empty scratch disk;
//  4. starts one Cloud Hypervisor VM and lives exactly as long as it does (vmm.go);
//  5. exits with the contract's code, and leaves the reason in the container's termination message.
//
// It uses only Go's standard library, so the image builds it with nothing to download.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
)

const (
	exitClean   = 0
	exitCrash   = 1  // the guest or the VMM died, or the runner failed
	exitSpec    = 64 // the Pod was built wrong; the same Pod would fail again
	exitBoot    = 70 // a backend never came, or the guest could not get as far as the runner
	exitVolume  = 71 // the guest refused the volume's signature
	exitBackend = 75 // the storage daemon went away

	backendWait = 60 * time.Second
	scratchSize = 8 << 30
)

// outcome is how the Pod ended. name and detail are for a person and the manager's lastError, never a secret.
type outcome struct {
	code         int
	name, detail string
}

func (o *outcome) Error() string { return o.name + ": " + o.detail }

func ended(code int, name, format string, args ...any) *outcome {
	return &outcome{code, name, fmt.Sprintf(format, args...)}
}

func logf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "orbit-vm-launcher[%s]: %s\n", time.Now().UTC().Format("15:04:05.000"), fmt.Sprintf(format, args...))
}

// spec is what the manager asks for (buildManagedVmPod in managed-runner-resources.ts).
type spec struct {
	cpus      int
	memoryMiB int
	format    bool // the volume may be formatted if it is empty
	runner    bool // false for a pool fill: no config disk, no scratch disk and no network
}

func readSpec(getenv func(string) string) (*spec, error) {
	s := &spec{}
	var err error
	if s.cpus, err = strconv.Atoi(getenv("VCPUS")); err != nil || s.cpus < 1 {
		return nil, ended(exitSpec, "pod-spec", "VCPUS is not a number of CPUs")
	}
	bytes, err := strconv.ParseInt(getenv("MEM"), 10, 64)
	if err != nil || bytes <= 0 || bytes%(1<<20) != 0 {
		return nil, ended(exitSpec, "pod-spec", "MEM is not a whole number of MiB, in bytes")
	}
	s.memoryMiB = int(bytes >> 20)
	for key, flag := range map[string]*bool{"ORBIT_FORMAT": &s.format, "ORBIT_RUNNER": &s.runner} {
		switch getenv(key) {
		case "0":
		case "1":
			*flag = true
		default:
			return nil, ended(exitSpec, "pod-spec", "%s is neither 0 nor 1", key)
		}
	}
	return s, nil
}

// launcher holds the paths of the contract's §1, which only the tests change.
type launcher struct {
	run, image, bootstrap, scratch string // directories
	hosts                          string // the Pod's /etc/hosts
	volumeSocket                   string
	press                          time.Duration // between two presses of the power button
	stopBudget                     time.Duration
}

func production() *launcher {
	return &launcher{
		run: "/run/vm", image: "/opt/vm", bootstrap: "/run/orbit-bootstrap", scratch: "/scratch",
		hosts:        "/etc/hosts",
		volumeSocket: "/run/orbit-blk/blk.sock",
		press:        5 * time.Second,
		// Guest init gives the runner 180 s and the Pod's grace is 240.
		stopBudget: 210 * time.Second,
	}
}

func main() {
	syscall.Umask(0o077)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	end := production().launch(os.Getenv, stop)
	logf("%s (%s); exit %d", end.name, end.detail, end.code)
	// The kubelet puts this file in the container's state.terminated.message. It exists only where a kubelet made it.
	if f, err := os.OpenFile("/dev/termination-log", os.O_WRONLY|os.O_TRUNC, 0); err == nil {
		f.WriteString(message(end))
		f.Close()
	}
	os.Exit(end.code)
}

// message is one printable line, short enough for lastError.
func message(end *outcome) string {
	line := strings.Map(func(r rune) rune {
		if !unicode.IsPrint(r) {
			return ' '
		}
		return r
	}, end.Error())
	if runes := []rune(line); len(runes) > 500 {
		line = string(runes[:500])
	}
	return line
}

func (l *launcher) launch(getenv func(string) string, stop <-chan os.Signal) *outcome {
	s, err := l.prepare(getenv, stop)
	if err == nil {
		return l.supervise(s, stop)
	}
	var end *outcome
	if !errors.As(err, &end) {
		end = ended(exitBoot, "launcher", "%v", err)
	}
	return end
}

// prepare does everything that comes before the VMM.
func (l *launcher) prepare(getenv func(string) string, stop <-chan os.Signal) (*spec, error) {
	s, err := readSpec(getenv)
	if err != nil {
		return nil, err
	}
	for _, name := range []string{"cloud-hypervisor", "vmlinux", "rootfs.erofs"} {
		if _, err := os.Stat(filepath.Join(l.image, name)); err != nil {
			return nil, ended(exitSpec, "image-file", "%v", err)
		}
	}
	var files []configFile
	if s.runner {
		if files, err = l.configFiles(getenv); err != nil {
			return nil, err
		}
	}
	logf("%d CPUs, %d MiB, format %t, runner %t", s.cpus, s.memoryMiB, s.format, s.runner)

	if err := waitFor(stop, "volume-backend", l.volumeSocket, func() bool { return !refused(l.volumeSocket) }); err != nil {
		return nil, err
	}
	if !s.runner {
		return s, nil
	}
	// passt serves one connection and then exits (--one-off), so its socket cannot be tried, only seen.
	if err := waitFor(stop, "network-backend", l.netSocket(), func() bool { _, err := os.Stat(l.netSocket()); return err == nil }); err != nil {
		return nil, err
	}
	if err := buildConfigDisk(l.configImage(), files); err != nil {
		return nil, ended(exitBoot, "config-disk", "%v", err)
	}
	// A sparse file; the guest formats it at every boot (§8).
	f, err := os.Create(l.scratchImage())
	if err == nil {
		defer f.Close()
		err = f.Truncate(scratchSize)
	}
	if err != nil {
		return nil, ended(exitBoot, "scratch-disk", "%v", err)
	}
	return s, nil
}

func (l *launcher) netSocket() string    { return filepath.Join(l.run, "passt.sock") }
func (l *launcher) apiSocket() string    { return filepath.Join(l.run, "api.sock") }
func (l *launcher) verdictFile() string  { return filepath.Join(l.run, "exit") }
func (l *launcher) configImage() string  { return filepath.Join(l.run, "config.img") }
func (l *launcher) scratchImage() string { return filepath.Join(l.scratch, "drive.raw") }

// waitFor waits for a backend's socket.
func waitFor(stop <-chan os.Signal, name, path string, ready func() bool) error {
	for deadline := time.Now().Add(backendWait); !ready(); {
		if time.Now().After(deadline) {
			return ended(exitBoot, name, "nothing served %s within %v", path, backendWait)
		}
		select {
		case <-stop:
			return ended(exitClean, "stopped", "asked to stop before the VM started")
		case <-time.After(100 * time.Millisecond):
		}
	}
	return nil
}
