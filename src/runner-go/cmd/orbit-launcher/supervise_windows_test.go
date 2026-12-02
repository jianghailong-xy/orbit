//go:build windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The runner, as a child of the test: it records each start and the restart code the launcher gave it, then
// exits with the code the test asked for that start.
func TestRunnerHelperProcess(t *testing.T) {
	runs := os.Getenv("ORBIT_LAUNCHER_TEST_RUNS")
	if runs == "" {
		t.Skip("child process of TestTheLauncherStartsTheRunnerAgainWhenItExitsToRestart")
	}
	data, _ := os.ReadFile(runs)
	n := strings.Count(string(data), "\n")
	f, _ := os.OpenFile(runs, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	fmt.Fprintf(f, "%s\n", os.Getenv(restartEnv))
	f.Close()
	codes := strings.Split(os.Getenv("ORBIT_LAUNCHER_TEST_CODES"), ",")
	var code int
	fmt.Sscan(codes[min(n, len(codes)-1)], &code)
	os.Exit(code)
}

func TestTheLauncherStartsTheRunnerAgainWhenItExitsToRestart(t *testing.T) {
	dir := t.TempDir()
	runs := filepath.Join(dir, "runs")
	log, err := os.Create(filepath.Join(dir, "runner.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	var notes []string
	note := func(format string, a ...any) { notes = append(notes, fmt.Sprintf(format, a...)) }
	l := launch{
		log:  log.Name(),
		env:  []string{"ORBIT_LAUNCHER_TEST_RUNS=" + runs, fmt.Sprintf("ORBIT_LAUNCHER_TEST_CODES=%d,%d,7", exitRestart, exitRestart)},
		argv: []string{os.Args[0], "-test.run=^TestRunnerHelperProcess$"},
	}
	code, err := supervise(l, log, 0, note)
	if err != nil || code != 7 {
		t.Fatalf("supervise = %d, %v; want the runner's last exit code 7", code, err)
	}
	data, _ := os.ReadFile(runs)
	want := strings.Repeat(fmt.Sprintf("%d\n", exitRestart), 3)
	if string(data) != want {
		t.Fatalf("the runner's starts, each with the restart code it was told:\n%s\nwant three, each told %d", data, exitRestart)
	}
	if restarts := strings.Count(strings.Join(notes, "\n"), "asked to be started again"); restarts != 2 {
		t.Fatalf("the launcher noted %d restarts, want 2:\n%s", restarts, strings.Join(notes, "\n"))
	}
}

func TestTheLauncherEndsWithAnyOtherExitCode(t *testing.T) {
	dir := t.TempDir()
	runs := filepath.Join(dir, "runs")
	log, err := os.Create(filepath.Join(dir, "runner.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	l := launch{
		log:  log.Name(),
		env:  []string{"ORBIT_LAUNCHER_TEST_RUNS=" + runs, "ORBIT_LAUNCHER_TEST_CODES=0," + fmt.Sprint(exitRestart)},
		argv: []string{os.Args[0], "-test.run=^TestRunnerHelperProcess$"},
	}
	code, err := supervise(l, log, 0, func(string, ...any) {})
	if err != nil || code != 0 {
		t.Fatalf("supervise = %d, %v; want 0, the runner's own exit", code, err)
	}
	if data, _ := os.ReadFile(runs); strings.Count(string(data), "\n") != 1 {
		t.Fatalf("the runner was started %d times after a plain exit, want once", strings.Count(string(data), "\n"))
	}
}
