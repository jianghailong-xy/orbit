package main

import (
	"encoding/json"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
)

type worktreeReclaimAnswer struct {
	OperationID string                 `json:"operationId"`
	Status      string                 `json:"status"`
	IncludeIdle bool                   `json:"includeIdle"`
	RequestedAt string                 `json:"requestedAt"`
	Result      *WorktreeReclaimResult `json:"result,omitempty"`
}

var (
	worktreeReclaimWaitInterval = 2 * time.Second
	worktreeReclaimWaitLimit    = 31 * time.Minute
)

func runnerWorktreeReclaim(t *Transport, ctx cliOrchestrationContext, runnerID string, includeIdle, wait bool) (json.RawMessage, error) {
	raw, err := t.requestWorktreeReclaim(ctx.sessionID, ctx.token, runnerID, includeIdle)
	if err != nil || !wait {
		return raw, err
	}
	deadline := time.Now().Add(worktreeReclaimWaitLimit)
	for {
		var answer worktreeReclaimAnswer
		if err := json.Unmarshal(raw, &answer); err != nil {
			return raw, fmt.Errorf("read the worktree reclaim answer: %w", err)
		}
		switch answer.Status {
		case "done":
			return raw, nil
		case "failed":
			if answer.Result != nil && answer.Result.Error != "" {
				return raw, fmt.Errorf("the runner reports the worktree reclaim failed: %s", answer.Result.Error)
			}
			return raw, fmt.Errorf("the runner reports the worktree reclaim failed")
		}
		if answer.OperationID == "" {
			return raw, fmt.Errorf("the worktree reclaim answer names no operation")
		}
		if time.Now().After(deadline) {
			return raw, fmt.Errorf("no outcome from the runner after %s; operation %s is still %s", worktreeReclaimWaitLimit, answer.OperationID, answer.Status)
		}
		time.Sleep(worktreeReclaimWaitInterval)
		raw, err = t.worktreeReclaimState(ctx.sessionID, ctx.token, runnerID, answer.OperationID)
		if err != nil {
			return raw, fmt.Errorf("read the worktree reclaim status: %w", err)
		}
	}
}

func cliRunnerWorktreeReclaim(args []string, out io.Writer, ctx cliOrchestrationContext) error {
	fs := newCLIFlagSet("orbit runner worktree-reclaim")
	runnerID := fs.String("runner-id", "", "runner whose checkouts to reclaim")
	includeIdle := fs.Bool("include-idle", false, "also reclaim clean, fully pushed idle resumable checkouts")
	wait := fs.Bool("wait", false, "wait until the runner reports the outcome")
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	id := strings.TrimSpace(*runnerID)
	if id == "" {
		return fmt.Errorf("--runner-id is required; 'orbit runner list' shows the ids")
	}
	t, err := cliSessionTransport(ctx)
	if err != nil {
		return err
	}
	raw, waitErr := runnerWorktreeReclaim(t, ctx, id, *includeIdle, *wait)
	if len(raw) > 0 {
		if *jsonOut {
			err = writeCLIRawJSON(out, raw, true)
		} else {
			err = writeWorktreeReclaimSummary(out, raw)
		}
		if err != nil {
			return err
		}
	}
	return waitErr
}

func writeWorktreeReclaimSummary(out io.Writer, raw json.RawMessage) error {
	var answer worktreeReclaimAnswer
	if err := json.Unmarshal(raw, &answer); err != nil {
		return fmt.Errorf("read the worktree reclaim answer: %w", err)
	}
	if answer.Result == nil {
		_, err := fmt.Fprintf(out, "Worktree reclaim %s is %s (includeIdle=%t, requested %s).\n", answer.OperationID, answer.Status, answer.IncludeIdle, answer.RequestedAt)
		return err
	}
	result := answer.Result
	if _, err := fmt.Fprintf(out, "Reclaimed %d checkout(s): %s\n", result.ReclaimedCount, strings.Join(result.Reclaimed, ", ")); err != nil {
		return err
	}
	if result.ReclaimedCount == 0 {
		if _, err := fmt.Fprintln(out, "No checkouts were reclaimed."); err != nil {
			return err
		}
	}
	for _, skip := range result.Skipped {
		line := skip.ID + ": " + skip.Reason
		if skip.Detail != "" {
			line += " — " + skip.Detail
		}
		if _, err := fmt.Fprintln(out, line); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(out, "Skipped %d checkout(s).\n", result.SkippedCount); err != nil {
		return err
	}
	if _, err := fmt.Fprintf(out, "Free bytes: %s before, %s after. Queued for asynchronous deletion: %d bytes.\n",
		worktreeReclaimByteText(result.FreeBytesBefore), worktreeReclaimByteText(result.FreeBytesAfter), result.QueuedBytes); err != nil {
		return err
	}
	if result.Error != "" {
		_, err := fmt.Fprintln(out, "Error:", result.Error)
		return err
	}
	return nil
}

func worktreeReclaimByteText(bytes *uint64) string {
	if bytes == nil {
		return "unknown"
	}
	return strconv.FormatUint(*bytes, 10)
}
