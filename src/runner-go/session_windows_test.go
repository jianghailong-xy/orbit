package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A file another process holds for a moment, as a virus scanner does one just written, is replaced once it is let go.
func TestWriteFileAtomicallyWaitsForAFileAnotherProcessHolds(t *testing.T) {
	defer func(a int, w time.Duration) { fileBusyAttempts, fileBusyWait = a, w }(fileBusyAttempts, fileBusyWait)
	fileBusyAttempts, fileBusyWait = 200, 25*time.Millisecond

	path := filepath.Join(t.TempDir(), "transcript.jsonl")
	if err := os.WriteFile(path, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	h := holdWithoutDeleteSharing(t, path)
	if err := os.Rename(path, path+".moved"); err == nil || !fileBusy(err) {
		t.Fatalf("the held file could be moved (%v), so this test holds nothing", err)
	}
	time.AfterFunc(300*time.Millisecond, func() { _ = windows.CloseHandle(h) })

	if err := writeFileAtomically(path, []byte("new"), 0o644); err != nil {
		t.Fatalf("writeFileAtomically over a file held for a moment: %v", err)
	}
	if got, err := os.ReadFile(path); err != nil || string(got) != "new" {
		t.Fatalf("the file holds %q (%v), want the new bytes", got, err)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(path), ".*.tmp")); len(left) != 0 {
		t.Fatalf("temporary files left behind: %v", left)
	}
}
