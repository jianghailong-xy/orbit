//go:build linux

package main

import (
	"bufio"
	"encoding/binary"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// options is what the launcher asks for on the kernel command line, which every process in the guest can read: flags
// and numbers, never a secret.
type options struct {
	cpus      int  // orbit.cpus=N, required
	memoryMiB int  // orbit.memory_mib=N, required
	format    bool // orbit.format=1
	runner    bool // false with orbit.runner=0: a pool fill
}

func parseCmdline(line string) (options, error) {
	opts := options{runner: true}
	line, _, _ = strings.Cut(line, " -- ")
	for _, arg := range strings.Fields(line) {
		key, value, _ := strings.Cut(arg, "=")
		if !strings.HasPrefix(key, "orbit.") {
			continue
		}
		n, err := strconv.Atoi(value)
		ok := err == nil
		switch key {
		case "orbit.cpus":
			opts.cpus = n
			ok = ok && n > 0
		case "orbit.memory_mib":
			opts.memoryMiB = n
			ok = ok && n > 0
		case "orbit.format":
			opts.format = n == 1
			ok = ok && (n == 0 || n == 1)
		case "orbit.runner":
			opts.runner = n == 1
			ok = ok && (n == 0 || n == 1)
		default:
			ok = false
		}
		if !ok {
			return opts, failure("bad-cmdline", "cannot use %q", arg)
		}
	}
	if opts.cpus == 0 || opts.memoryMiB == 0 {
		return opts, failure("bad-cmdline", "orbit.cpus and orbit.memory_mib are required")
	}
	return opts, nil
}

// checkMachine compares what the kernel has with what was asked for. A kernel without x2APIC support boots with one
// CPU and says nothing (finding 15 of docs/cloud-runner-microvm-spike.md).
func checkMachine(opts options) error {
	if n := runtime.NumCPU(); n != opts.cpus {
		return failure("cpu-mismatch", "asked for %d CPUs, the kernel has %d", opts.cpus, n)
	}
	iomem, err := os.Open("/proc/iomem")
	if err != nil {
		return failure("memory-mismatch", "%v", err)
	}
	defer iomem.Close()
	// The firmware's map keeps back 388 KiB below 1 MiB. MemTotal would not do: it is short by a few per cent,
	// which vary with the kernel.
	const slack = 2 << 20
	ram, asked := systemRAM(iomem), int64(opts.memoryMiB)<<20
	if ram > asked || ram < asked-slack {
		return failure("memory-mismatch", "asked for %d MiB, the kernel has %d MiB", opts.memoryMiB, ram>>20)
	}
	logf("%d CPUs and %d MiB, as asked", opts.cpus, opts.memoryMiB)
	return nil
}

// systemRAM adds up the "START-END : System RAM" lines of /proc/iomem, in bytes.
func systemRAM(iomem io.Reader) (total int64) {
	for lines := bufio.NewScanner(iomem); lines.Scan(); {
		span, name, _ := strings.Cut(lines.Text(), " : ")
		first, last, _ := strings.Cut(span, "-")
		start, err1 := strconv.ParseInt(first, 16, 64)
		end, err2 := strconv.ParseInt(last, 16, 64)
		if name == "System RAM" && err1 == nil && err2 == nil {
			total += end - start + 1
		}
	}
	return total
}

// watchPowerButton returns a channel that is closed when the launcher presses the VM's ACPI power button (Cloud
// Hypervisor's power-button call). It can ask for nothing but a stop, and nothing in the guest listens on a socket.
func watchPowerButton() (<-chan struct{}, error) {
	names, _ := filepath.Glob("/sys/class/input/event*/device/name")
	for _, name := range names {
		if text, _ := os.ReadFile(name); strings.TrimSpace(string(text)) != "Power Button" {
			continue
		}
		event := filepath.Base(filepath.Dir(filepath.Dir(name)))
		device, err := os.Open("/dev/input/" + event)
		if err != nil {
			return nil, failure("no-power-button", "%v", err)
		}
		pressed := make(chan struct{})
		go func() {
			if err := waitForPress(device); err != nil {
				logf("WARNING power button: %v; the launcher can no longer ask for a clean stop", err)
				return
			}
			logf("power button: asked to stop")
			close(pressed)
		}()
		return pressed, nil
	}
	return nil, failure("no-power-button", "the kernel shows none, so nothing could stop this VM cleanly")
}

// waitForPress reads struct input_event until KEY_POWER goes down.
func waitForPress(events io.Reader) error {
	const evKey, keyPower = 1, 116
	for buf := make([]byte, 24); ; {
		if _, err := io.ReadFull(events, buf); err != nil {
			return err
		}
		if binary.LittleEndian.Uint16(buf[16:]) == evKey && binary.LittleEndian.Uint16(buf[18:]) == keyPower &&
			binary.LittleEndian.Uint32(buf[20:]) == 1 {
			return nil
		}
	}
}
