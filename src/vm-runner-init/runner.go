//go:build linux

package main

import (
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	cgroupRoot   = "/sys/fs/cgroup/"
	runnerCgroup = cgroupRoot + "runner/"

	// The runner ends within 175 s of a SIGTERM (stopBudgetFor in src/runner-go/shutdown_drain.go). The launcher's own
	// budget is longer than this and the Pod's grace, 240 s, longer still.
	stopBudget = 180 * time.Second

	// The runner is idle when it and everything it started used less than 2% of one CPU over five minutes. An idle one
	// uses about 0.1%.
	idleSample  = 30 * time.Second
	idleSamples = 10
	idleCPU     = idleSample * idleSamples / 50
	// A smaller file cache than this is not worth taking.
	idleCache = 64 << 20
)

// runRunner runs the runner until it ends or the power button is pressed, and leaves none of its processes behind.
func runRunner(cfg *config, stop <-chan struct{}) (*verdict, error) {
	image, err := os.ReadFile("/etc/orbit-vm/runner.env")
	if err != nil {
		return nil, failure("runner-start", "%v", err)
	}
	// Its own cgroup says how much CPU it uses and can be killed whole.
	if err := os.Mkdir(runnerCgroup, 0o755); err != nil {
		return nil, failure("runner-start", "%v", err)
	}
	cgroup, err := os.Open(runnerCgroup)
	if err != nil {
		return nil, failure("runner-start", "%v", err)
	}
	defer cgroup.Close()
	// The kernel gives PID 1 a hard limit of 4096 open files; a container runtime gives a Pod this.
	if err := syscall.Setrlimit(syscall.RLIMIT_NOFILE, &syscall.Rlimit{Cur: 1 << 20, Max: 1 << 20}); err != nil {
		return nil, failure("runner-start", "open files: %v", err)
	}

	// As the runner Pod has it: uid 10001, no capability in any set, and no way to one through a setuid program
	// (allowPrivilegeEscalation: false). In a user namespace of its own a sandbox still gets all of them there.
	cmd := exec.Command("/usr/bin/setpriv", "--reuid=10001", "--regid=10001", "--clear-groups", "--inh-caps=-all",
		"--ambient-caps=-all", "--bounding-set=-all", "--no-new-privs",
		// tini reaps what the runner's processes leave behind (-s: although it is not PID 1).
		"/usr/bin/tini", "-s", "--", "/usr/local/bin/orbit", "container", "run")
	cmd.Dir = home
	cmd.Env = cfg.runnerEnv(string(image))
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, UseCgroupFD: true, CgroupFD: int(cgroup.Fd())}
	if err := cmd.Start(); err != nil {
		return nil, failure("runner-start", "%v", err)
	}
	logf("runner started as uid %d", runnerID)
	go reclaimWhenIdle()

	ended := make(chan error, 1)
	go func() { ended <- cmd.Wait() }()
	end := &verdict{exitClean, "stopped", "asked to stop"}
	select {
	case <-ended:
		end = runnerVerdict(cmd.ProcessState)
	case <-stop:
		cmd.Process.Signal(syscall.SIGTERM) // to tini, which passes it on, as the kubelet's goes
		select {
		case <-ended:
			logf("the runner ended: %v", cmd.ProcessState)
		case <-time.After(stopBudget):
			end.detail = fmt.Sprintf("asked to stop; the runner was killed after %v", stopBudget)
		}
	}
	killRunner()
	return end, nil
}

// runnerVerdict is for a runner that ended by itself. Its own status goes in the detail: as a code it could pass for
// one of this init's.
func runnerVerdict(state *os.ProcessState) *verdict {
	if state.Success() {
		return &verdict{exitClean, "runner-ended", state.String()}
	}
	return &verdict{exitCrash, "runner-failed", state.String()}
}

// killRunner ends every process of the runner's that is left, at once, and waits until they are gone, so that nothing
// holds the volume.
func killRunner() {
	if err := os.WriteFile(runnerCgroup+"cgroup.kill", []byte("1"), 0); err != nil {
		logf("WARNING stop: %v", err)
	}
	for range 100 {
		events, _ := os.ReadFile(runnerCgroup + "cgroup.events")
		if populated, ok := statValue(string(events), "populated"); ok && populated == 0 {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	logf("WARNING stop: some of the runner's processes do not end")
}

// reclaimWhenIdle gives the guest's file cache back while the runner is idle (gate 1). The freed pages then go to the
// host through the balloon's free page reporting, which by itself returns nothing the cache still holds.
func reclaimWhenIdle() {
	var gate idleGate
	for range time.Tick(idleSample) {
		stat, err := os.ReadFile(runnerCgroup + "cpu.stat")
		usage, ok := statValue(string(stat), "usage_usec")
		if err != nil || !ok {
			logf("WARNING idle: cannot read the runner's CPU time: %v", err)
			return
		}
		if !gate.idle(time.Duration(usage) * time.Microsecond) {
			continue
		}
		memory, _ := os.ReadFile(cgroupRoot + "memory.stat")
		cache := fileCache(string(memory))
		if cache < idleCache {
			continue
		}
		// EAGAIN: less than all of it could be freed, which is expected.
		err = os.WriteFile(cgroupRoot+"memory.reclaim", []byte(strconv.FormatInt(cache, 10)), 0)
		memory, _ = os.ReadFile(cgroupRoot + "memory.stat")
		logf("idle: file cache %d MiB, %d MiB after the reclaim (%v)", cache>>20, fileCache(string(memory))>>20, err)
	}
}

// idleGate tells when the runner has been idle for a whole window, once for each window.
type idleGate struct{ samples []time.Duration }

func (g *idleGate) idle(cpuTime time.Duration) bool {
	g.samples = append(g.samples, cpuTime)
	if len(g.samples) <= idleSamples {
		return false
	}
	used := cpuTime - g.samples[0]
	g.samples = g.samples[1:]
	if used >= idleCPU {
		return false
	}
	g.samples = []time.Duration{cpuTime}
	return true
}

// fileCache is what a reclaim can free, from the root cgroup's memory.stat: "file" counts shared memory too, which
// has no swap to go to, and the kernel's own caches of names and inodes are taken with the files'.
func fileCache(memoryStat string) int64 {
	file, _ := statValue(memoryStat, "file")
	shmem, _ := statValue(memoryStat, "shmem")
	slab, _ := statValue(memoryStat, "slab_reclaimable")
	return file - shmem + slab
}

// statValue finds "KEY VALUE" in one of cgroup v2's flat files.
func statValue(text, key string) (int64, bool) {
	for _, line := range strings.Split(text, "\n") {
		if value, ok := strings.CutPrefix(line, key+" "); ok {
			n, err := strconv.ParseInt(value, 10, 64)
			return n, err == nil
		}
	}
	return 0, false
}
