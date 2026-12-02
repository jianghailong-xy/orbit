//go:build !windows

package main

import (
	"context"
	"os/exec"
)

// bgJobKeeperCommand is the subcommand a job runs under on Windows (background_job_keeper_windows.go). Here a
// job is the runner's own child, which a self-update's exec keeps, so nothing keeps it but the runner.
const bgJobKeeperCommand = "bg-job-keeper"

func runBgJobKeeper([]string) int { return 2 }

// bgJobCommand is the process a job runs as: the agent's login shell, running its command.
func bgJobCommand(ctx context.Context, command, jobID, exitPath string) (*exec.Cmd, error) {
	return exec.CommandContext(ctx, agentBash(), "-lc", command), nil
}

// processCreatedAt is zero: a record names its job by a pid that is this process's child, which no other
// process can have (background_job_adopt_unix.go).
func processCreatedAt(int) int64 { return 0 }
