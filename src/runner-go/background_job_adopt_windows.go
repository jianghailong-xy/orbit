//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"strings"

	"golang.org/x/sys/windows"
)

// adoptRecordedJobs takes on the jobs a runner before this one left running: one that re-executed into a
// self-update and handed them on (handOffJobs), or one that went away without ending them. It runs before the
// reclaim and before any worktree sweep, as on Unix.
//
// A record names its job by its keeper's pid and the moment that process started (background_job_keeper_windows.go).
// A pid whose process started at that moment is the keeper: it is adopted, and waited on through a handle held from
// now on. One that has gone left its job's exit code beside the record if the job ended by itself, and that end is
// adopted to be reported. One that left no code was ended with no runner there to see how, and nothing is
// reported: the control plane already reads a job last reported by a runner process that has gone as one with no
// end report (apiserver runner-api/background-jobs-context.ts).
func (p *sessionPool) adoptRecordedJobs() {
	for _, found := range readBgJobRecords() {
		rec := found.record
		if found.problem != "" {
			logln(fmt.Sprintf("background job record %s: %s — not adopted, no end report", found.path, found.problem))
			_ = os.Remove(found.path)
			_ = os.Remove(strings.TrimSuffix(found.path, ".json") + ".exit")
			continue
		}
		keeper, exited, exit, err := openRecordedKeeper(rec)
		if err != nil {
			exit, exited = readBgJobExit(rec.SessionID, rec.JobID)
			if !exited {
				logln(fmt.Sprintf("background %s %s of session %s: %v, and it left no exit code — not adopted, no end report",
					rec.Kind, rec.JobID, rec.SessionID, err))
				removeBgJobRecord(rec.SessionID, rec.JobID)
				continue
			}
		}
		var job *bgJob
		if exited {
			job = jobFromRecord(rec, func() {}, func() int { return exit })
			job.adoptedExit = &exit
			logln(fmt.Sprintf("background %s %s of session %s exited (%d) while no runner hosted it; adopted to report its end",
				rec.Kind, rec.JobID, rec.SessionID, exit))
		} else {
			job = jobFromRecord(rec, keeper.kill, keeper.reap)
			p.holdWorktreeWriter(rec.SessionID, rec.JobID, bgHold{name: rec.JobID, runnerHosted: true, watch: bgJobTakesNoSlot(rec.Kind, rec.Sandbox)})
			logln(fmt.Sprintf("background %s %s of session %s (pid %d) adopted from the runner before this one",
				rec.Kind, rec.JobID, rec.SessionID, rec.PID))
		}
		p.keepHostlessJob(rec.SessionID, job)
	}
}

// openRecordedKeeper opens the keeper rec names: running, or exited with its exit code while a handle to it was
// still open somewhere. An error means the pid no longer names it.
func openRecordedKeeper(rec bgJobRecord) (keeper *keptJob, exited bool, exit int, err error) {
	if rec.ProcessCreated == 0 {
		return nil, false, 0, errors.New("its record names no process start, so its pid may name any process")
	}
	h, err := windows.OpenProcess(windows.SYNCHRONIZE|windows.PROCESS_TERMINATE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(rec.PID))
	if err != nil {
		return nil, false, 0, fmt.Errorf("pid %d is not running (%v)", rec.PID, err)
	}
	var created, exitedAt, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exitedAt, &kernel, &user); err != nil || created.Nanoseconds() != rec.ProcessCreated {
		_ = windows.CloseHandle(h)
		return nil, false, 0, fmt.Errorf("pid %d is another process now", rec.PID)
	}
	if event, _ := windows.WaitForSingleObject(h, 0); event == windows.WAIT_OBJECT_0 {
		var code uint32
		err := windows.GetExitCodeProcess(h, &code)
		_ = windows.CloseHandle(h)
		if err != nil {
			return nil, false, 0, fmt.Errorf("pid %d exited, and its exit code cannot be read (%v)", rec.PID, err)
		}
		return nil, true, int(code), nil
	}
	return &keptJob{jobID: rec.JobID, pid: rec.PID, h: h}, false, 0, nil
}
