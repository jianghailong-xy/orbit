//go:build linux || windows

package mountfs

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMountWriteBehindOrderedMutationsAndDrain(t *testing.T) {
	d := daemon(t, Config{})
	d.s.PeerFeatures([]string{FeatureMkdirGeneration, FeatureWriteBehind})
	// PeerFeatures sends DRAIN(0) to enable write-behind on the daemon.
	if en := d.until(MsgTypeDrain); en.ID != 0 {
		t.Fatalf("expected enable DRAIN id 0, got %d", en.ID)
	}

	// Pipeline MKDIR -> CREATE -> WRITE -> RENAME without waiting for any reply in between.
	// Strict FIFO ordering on the runner guarantees every step succeeds.
	cursor := d.s.RefusalCursor()
	m1 := d.makeRequest(OpMkdir, RequestBody{Name: "sub", Mode: 0o755})
	m2 := d.makeRequest(OpCreate, RequestBody{Parent: Path{"sub"}, Name: "a.txt", Mode: 0o644, Exclusive: true})
	m3 := d.makeRequest(OpWrite, RequestBody{Path: Path{"sub", "a.txt"}, Offset: 0, Data: []byte("hello world")})
	m4 := d.makeRequest(OpRename, RequestBody{Parent: Path{"sub"}, Name: "a.txt", ToParent: Path{"sub"}, ToName: "b.txt"})
	// Also pipeline a runner-refused mutation (.claude/settings.json is denied).
	m5 := d.makeRequest(OpCreate, RequestBody{Name: ".claude", Mode: 0o644, Exclusive: true})
	for _, m := range []*Message{m1, m2, m3, m4, m5} {
		m.Floor = m1.ID
		d.send(m)
	}
	for i, want := range []Errno{OK, OK, OK, OK, EACCES} {
		r := d.until(MsgTypeReply)
		if Errno(r.Body.(*ReplyBody).Errno) != want {
			t.Fatalf("reply %d: got errno %d, want %d", i, r.Body.(*ReplyBody).Errno, want)
		}
	}

	// Drain waits for daemon ack and returns the refusal recorded since cursor.
	resCh := make(chan DrainResult, 1)
	go func() { resCh <- d.s.Drain(context.Background(), cursor) }()
	dr := d.until(MsgTypeDrain)
	if dr.ID == 0 {
		t.Fatal("drain request had id 0")
	}
	d.send(&Message{Type: MsgTypeDrain, ID: dr.ID, Floor: m5.ID + 1, Body: &struct{}{}})
	res := <-resCh
	if !res.Drained {
		t.Fatal("expected Drained=true")
	}
	if len(res.Refused) != 1 || res.Refused[0].Path != ".claude" || res.Refused[0].Errno != uint32(EACCES) {
		t.Fatalf("unexpected refusals: %+v", res.Refused)
	}
	notes := FormatDrainNotes(res)
	if len(notes) != 1 || !strings.Contains(notes[0], "1 change to the worktree was refused: .claude (permission denied)") {
		t.Fatalf("unexpected notes: %q", notes)
	}

	got, err := os.ReadFile(filepath.Join(d.s.cfg.Root, "sub", "b.txt"))
	mustOK(t, err)
	if string(got) != "hello world" {
		t.Fatalf("file content = %q", got)
	}
}

func TestMountWriteBehindDrainSurvivesReattachAndFiltersUnapplied(t *testing.T) {
	d := daemon(t, Config{})
	d.s.PeerFeatures([]string{FeatureWriteBehind})
	_ = d.until(MsgTypeDrain) // enable DRAIN(0)

	// Apply m1 (OK) and m2 (EACCES) on runner, leave m3 unreceived, and simulate non-dispatched ID=0.
	m1 := d.makeRequest(OpCreate, RequestBody{Name: "applied.txt", Mode: 0o644})
	m2 := d.makeRequest(OpCreate, RequestBody{Name: ".claude", Mode: 0o644})
	m1.Floor = m1.ID
	m2.Floor = m1.ID
	d.send(m1)
	d.send(m2)
	_ = d.until(MsgTypeReply)
	_ = d.until(MsgTypeReply)

	// Start a Drain, cut the stream before replying, reattach, and confirm DRAIN is re-sent.
	resCh := make(chan DrainResult, 1)
	go func() { resCh <- d.s.Drain(context.Background(), 0) }()
	dr1 := d.until(MsgTypeDrain)
	d.cut()
	mustOK(t, d.attach(d.seq, true))
	// After reattach, runner sends DRAIN(0) to re-confirm write-behind, then re-sends pending DRAIN(dr1.ID).
	if m := d.until(MsgTypeDrain); m.ID != 0 {
		t.Fatalf("expected DRAIN(0) after reattach, got %d", m.ID)
	}
	dr2 := d.until(MsgTypeDrain)
	if dr2.ID != dr1.ID {
		t.Fatalf("re-sent drain id %d, want %d", dr2.ID, dr1.ID)
	}
	d.send(&Message{Type: MsgTypeDrain, ID: dr2.ID, Floor: m1.ID, Body: &struct{}{}})
	select {
	case res := <-resCh:
		if !res.Drained {
			t.Fatal("expected Drained=true after reattach")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Drain timed out after reattach")
	}

	// FilterUnapplied excludes m1 (applied) and m2 (already refused), keeping truly unapplied paths.
	lost := d.s.FilterUnapplied([]UnappliedEntry{
		{ID: m1.ID, Path: "applied.txt"},
		{ID: m2.ID, Path: ".claude"},
		{ID: m2.ID + 1, Path: "sent-never-arrived.txt"},
		{ID: 0, Path: "queued-never-sent.txt"},
		{ID: 0, Path: "queued-never-sent.txt"}, // duplicate deduplicated
	})
	if len(lost) != 2 || lost[0] != "sent-never-arrived.txt" || lost[1] != "queued-never-sent.txt" {
		t.Fatalf("FilterUnapplied = %v", lost)
	}
}

func TestMountWriteBehindWindowGrown(t *testing.T) {
	d := daemon(t, Config{})
	d.s.PeerFeatures([]string{FeatureWriteBehind})
	_ = d.until(MsgTypeDrain)

	// Hold floor at 1 and send 200 creates (> baseline 128, < WriteBehindIDWindow 2048).
	for i := 0; i < 200; i++ {
		m := d.makeRequest(OpCreate, RequestBody{Name: filepath.Base("f" + string(rune('a'+i%26)) + "_" + strings.Repeat("x", i%5+1) + "_" + string(rune('0'+i/100)) + string(rune('0'+(i/10)%10)) + string(rune('0'+i%10))), Mode: 0o644})
		m.Floor = 1
		d.send(m)
	}
	for i := 0; i < 200; i++ {
		r := d.until(MsgTypeReply)
		if r.Body.(*ReplyBody).Errno != 0 {
			t.Fatalf("create %d failed with errno %d", i, r.Body.(*ReplyBody).Errno)
		}
	}
}
