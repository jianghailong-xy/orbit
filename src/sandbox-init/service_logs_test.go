package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func dirTotalBytes(t *testing.T, dir string) int64 {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var total int64
	for _, e := range ents {
		fi, err := e.Info()
		if err != nil {
			t.Fatal(err)
		}
		total += fi.Size()
	}
	return total
}

func TestServiceLogRingDefaultCapIs64MiB(t *testing.T) {
	if defaultServiceLogCap != 64<<20 {
		t.Fatalf("defaultServiceLogCap = %d, want %d (64 MiB)", defaultServiceLogCap, 64<<20)
	}
}

func TestServiceLogRingRotationEnforcesStrictCap(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "service-logs")
	const maxCap = int64(1024)
	const segCap = int64(128)
	ring, err := openServiceLogRing(dir, maxCap, segCap)
	if err != nil {
		t.Fatal(err)
	}
	defer ring.Close()

	var full strings.Builder
	for i := 0; i < 120; i++ {
		line := fmt.Sprintf("line-%04d-payload-0123456789\n", i)
		full.WriteString(line)
		n, err := ring.Write([]byte(line))
		if err != nil || n != len(line) {
			t.Fatalf("write %d: n=%d err=%v", i, n, err)
		}
		onDisk := dirTotalBytes(t, dir)
		if onDisk > maxCap {
			t.Fatalf("after write %d: on-disk bytes %d exceeded cap %d", i, onDisk, maxCap)
		}
		statBytes, _, _ := ring.stats()
		if statBytes != onDisk {
			t.Fatalf("after write %d: stats bytes %d != on-disk %d", i, statBytes, onDisk)
		}
	}

	all := full.String()
	totalBytes, oldest, end := ring.stats()
	if end != int64(len(all)) {
		t.Fatalf("endOffset = %d, want %d", end, len(all))
	}
	if oldest <= 0 {
		t.Fatalf("expected rotation to advance oldestOffset > 0, got %d", oldest)
	}
	if totalBytes != end-oldest || totalBytes > maxCap {
		t.Fatalf("totalBytes=%d oldest=%d end=%d cap=%d", totalBytes, oldest, end, maxCap)
	}

	// Reading from offset 0 (older than rotated oldestOffset) clamps to oldestOffset and sets Truncated.
	zero := int64(0)
	data, meta, err := ring.Read(serviceLogsRequest{Offset: &zero})
	if err != nil {
		t.Fatal(err)
	}
	if !meta.Truncated || meta.StartOffset != oldest || meta.NextOffset != end || meta.HasMore {
		t.Fatalf("stale offset meta = %+v, want start=%d next=%d truncated=true", meta, oldest, end)
	}
	if string(data) != all[oldest:] {
		t.Fatalf("stale offset data mismatch: got %d bytes, want %d bytes", len(data), len(all[oldest:]))
	}

	// Paginated offset reads reconstruct the exact retained suffix.
	var reassembled strings.Builder
	cursor := oldest
	for {
		c := cursor
		chunk, m, err := ring.Read(serviceLogsRequest{Offset: &c, Limit: 97})
		if err != nil {
			t.Fatal(err)
		}
		if m.Truncated || m.StartOffset != cursor {
			t.Fatalf("paged read at %d: meta=%+v", cursor, m)
		}
		reassembled.Write(chunk)
		cursor = m.NextOffset
		if !m.HasMore {
			break
		}
	}
	if cursor != end || reassembled.String() != all[oldest:] {
		t.Fatalf("paginated read mismatch: cursor=%d end=%d", cursor, end)
	}

	// Reading at or past endOffset returns empty without error.
	past := end + 50
	data, meta, err = ring.Read(serviceLogsRequest{Offset: &past})
	if err != nil {
		t.Fatal(err)
	}
	if len(data) != 0 || meta.StartOffset != end || meta.NextOffset != end || meta.Truncated || meta.HasMore {
		t.Fatalf("past-end read: len=%d meta=%+v", len(data), meta)
	}
}

func TestServiceLogRingTailLinesAndTailBytes(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "service-logs")
	ring, err := openServiceLogRing(dir, 4096, 64)
	if err != nil {
		t.Fatal(err)
	}
	defer ring.Close()

	var lines []string
	for i := 1; i <= 30; i++ {
		line := fmt.Sprintf("entry-%02d\n", i)
		lines = append(lines, line)
		if _, err := ring.Write([]byte(line)); err != nil {
			t.Fatal(err)
		}
	}
	all := strings.Join(lines, "")

	// Tail last 5 lines across multiple 64-byte segments.
	data, meta, err := ring.Read(serviceLogsRequest{Tail: 5})
	if err != nil {
		t.Fatal(err)
	}
	want5 := strings.Join(lines[25:], "")
	if string(data) != want5 {
		t.Fatalf("tail 5 lines: got %q, want %q", string(data), want5)
	}
	if meta.StartOffset != int64(len(all)-len(want5)) || meta.NextOffset != int64(len(all)) || meta.Truncated {
		t.Fatalf("tail 5 meta = %+v", meta)
	}

	// Tail lines more than exist returns all available.
	data, meta, err = ring.Read(serviceLogsRequest{Tail: 100})
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != all || meta.StartOffset != 0 || meta.Truncated {
		t.Fatalf("tail 100: len=%d meta=%+v", len(data), meta)
	}

	// Tail lines when limit caps the window sets Truncated=true.
	data, meta, err = ring.Read(serviceLogsRequest{Tail: 20, Limit: 25})
	if err != nil {
		t.Fatal(err)
	}
	if len(data) != 25 || !meta.Truncated || string(data) != all[len(all)-25:] {
		t.Fatalf("tail limited: got %q meta=%+v", string(data), meta)
	}

	// Tail without trailing newline.
	if _, err := ring.Write([]byte("partial-final")); err != nil {
		t.Fatal(err)
	}
	data, _, err = ring.Read(serviceLogsRequest{Tail: 2})
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != "entry-30\npartial-final" {
		t.Fatalf("tail with partial line: got %q", string(data))
	}

	// TailBytes reads exact trailing byte count and can be followed up by Offset.
	data, meta, err = ring.Read(serviceLogsRequest{TailBytes: 18})
	if err != nil {
		t.Fatal(err)
	}
	fullNow := all + "partial-final"
	if string(data) != fullNow[len(fullNow)-18:] || meta.NextOffset != int64(len(fullNow)) {
		t.Fatalf("tailBytes 18: got %q meta=%+v", string(data), meta)
	}
	if _, err := ring.Write([]byte("-more\n")); err != nil {
		t.Fatal(err)
	}
	next := meta.NextOffset
	follow, followMeta, err := ring.Read(serviceLogsRequest{Offset: &next})
	if err != nil {
		t.Fatal(err)
	}
	if string(follow) != "-more\n" || followMeta.StartOffset != next {
		t.Fatalf("follow-up offset read: got %q meta=%+v", string(follow), followMeta)
	}
}

func TestServiceLogRingReloadAndLargeSingleWrite(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "service-logs")
	ring, err := openServiceLogRing(dir, 512, 64)
	if err != nil {
		t.Fatal(err)
	}
	// Write a single chunk larger than the entire ring cap.
	big := strings.Repeat("0123456789abcdef", 64) // 1024 bytes > 512 cap
	if _, err := ring.Write([]byte(big)); err != nil {
		t.Fatal(err)
	}
	if onDisk := dirTotalBytes(t, dir); onDisk > 512 {
		t.Fatalf("single large write exceeded cap: %d > 512", onDisk)
	}
	_, oldest1, end1 := ring.stats()
	if err := ring.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen from disk and verify offsets & contents survive.
	ring2, err := openServiceLogRing(dir, 512, 64)
	if err != nil {
		t.Fatal(err)
	}
	defer ring2.Close()
	_, oldest2, end2 := ring2.stats()
	if oldest2 != oldest1 || end2 != end1 {
		t.Fatalf("reloaded offsets (%d..%d) != original (%d..%d)", oldest2, end2, oldest1, end1)
	}
	data, _, err := ring2.Read(serviceLogsRequest{Offset: &oldest2})
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != big[oldest2:] {
		t.Fatalf("reloaded data mismatch")
	}
}

func TestServiceLogRingConcurrentReadWrite(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "service-logs")
	ring, err := openServiceLogRing(dir, 2048, 256)
	if err != nil {
		t.Fatal(err)
	}
	defer ring.Close()

	var wg sync.WaitGroup
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				_, _ = ring.Write([]byte(fmt.Sprintf("w%d-line-%03d\n", id, i)))
			}
		}(w)
	}
	for r := 0; r < 4; r++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				if _, _, err := ring.Read(serviceLogsRequest{Tail: 5}); err != nil {
					t.Errorf("concurrent tail read: %v", err)
				}
				z := int64(0)
				if _, _, err := ring.Read(serviceLogsRequest{Offset: &z, Limit: 128}); err != nil {
					t.Errorf("concurrent offset read: %v", err)
				}
			}
		}()
	}
	wg.Wait()
	if onDisk := dirTotalBytes(t, dir); onDisk > 2048 {
		t.Fatalf("concurrent writes exceeded cap: %d > 2048", onDisk)
	}
}
