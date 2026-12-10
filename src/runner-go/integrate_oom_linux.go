//go:build linux

package main

import (
	"bufio"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// selfCgroupDir returns the runner process's cgroup v2 directory under cgroupRoot, or cgroupRoot
// when running in a container cgroup namespace (`0::/`) or when /proc/self/cgroup cannot be read.
func selfCgroupDir() string {
	data, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return cgroupRoot
	}
	for _, line := range strings.Split(string(data), "\n") {
		if strings.HasPrefix(line, "0::") {
			rel := strings.TrimSpace(strings.TrimPrefix(line, "0::"))
			rel = strings.TrimPrefix(rel, "/")
			if rel == "" {
				return cgroupRoot
			}
			return filepath.Join(cgroupRoot, filepath.FromSlash(rel))
		}
	}
	return cgroupRoot
}

func defaultIntegrationCgroupOOMKills() (uint64, bool) {
	dir := selfCgroupDir()
	if kills, ok := cgroupOOMKills(dir); ok {
		return kills, true
	}
	if dir != cgroupRoot {
		return cgroupOOMKills(cgroupRoot)
	}
	return 0, false
}

// integrationProcessTracker periodically records PIDs in a running check's process group and
// descendant tree so a kernel OOM log entry for a reaped child can still be matched to this check.
type integrationProcessTracker struct {
	rootPID int
	done    chan struct{}
	stopped chan struct{}

	mu   sync.Mutex
	pids map[int]struct{}
}

func startIntegrationProcessTracker(rootPID int) *integrationProcessTracker {
	t := &integrationProcessTracker{
		rootPID: rootPID,
		done:    make(chan struct{}),
		stopped: make(chan struct{}),
		pids:    map[int]struct{}{},
	}
	if rootPID <= 0 {
		close(t.stopped)
		return t
	}
	t.pids[rootPID] = struct{}{}
	t.sample()
	go func() {
		defer close(t.stopped)
		ticker := time.NewTicker(500 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				t.sample()
			case <-t.done:
				return
			}
		}
	}()
	return t
}

func (t *integrationProcessTracker) sample() {
	procs := readMemoryProcesses()
	if len(procs) == 0 {
		return
	}
	children := make(map[int][]int, len(procs))
	for pid, p := range procs {
		children[p.ppid] = append(children[p.ppid], pid)
	}
	found := map[int]struct{}{t.rootPID: {}}
	queue := []int{t.rootPID}
	for pid, p := range procs {
		if p.pgid == t.rootPID {
			if _, seen := found[pid]; !seen {
				found[pid] = struct{}{}
				queue = append(queue, pid)
			}
		}
	}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, child := range children[cur] {
			if _, seen := found[child]; !seen {
				found[child] = struct{}{}
				queue = append(queue, child)
			}
		}
	}
	t.mu.Lock()
	for pid := range found {
		t.pids[pid] = struct{}{}
	}
	t.mu.Unlock()
}

func (t *integrationProcessTracker) stop() map[int]struct{} {
	select {
	case <-t.done:
	default:
		close(t.done)
	}
	<-t.stopped
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make(map[int]struct{}, len(t.pids))
	for pid := range t.pids {
		out[pid] = struct{}{}
	}
	return out
}

var (
	kernelOOMKilledRe = regexp.MustCompile(`(?:Out of memory|Memory cgroup out of memory):\s+Killed process\s+(\d+)\s+\(([^)]+)\)`)
	kernelOOMSummaryRe = regexp.MustCompile(`oom-kill:.*\btask=([^,\s]+).*?\bpid=(\d+)\b`)
	dmesgUnixPrefixRe = regexp.MustCompile(`^\s*(\d+)(?:\.\d+)?\s+`)
)

// parseKernelOOMLogForPIDs scans kernel log lines for an OOM kill whose victim PID is in pids.
// When minUnix > 0 and a line begins with a unix timestamp (as `dmesg --time-format=unix` prints),
// lines older than minUnix are skipped so a recycled PID from earlier is not misattributed.
func parseKernelOOMLogForPIDs(logText string, pids map[int]struct{}, minUnix int64) (int, string, bool) {
	if len(pids) == 0 || logText == "" {
		return 0, "", false
	}
	scanner := bufio.NewScanner(strings.NewReader(logText))
	for scanner.Scan() {
		line := scanner.Text()
		if minUnix > 0 {
			if m := dmesgUnixPrefixRe.FindStringSubmatch(line); len(m) == 2 {
				if ts, err := strconv.ParseInt(m[1], 10, 64); err == nil && ts < minUnix {
					continue
				}
			}
		}
		if m := kernelOOMKilledRe.FindStringSubmatch(line); len(m) == 3 {
			pid, err := strconv.Atoi(m[1])
			if err == nil {
				if _, ok := pids[pid]; ok {
					return pid, m[2], true
				}
			}
		}
		if m := kernelOOMSummaryRe.FindStringSubmatch(line); len(m) == 3 {
			pid, err := strconv.Atoi(m[2])
			if err == nil {
				if _, ok := pids[pid]; ok {
					return pid, m[1], true
				}
			}
		}
	}
	return 0, "", false
}

func defaultFindIntegrationKernelLogOOMKill(since time.Time, pids map[int]struct{}) (int, string, bool) {
	if len(pids) == 0 {
		return 0, "", false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	minUnix := since.Add(-2 * time.Second).Unix()
	if out, err := exec.CommandContext(ctx, "journalctl", "-k", "--since", "@"+strconv.FormatInt(minUnix, 10), "--no-pager", "-o", "cat").Output(); err == nil && len(out) > 0 {
		if pid, name, ok := parseKernelOOMLogForPIDs(string(out), pids, 0); ok {
			return pid, name, true
		}
		return 0, "", false
	}
	if out, err := exec.CommandContext(ctx, "dmesg", "--time-format=unix").Output(); err == nil && len(out) > 0 {
		return parseKernelOOMLogForPIDs(string(out), pids, minUnix)
	}
	return 0, "", false
}
