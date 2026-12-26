//go:build linux

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// volumeQueues is how many queues the storage plugin's daemon serves (src/blk-csi/linux.go). Cloud Hypervisor refuses
// to start when it asks for more, so this does not follow the number of CPUs.
const volumeQueues = 2

// arguments is Cloud Hypervisor's command line, which any process of this uid can read: paths and numbers only.
func (l *launcher) arguments(s *spec) []string {
	line := []string{
		"console=hvc0", "quiet",
		// A panicked guest reboots in place, which the VMM reports as an event; without this it would hang.
		"panic=1",
		// The guest touches each page it allocates before a vhost-user backend writes into it. Otherwise the page is
		// charged to the storage daemon's or passt's cgroup (finding 2 of docs/cloud-runner-microvm-spike.md).
		"init_on_alloc=1",
		// The guest flushes its disk although the daemon's export says it has no write cache (finding 14).
		"virtio_blk.ignore_wce=1",
		"root=/dev/pmem0", "ro", "rootfstype=erofs", "rootflags=dax=always",
		"init=/usr/sbin/orbit-vm-init",
		fmt.Sprintf("orbit.cpus=%d", s.cpus), fmt.Sprintf("orbit.memory_mib=%d", s.memoryMiB),
	}
	if s.format {
		line = append(line, "orbit.format=1")
	}
	args := []string{
		"-v", // the lines vmmLog looks for are of this level
		"--api-socket", "path=" + l.apiSocket(),
		"--event-monitor", "fd=3",
		"--kernel", filepath.Join(l.image, "vmlinux"),
		"--cpus", fmt.Sprintf("boot=%d", s.cpus),
		"--memory", fmt.Sprintf("size=%dM,shared=on", s.memoryMiB),
		"--pmem", "file=" + filepath.Join(l.image, "rootfs.erofs") + ",discard_writes=on",
		"--balloon", "size=0,deflate_on_oom=on,free_page_reporting=on",
		"--serial", "file=" + l.verdictFile(), "--console", "tty",
	}
	// In this order they are the guest's /dev/vda, /dev/vdb and /dev/vdc.
	disks := []string{"--disk", fmt.Sprintf("vhost_user=on,socket=%s,num_queues=%d,queue_size=256", l.volumeSocket, volumeQueues)}
	if s.runner {
		disks = append(disks,
			"path="+l.configImage()+",readonly=on,image_type=raw",
			"path="+l.scratchImage()+",image_type=raw")
		args = append(args, "--net", "vhost_user=on,socket="+l.netSocket()+",num_queues=2")
		line = append(line, "ip=10.0.2.15::10.0.2.2:255.255.255.0:orbit-vm:eth0:off")
	} else {
		line = append(line, "orbit.runner=0")
	}
	return append(append(args, disks...), "--cmdline", strings.Join(line, " "))
}

// supervise runs the VM until it ends, and ends it when one of its backends goes away or it panics.
func (l *launcher) supervise(s *spec, stop <-chan os.Signal) *outcome {
	os.Remove(l.apiSocket())
	os.Remove(l.verdictFile())
	kill := make(chan *outcome, 8)
	networkLost := make(chan struct{}, 1)

	console := &console{}
	vmm := exec.Command(filepath.Join(l.image, "cloud-hypervisor"), l.arguments(s)...)
	vmm.Stdout = &lines{out: os.Stdout, see: console.see}
	vmm.Stderr = &lines{out: os.Stderr, see: func(line string) {
		switch {
		case strings.Contains(line, "socket "+l.volumeSocket+" disconnected"):
			offer(kill, ended(exitBackend, "volume-lost", "the storage daemon closed the volume's connection"))
		case strings.Contains(line, "socket "+l.netSocket()+" disconnected"):
			offer(networkLost, struct{}{})
		}
	}}
	events, eventsOfVMM, err := os.Pipe()
	if err != nil {
		return ended(exitCrash, "vmm-start", "%v", err)
	}
	defer events.Close()
	vmm.ExtraFiles = []*os.File{eventsOfVMM} // fd 3
	err = vmm.Start()
	eventsOfVMM.Close()
	if err != nil {
		return ended(exitCrash, "vmm-start", "%v", err)
	}
	logf("Cloud Hypervisor started as pid %d", vmm.Process.Pid)

	go func() {
		if sawReboot(events) {
			offer(kill, ended(exitCrash, "guest-panic", "the guest's kernel panicked"))
		}
	}()
	// The log line above comes only once the guest uses the volume. This sees a daemon that died before that, where
	// Cloud Hypervisor would try to connect for a minute, or hang.
	over := make(chan struct{})
	defer close(over)
	go func() {
		for range time.Tick(time.Second) {
			select {
			case <-over:
				return
			default:
			}
			if refused(l.volumeSocket) {
				offer(kill, ended(exitBackend, "volume-lost", "the storage daemon is gone"))
				return
			}
		}
	}()
	gone := make(chan struct{})
	go func() { vmm.Wait(); close(gone) }()

	// why is the reason this launcher ended the VM, if it did. A channel that is done with becomes nil.
	var why *outcome
	var press, budget <-chan time.Time
	kills, losses := (<-chan *outcome)(kill), (<-chan struct{})(networkLost)
	stopGuest := func() {
		go l.pressPowerButton()
		if press == nil {
			press, budget = time.Tick(l.press), time.After(l.stopBudget)
		}
	}
	destroy := func(reason *outcome) {
		logf("%v; killing the VM", reason)
		why, kills, losses, budget = reason, nil, nil, nil
		vmm.Process.Kill()
	}
	for {
		select {
		case <-gone:
			return conclude(l.verdict(), why, vmm.ProcessState.String(), console.panicked)
		case reason := <-kills:
			destroy(reason)
		case <-budget:
			destroy(ended(exitCrash, "stop-timeout", "the guest was not down %v after it was asked to stop", l.stopBudget))
		case <-stop:
			logf("asked to stop: pressing the VM's power button")
			stop = nil
			stopGuest()
		case <-press:
			stopGuest()
		case <-losses:
			// Cloud Hypervisor connects to the next passt, but starts its receive ring after the buffers the guest had
			// ready, so the guest never receives again (the contract §1). The runner is no use without a network and
			// its files are: stop it as on a SIGTERM, and let the next generation have a new VM.
			losses = nil
			if press == nil {
				logf("passt closed the network's connection: stopping the guest")
				why = ended(exitCrash, "network-lost", "passt ended under a running VM, so the guest was stopped")
				stopGuest()
			}
		}
	}
}

// conclude decides how the VM ended. The guest's own verdict is its last act, after it unmounted the volume, so
// nothing that came later can make it wrong; but a guest that this launcher stopped for its network says it stopped
// cleanly, which is not how the Pod ended.
func conclude(verdict, why *outcome, state, panicLine string) *outcome {
	switch {
	case verdict != nil && !(why != nil && why.name == "network-lost" && verdict.code == exitClean):
		return verdict
	case why != nil && why.name == "guest-panic" && panicLine != "":
		return ended(why.code, why.name, "%s", panicLine)
	case why != nil:
		return why
	default:
		return ended(exitCrash, "guest-died", "Cloud Hypervisor ended (%s) with no verdict from the guest", state)
	}
}

var verdictPattern = regexp.MustCompile(`(?m)^orbit-exit (0|1|70|71) (\S+) ([^\r\n]*)\r?\n`)

// verdict reads the line guest init ends with, on the serial port only the guest's root can open.
func (l *launcher) verdict() *outcome {
	data, _ := os.ReadFile(l.verdictFile())
	m := verdictPattern.FindSubmatch(data)
	if m == nil {
		return nil
	}
	code, _ := strconv.Atoi(string(m[1]))
	return &outcome{code, string(m[2]), string(m[3])}
}

// pressPowerButton asks the guest to stop. A press before the guest listens is lost, so it is pressed again.
func (l *launcher) pressPowerButton() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	client := http.Client{Transport: &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", l.apiSocket())
	}}}
	req, _ := http.NewRequestWithContext(ctx, http.MethodPut, "http://vmm/api/v1/vm.power-button", nil)
	res, err := client.Do(req)
	if err != nil {
		logf("power button: %v", err)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusNoContent {
		text, _ := io.ReadAll(io.LimitReader(res.Body, 300))
		logf("power button: %s: %s", res.Status, text)
	}
}

// refused tells whether nothing serves a unix socket. A daemon that is busy with Cloud Hypervisor's connection leaves
// this one waiting, or answers EAGAIN once two of them wait; only a dead one refuses.
func refused(path string) bool {
	conn, err := net.DialTimeout("unix", path, time.Second)
	if err == nil {
		conn.Close()
	}
	return errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.ENOENT)
}

// sawReboot reads Cloud Hypervisor's events until the guest reboots, which it does only when its kernel panics.
func sawReboot(events io.Reader) bool {
	for dec := json.NewDecoder(events); ; {
		var e struct{ Source, Event string }
		if dec.Decode(&e) != nil {
			return false
		}
		if e.Source == "vm" && e.Event == "rebooting" {
			return true
		}
	}
}

// offer sends without waiting: the first reason is enough.
func offer[T any](ch chan<- T, v T) {
	select {
	case ch <- v:
	default:
	}
}

// console keeps the guest's last panic message. The runner can print one too, so it only explains a panic the VMM
// reported.
type console struct{ panicked string }

func (c *console) see(line string) {
	if _, text, ok := strings.Cut(line, "Kernel panic - not syncing: "); ok && c.panicked == "" {
		c.panicked = strings.TrimSpace(text)
	}
}

// lines shows each line it is written to see, and passes everything on.
type lines struct {
	out  io.Writer
	see  func(line string)
	rest []byte
}

func (w *lines) Write(p []byte) (int, error) {
	w.rest = append(w.rest, p...)
	for {
		line, rest, ok := bytes.Cut(w.rest, []byte("\n"))
		if !ok {
			break
		}
		w.see(string(line))
		w.rest = rest
	}
	if len(w.rest) > 64<<10 { // no line of interest is this long
		w.rest = nil
	}
	return w.out.Write(p)
}
