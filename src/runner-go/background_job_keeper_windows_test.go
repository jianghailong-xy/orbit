//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// A job runs under a keeper on Windows, and a runner that starts after the one that started the job — a new
// process, which is no parent of the job — adopts it from its record (background_job_keeper_windows.go,
// background_job_adopt_windows.go). TestSelfUpdateHandsJobsOnAndTheNextImageReportsHowTheyEnd plays the hand-on
// in one process; these are the two things only a runner that is really another process meets.

// startKeptJob starts script under a keeper as the runner starts a job, files its record, and returns the
// keeper's command, which the caller may wait for to play a runner that has gone.
func startKeptJob(t *testing.T, sessionID, jobID, script string) *exec.Cmd {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	outputPath := filepath.Join(runDir(sessionID), jobID+".output")
	if err := os.MkdirAll(filepath.Dir(outputPath), 0o700); err != nil {
		t.Fatal(err)
	}
	out, err := os.Create(outputPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { out.Close() })
	cmd := exec.CommandContext(context.Background(), exe, bgJobKeeperCommand, jobID, bgJobExitPath(sessionID, jobID),
		"--", agentBash(), "-c", script)
	cmd.Stdout, cmd.Stderr = out, out
	configureSessionProcessTree(cmd)
	if err := startSessionProcessTree(cmd); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = terminateSessionProcessTree(cmd)
		_ = cmd.Wait()
	})
	if err := writeBgJobRecord(bgJobRecord{
		Version: bgJobRecordVersion, SessionID: sessionID, JobID: jobID, PID: cmd.Process.Pid,
		ProcessCreated: processCreatedAt(cmd.Process.Pid), Kind: bgKindJob, Command: script,
		OutputPath: outputPath, StartedAt: time.Now(),
	}); err != nil {
		t.Fatal(err)
	}
	return cmd
}

// A job that ended while no runner was running has no process left to read its exit code off, and its pid may
// name another process by then. Its keeper wrote the code down; the next runner reports the job's end with it.
func TestAJobThatEndedWhileNoRunnerRanIsReportedWithTheCodeItsKeeperLeft(t *testing.T) {
	job := runnerStopJob(t, "sess-keeper-exit")
	const jobID = "bgj_00000000f6f6"
	keeper := startKeptJob(t, job.SessionID, jobID, "echo finishing; exit 9")
	// The runner that started it waits for nobody: no handle to the keeper is left once it has gone.
	if err := keeper.Wait(); err == nil {
		t.Fatal("the keeper of a job that exited 9 exited 0")
	}
	if code := keeper.ProcessState.ExitCode(); code != 9 {
		t.Fatalf("the keeper exited %d, and the job it kept exited 9", code)
	}
	if processAlive(keeper.Process.Pid) {
		t.Fatalf("the keeper (pid %d) is still there after it was waited for", keeper.Process.Pid)
	}

	pool := newSessionPool(4)
	pool.adoptRecordedJobs()
	api := newRunnerStopControlPlane()
	superviseImage(t, job, pool, api, context.Canceled)

	awaitCondition(t, 15*time.Second, "the end of the job that exited while no runner ran was never reported", func() bool {
		return len(api.terminalReports(jobID)) > 0
	})
	ended := api.terminalReports(jobID)
	if len(ended) != 1 || asString(ended[0]["status"]) != bgStatusFailed {
		t.Fatalf("terminal reports = %v, want exactly one, failed", ended)
	}
	if got, ok := ended[0]["exitCode"].(float64); !ok || int(got) != 9 {
		t.Errorf("the job's end reports exit code %v, want 9", ended[0]["exitCode"])
	}
	requireNoRecord(t, job.SessionID, jobID, "its end was reported")
	if _, err := os.Stat(bgJobExitPath(job.SessionID, jobID)); !os.IsNotExist(err) {
		t.Errorf("the exit code the keeper left is still there (stat err = %v)", err)
	}
}

// A job adopted by a runner that did not start it is killed with everything it started: by the job object its
// keeper holds it in, since the walk by parent ids loses what MSYS runs from its stub processes.
func TestAnAdoptedJobIsKilledWithEverythingItStarted(t *testing.T) {
	shortDrainWait(t)
	job := runnerStopJob(t, "sess-keeper-kill")
	const jobID = "bgj_00000000a7a7"
	keeper := startKeptJob(t, job.SessionID, jobID, "sleep 300 & sleep 300 & wait")
	var tree []uint32
	awaitCondition(t, 15*time.Second, "the job never started its two sleeps", func() bool {
		tree = windowsDescendants(uint32(keeper.Process.Pid), nil)
		return len(tree) >= 3 // its shell and the two sleeps, at least
	})

	pool := newSessionPool(4)
	pool.adoptRecordedJobs()
	api := newRunnerStopControlPlane()
	superviseImage(t, job, pool, api, context.Canceled)
	awaitCondition(t, 15*time.Second, "the adopted job was never announced", func() bool {
		return api.delivered(isJobLaunch(jobID))
	})

	bgCall(t, job.SessionID, "kill", map[string]interface{}{"jobId": jobID})
	awaitCondition(t, 30*time.Second, "the kill of the adopted job was never reported", func() bool {
		return len(api.terminalReports(jobID)) > 0
	})
	ended := api.terminalReports(jobID)
	if len(ended) != 1 || asString(ended[0]["status"]) != bgStatusKilled || asString(ended[0]["reason"]) != "requested" {
		t.Errorf("terminal reports = %v, want exactly one, killed on request", ended)
	}
	for _, pid := range append(tree, uint32(keeper.Process.Pid)) {
		if processAlive(int(pid)) {
			t.Errorf("pid %d of the killed job's tree is still running", pid)
		}
	}
	requireNoRecord(t, job.SessionID, jobID, "it was killed")
}
