//go:build windows

package main

import (
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// A segment another process holds without sharing when it is read back, as a virus scanner does a file just written,
// is waited for: its events are read once it is let go of, and none is counted lost.
func TestTheSpoolWaitsForASegmentAnotherProcessHolds(t *testing.T) {
	defer func(w time.Duration) { fileBusyWait = w }(fileBusyWait)
	fileBusyWait = 10 * time.Millisecond
	logs := &linkTestLog{}
	q := newLinkSpool(t.TempDir(), logs.log).queue("session-w")
	for _, ev := range linkSpoolTestEvents(1, 3) {
		if err := q.append(ev); err != nil {
			t.Fatal(err)
		}
	}
	if err := q.finish(false); err != nil {
		t.Fatal(err)
	}
	name, err := windows.UTF16PtrFromString(q.segs[0].path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ, 0, nil, windows.OPEN_EXISTING, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	time.AfterFunc(200*time.Millisecond, func() { windows.CloseHandle(h) })
	if read := linkSpoolReadAll(q); len(read) != 3 || q.sp.lost.Load() != 0 {
		t.Errorf("a held segment of 3 events read back as %v, with %d lost: %q", read, q.sp.lost.Load(), logs.all())
	}
}
