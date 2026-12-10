//go:build linux

package main

import "testing"

func TestParseKernelOOMLogForPIDs(t *testing.T) {
	pids := map[int]struct{}{4242: {}, 9999: {}}

	t.Run("global OOM Killed process line", func(t *testing.T) {
		logText := "1732811700.123456 Out of memory: Killed process 4242 (tsc) total-vm:4194304kB, anon-rss:3145728kB\n"
		pid, name, ok := parseKernelOOMLogForPIDs(logText, pids, 1732811600)
		if !ok || pid != 4242 || name != "tsc" {
			t.Fatalf("got (%d, %q, %v); want (4242, tsc, true)", pid, name, ok)
		}
	})

	t.Run("cgroup OOM Killed process line", func(t *testing.T) {
		logText := "Memory cgroup out of memory: Killed process 9999 (node) total-vm:2097152kB\n"
		pid, name, ok := parseKernelOOMLogForPIDs(logText, pids, 0)
		if !ok || pid != 9999 || name != "node" {
			t.Fatalf("got (%d, %q, %v); want (9999, node, true)", pid, name, ok)
		}
	})

	t.Run("oom-kill summary line", func(t *testing.T) {
		logText := "oom-kill:constraint=CONSTRAINT_NONE,nodemask=(null),global_oom,task_memcg=/system.slice/orbit-runner@root.service,task=tsc,pid=4242,uid=0\n"
		pid, name, ok := parseKernelOOMLogForPIDs(logText, pids, 0)
		if !ok || pid != 4242 || name != "tsc" {
			t.Fatalf("got (%d, %q, %v); want (4242, tsc, true)", pid, name, ok)
		}
	})

	t.Run("ignores older timestamped line", func(t *testing.T) {
		logText := "1732800000.000000 Out of memory: Killed process 4242 (tsc) total-vm:4194304kB\n"
		if pid, name, ok := parseKernelOOMLogForPIDs(logText, pids, 1732811600); ok {
			t.Fatalf("expected old log line to be ignored, got (%d, %q)", pid, name)
		}
	})

	t.Run("ignores unrelated PID", func(t *testing.T) {
		logText := "Out of memory: Killed process 1234 (emulator) total-vm:4194304kB\n"
		if pid, name, ok := parseKernelOOMLogForPIDs(logText, pids, 0); ok {
			t.Fatalf("expected unrelated PID to be ignored, got (%d, %q)", pid, name)
		}
	})
}
