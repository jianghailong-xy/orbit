package main

import (
	"errors"
	"testing"
)

func TestWorktreeReclaimRelayWaitsForCleanStart(t *testing.T) {
	executed := false
	var ops countedOps
	relay := newWorktreeReclaimRelay(
		func() bool { return false },
		func(WorktreeReclaimCommand) WorktreeReclaimResult { executed = true; return WorktreeReclaimResult{} },
		func(WorktreeReclaimResult) error { return nil },
	)
	relay.start(&WorktreeReclaimCommand{OperationID: "op-not-ready"}, &ops)
	if executed || ops.inFlight() != 0 {
		t.Fatal("an unarmed runner accepted a reclaim")
	}
}

func TestWorktreeReclaimRelayRunsOnceAndRetriesOnlyTheResult(t *testing.T) {
	executions := make(chan WorktreeReclaimCommand, 1)
	allowExecution := make(chan struct{})
	reports := make(chan WorktreeReclaimResult, 2)
	var ops countedOps
	execute := func(cmd WorktreeReclaimCommand) WorktreeReclaimResult {
		executions <- cmd
		<-allowExecution
		return WorktreeReclaimResult{Status: "done", Reclaimed: []string{}, Skipped: []WorktreeReclaimSkip{}}
	}
	reportFailures := 1
	relay := newWorktreeReclaimRelay(
		func() bool { return true },
		execute,
		func(result WorktreeReclaimResult) error {
			reports <- result
			if reportFailures > 0 {
				reportFailures--
				return errors.New("lost result")
			}
			return nil
		},
	)
	cmd := &WorktreeReclaimCommand{OperationID: "op-redelivered", IncludeIdle: true}
	relay.start(cmd, &ops)
	<-executions
	relay.start(cmd, &ops)
	close(allowExecution)
	<-reports
	ops.Wait()

	relay.start(cmd, &ops)
	<-reports
	ops.Wait()
	relay.start(cmd, &ops)
	ops.Wait()

	select {
	case <-executions:
		t.Fatal("the operation executed more than once in this runner process")
	default:
	}
	if len(reports) != 0 {
		t.Fatal("an acknowledged result kept being reported")
	}
}
