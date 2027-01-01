//go:build linux

// orbit-vm-init is PID 1 of a VM runner's guest (docs/cloud-runner-microvm-contract.md §4, §5, §7): the trusted root
// code between Cloud Hypervisor and the runner. In order, it
//
//  1. mounts the system file systems and checks the CPUs and memory against what the launcher asked for;
//  2. listens for the ACPI power button, the only way in from outside: there is no agent and no vsock;
//  3. sets the clock from /dev/ptp0 and keeps it there;
//  4. reads the config disk into /run;
//  5. formats the volume if it is empty and the launcher says so, tunes, mounts and grows it;
//  6. formats the scratch disk and starts the Drive's parent as root, which mounts the Drive for the runner (§8);
//  7. runs `orbit container run` as uid 10001 with no capabilities, and gives the file cache back while it idles;
//  8. stops the runner, then the Drive, unmounts the volume, writes its verdict to the serial port and powers the VM off.
//
// It uses only Go's standard library, so the root image builds it with nothing to download.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"time"
	"unsafe"
)

const (
	exitClean  = 0
	exitCrash  = 1  // the runner failed, or the volume could not be unmounted
	exitInit   = 70 // trusted init failed before the runner started
	exitVolume = 71 // the format table refused the volume
)

// verdict is how the boot ended. The launcher exits with its code; name and detail are for a person, never a secret.
type verdict struct {
	code         int
	name, detail string
}

func (v *verdict) Error() string { return v.name + ": " + v.detail }

func failure(name, format string, args ...any) error {
	return &verdict{exitInit, name, fmt.Sprintf(format, args...)}
}

func logf(format string, args ...any) {
	var t syscall.Timespec
	syscall.Syscall(syscall.SYS_CLOCK_GETTIME, 1 /* CLOCK_MONOTONIC */, uintptr(unsafe.Pointer(&t)), 0)
	fmt.Printf("orbit-vm-init[%d.%02d]: %s\n", t.Sec, t.Nsec/1e7, fmt.Sprintf(format, args...))
}

func main() {
	if os.Getpid() != 1 {
		fmt.Fprintln(os.Stderr, "orbit-vm-init is PID 1 of a VM runner's guest and nothing else")
		os.Exit(2)
	}
	end := boot()
	if err := unmountVolume(); err != nil && end.code == exitClean {
		end = &verdict{exitCrash, "unmount-failed", err.Error()}
	}
	logf("%s (%s); exit %d, powering off", end.name, end.detail, end.code)
	report(end)
	syscall.Sync()
	err := syscall.Reboot(syscall.LINUX_REBOOT_CMD_POWER_OFF)
	logf("power off: %v", err)
	select {}
}

// boot runs the guest from the first mount to the runner's end. A panic is a verdict too: PID 1 must never exit,
// which would leave a panicked kernel and a VM that hangs.
func boot() (end *verdict) {
	defer func() {
		if r := recover(); r != nil {
			end = &verdict{exitCrash, "init-panic", fmt.Sprint(r)}
		}
	}()
	end, err := bootSteps()
	if v, ok := err.(*verdict); ok {
		return v
	} else if err != nil {
		return &verdict{exitInit, "init-failed", err.Error()}
	}
	return end
}

func bootSteps() (*verdict, error) {
	if err := mountSystem(); err != nil {
		return nil, err
	}
	line, err := os.ReadFile("/proc/cmdline")
	if err != nil {
		return nil, err
	}
	opts, err := parseCmdline(string(line))
	if err != nil {
		return nil, err
	}
	if err := checkMachine(opts); err != nil {
		return nil, err
	}
	stop, err := watchPowerButton()
	if err != nil {
		return nil, err
	}
	startClock()

	// The config disk first: a boot with the wrong credential must not touch the volume, let alone format it.
	var cfg *config
	if opts.runner {
		if cfg, err = readConfigDisk(); err != nil {
			return nil, err
		}
		if err := cfg.install("/run", runnerID); err != nil {
			return nil, failure("config-disk", "%v", err)
		}
		if err := cfg.addHosts(); err != nil {
			return nil, failure("config-disk", "/etc/hosts: %v", err)
		}
	}
	if err := openVolume(opts.format); err != nil {
		return nil, err
	}
	if !opts.runner {
		return &verdict{exitClean, "volume-ready", "no runner was asked for"}, nil
	}
	// The Drive before the runner, which looks for it when it starts, and after it, so that its last writes commit.
	drive, err := startDrive(cfg)
	if err != nil {
		return nil, err
	}
	defer drive.stop()
	select {
	case <-stop:
		return &verdict{exitClean, "stopped", "asked to stop before the runner started"}, nil
	default:
	}
	return runRunner(cfg, stop)
}

// mountSystem mounts what a container runtime gives a runner Pod.
func mountSystem() error {
	const safe = syscall.MS_NOSUID | syscall.MS_NODEV | syscall.MS_NOEXEC
	for _, m := range []struct {
		fstype, target string
		flags          uintptr
		data           string
	}{
		{"proc", "/proc", safe, ""},
		{"sysfs", "/sys", safe, ""},
		{"devtmpfs", "/dev", syscall.MS_NOSUID, "mode=0755"},
		{"devpts", "/dev/pts", syscall.MS_NOSUID | syscall.MS_NOEXEC, "gid=5,mode=0620,ptmxmode=0666"},
		{"tmpfs", "/dev/shm", safe, "mode=1777"},
		{"cgroup2", "/sys/fs/cgroup", safe, "nsdelegate"},
		{"tmpfs", "/run", syscall.MS_NOSUID | syscall.MS_NODEV, "mode=0755"},
	} {
		if strings.HasPrefix(m.target, "/dev/") {
			os.Mkdir(m.target, 0o755)
		}
		err := syscall.Mount(m.fstype, m.target, m.fstype, m.flags, m.data)
		if err != nil && !(m.target == "/dev" && err == syscall.EBUSY) { // CONFIG_DEVTMPFS_MOUNT may have mounted it
			return failure("system-mount", "%s: %v", m.target, err)
		}
	}
	for link, target := range map[string]string{"fd": "/proc/self/fd", "stdin": "/proc/self/fd/0",
		"stdout": "/proc/self/fd/1", "stderr": "/proc/self/fd/2"} {
		os.Symlink(target, "/dev/"+link)
	}
	syscall.Sethostname([]byte("orbit-vm"))
	if out, err := exec.Command("/usr/bin/ip", "link", "set", "lo", "up").CombinedOutput(); err != nil {
		return failure("system-mount", "loopback: %v: %s", err, out)
	}
	// passt forwards what is sent to 10.0.2.3 to the Pod's own resolver; /etc/resolv.conf links here.
	return os.WriteFile("/run/resolv.conf", []byte("nameserver 10.0.2.3\n"), 0o644)
}

// report writes the verdict to the first serial port, which only root can open, so the runner cannot forge it as it
// could a line on the console. The launcher exits with the code.
func report(v *verdict) {
	port, err := os.OpenFile("/dev/ttyS0", os.O_WRONLY|syscall.O_NOCTTY, 0)
	if err == nil {
		_, err = fmt.Fprintf(port, "orbit-exit %d %s %s\n", v.code, v.name, strings.ReplaceAll(v.detail, "\n", "; "))
		const tcsbrk = 0x5409
		syscall.Syscall(syscall.SYS_IOCTL, port.Fd(), tcsbrk, 1) // tcdrain: wait until it is all sent
	}
	if err != nil {
		logf("WARNING serial: the launcher does not get the verdict: %v", err)
	}
}

// waitFor waits for a device node the kernel may still be probing.
func waitFor(path string) error {
	for i := 0; ; i++ {
		_, err := os.Stat(path)
		if err == nil || i == 100 {
			return err
		}
		time.Sleep(100 * time.Millisecond)
	}
}
