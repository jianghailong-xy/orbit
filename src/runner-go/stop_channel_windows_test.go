//go:build windows

package main

import (
	"bufio"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// The stop pipe's runner, run as a child of the test: it serves the pipe for ORBIT_STOP_PIPE_HOME, and once a
// stop is requested it "drains" for half a second and exits, as a runner leaves when its drain is over.
func TestStopPipeHelperProcess(t *testing.T) {
	home := os.Getenv("ORBIT_STOP_PIPE_HOME")
	if home == "" {
		t.Skip("child process of TestAStopOverThePipeDrainsTheRunnerAndIsAnsweredWhenItHasEnded")
	}
	stop := make(chan struct{}, 1)
	defer listenForStopRequests(home, func() { stop <- struct{}{} })()
	os.Stdout.WriteString("serving\n")
	<-stop
	time.Sleep(500 * time.Millisecond)
	os.Stdout.WriteString("drained\n")
	os.Exit(0)
}

func TestAStopOverThePipeDrainsTheRunnerAndIsAnsweredWhenItHasEnded(t *testing.T) {
	home := t.TempDir()
	cmd := exec.Command(os.Args[0], "-test.run=^TestStopPipeHelperProcess$")
	cmd.Env = append(os.Environ(), "ORBIT_STOP_PIPE_HOME="+home)
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	lines := bufio.NewScanner(out)
	if !lines.Scan() || lines.Text() != "serving" {
		t.Fatalf("the helper did not start serving: %q", lines.Text())
	}
	var acceptedAt time.Time
	running, stopped := requestRunnerStop(home, func() { acceptedAt = time.Now() }, 30*time.Second)
	answered := time.Now()
	if !running || !stopped {
		t.Fatalf("requestRunnerStop = running %v, stopped %v; want both", running, stopped)
	}
	if acceptedAt.IsZero() {
		t.Fatal("the request was never said to be accepted")
	}
	if d := answered.Sub(acceptedAt); d < 400*time.Millisecond {
		t.Fatalf("the stop was answered %s after it was accepted: before the runner had drained", d)
	}
	drained := false
	for lines.Scan() {
		drained = drained || lines.Text() == "drained"
	}
	if !drained {
		t.Fatal("the helper did not drain")
	}
	if err := cmd.Wait(); err != nil {
		t.Fatalf("the helper did not exit cleanly: %v", err)
	}
}

func TestAStopWithNoRunnerToTakeItFindsNone(t *testing.T) {
	began := time.Now()
	running, stopped := requestRunnerStop(t.TempDir(), func() { t.Error("accepted by nobody") }, time.Minute)
	if running || stopped {
		t.Fatalf("requestRunnerStop = running %v, stopped %v with no runner", running, stopped)
	}
	if d := time.Since(began); d > 2*time.Second {
		t.Fatalf("finding no runner took %s", d)
	}
}

func TestAStopThatOutlastsTheWaitSaysTheRunnerIsStillRunning(t *testing.T) {
	home := t.TempDir()
	requested := make(chan struct{}, 1)
	closeListener := listenForStopRequests(home, func() { requested <- struct{}{} })
	defer closeListener()
	running, stopped := requestRunnerStop(home, nil, 300*time.Millisecond)
	if !running || stopped {
		t.Fatalf("requestRunnerStop = running %v, stopped %v; want running and not stopped", running, stopped)
	}
	select {
	case <-requested:
	case <-time.After(5 * time.Second):
		t.Fatal("the request never reached the runner")
	}
}

func TestASecondStopWhileTheFirstIsDrainingIsTakenToo(t *testing.T) {
	home := t.TempDir()
	requests := make(chan struct{}, 2)
	defer listenForStopRequests(home, func() { requests <- struct{}{} })()
	for i := 0; i < 2; i++ {
		if running, _ := requestRunnerStop(home, nil, 50*time.Millisecond); !running {
			t.Fatalf("stop %d found no runner", i+1)
		}
	}
	if len(requests) != 2 {
		t.Fatalf("%d of 2 stops reached the runner", len(requests))
	}
}

func TestOnlyTheAccountMayOpenTheStopPipe(t *testing.T) {
	sa, err := accountOnlySecurity()
	if err != nil {
		t.Fatal(err)
	}
	sddl := sa.SecurityDescriptor.String()
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	want := "D:P(A;;GA;;;" + user.User.Sid.String() + ")"
	// Both go through the parser, which writes a well-known SID by its alias (LA for the built-in
	// Administrator, as on a CI runner), so the strings are alike whichever way the SID is written.
	wantSD, err := windows.SecurityDescriptorFromString(want)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(sddl, wantSD.String()) {
		t.Fatalf("the pipe's descriptor is %s, want only %s", sddl, wantSD.String())
	}
}

func TestTheLaunchersCommandLineIsSplitBackAsWritten(t *testing.T) {
	want := []string{"-log", `C:\Users\Jo Doe\.orbit\runner.log`, "-env", `ORBIT_HOME=C:\Users\Jo Doe\.orbit`, "-env", `X=say "hi" \`, "--", `C:\o\orbit.exe`, "run"}
	line := windowsLauncherArgs(want[1], `C:\Users\Jo Doe\.orbit`, want[7], []envVar{{K: "X", V: `say "hi" \`}})
	got, err := windows.DecomposeCommandLine("launcher.exe " + line)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(got[1:], "|") != strings.Join(want, "|") {
		t.Fatalf("split back:\n  %q\nwant\n  %q", got[1:], want)
	}
}
