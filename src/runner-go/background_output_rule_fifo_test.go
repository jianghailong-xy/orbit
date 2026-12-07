//go:build linux || darwin

package main

import (
	"os"
	"path/filepath"
	"syscall"
	"testing"
	"time"
)

// A named pipe in the file system is a Unix thing: Windows has none (testMkfifo), so nothing a session writes
// there can be one. The rest of the output rules run everywhere (background_output_rule_test.go).

// A named pipe has no writer to wait for here, and nothing may wait for one: a held read holds the session's stop.
func TestANamedPipeHoldsNeitherATailNorASessionsStop(t *testing.T) {
	mkfifo := func(t *testing.T, path string) string {
		t.Helper()
		mkdirForTest(t, filepath.Dir(path))
		if err := syscall.Mkfifo(path, 0o644); err != nil {
			t.Fatal(err)
		}
		return path
	}
	settle := func() { time.Sleep(200 * time.Millisecond) }
	t.Run("at the name of the engine's file", func(t *testing.T) {
		h := newOutputRuleHost(t)
		fifo := mkfifo(t, h.output())
		bg, events, _ := outputRuleTailer(t, "tailrule")
		handleMessage(engineCallFrame("toolu_bg", "Bash", engineBackgroundBash), events.emit, bg)
		handleMessage(engineResultFrame("toolu_bg", launchReceipt(outputRuleShell, fifo)), events.emit, bg)
		settle()
		stopWithin(t, bg, fifo)
		assertNothingEmittedOf(t, events, outputRuleSecret)
	})
	t.Run("in place of a directory on the way", func(t *testing.T) {
		h := newOutputRuleHost(t)
		if err := os.RemoveAll(h.tasks()); err != nil {
			t.Fatal(err)
		}
		fifo := mkfifo(t, h.tasks())
		bg, events, _ := outputRuleTailer(t, "tailrule")
		handleMessage(engineCallFrame("toolu_bg", "Bash", engineBackgroundBash), events.emit, bg)
		handleMessage(engineResultFrame("toolu_bg", launchReceipt(outputRuleShell, h.output())), events.emit, bg)
		settle()
		stopWithin(t, bg, fifo)
	})
	t.Run("named by a result of any other call", func(t *testing.T) {
		h := newOutputRuleHost(t)
		fifo := mkfifo(t, filepath.Join(h.checkout, outputRuleShell+".output"))
		bg, events, _ := outputRuleTailer(t, "tailrule")
		handleMessage(engineResultFrame("toolu_r", launchReceipt(outputRuleShell, fifo)), events.emit, bg)
		settle()
		stopWithin(t, bg, fifo)
		assertNothingEmittedOf(t, events, outputRuleSecret)
	})
	t.Run("at a job's output", func(t *testing.T) {
		h := newOutputRuleHost(t)
		fifo := mkfifo(t, filepath.Join(h.orbit, "runs", outputRuleSession, "bgj_1.output"))
		bg, events, _ := outputRuleTailer(t, "tailrule")
		bg.startTail("bgj_1", "bgj_1", fifo, false)
		settle()
		stopWithin(t, bg, fifo)
		assertNothingEmittedOf(t, events, outputRuleSecret)
	})
	t.Run("at the engine's transcript", func(t *testing.T) {
		h := newOutputRuleHost(t)
		fifo := mkfifo(t, filepath.Join(h.orbit, "claude-accounts", "slot", "projects", "p", outputRuleSession+".jsonl"))
		bg, _, _ := outputRuleTailer(t, "tailrule")
		bg.startTranscriptWatcher(outputRuleSession, filepath.Join(h.orbit, "claude-accounts", "slot"))
		settle()
		stopWithin(t, bg, fifo)
	})
}
