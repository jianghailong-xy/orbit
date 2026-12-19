//go:build linux || windows

package mountfs

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestMountBounds(t *testing.T) {
	t.Run("32 reservations", func(t *testing.T) {
		d := daemon(t, Config{})
		d.s.lim.entryCap = 5
		d.s.lim.growthCap = 3 * entryBytes
		for i := 0; i < 32; i++ {
			m := d.makeRequest(OpCreate, RequestBody{Name: fmt.Sprint(i), Mode: 0600})
			m.Floor = 1
			d.send(m)
		}
		success := 0
		for i := 0; i < 32; i++ {
			switch e := Errno(d.until(MsgTypeReply).Body.(*ReplyBody).Errno); e {
			case OK:
				success++
			case EDQUOT:
			default:
				t.Fatal(e)
			}
		}
		if success != 3 {
			t.Fatalf("%d creates at a 3-entry growth cap", success)
		}
		st := d.ask(OpStatfs, RequestBody{}, OK).Statfs
		if st.Ffree != 2 || st.Bfree != 0 {
			t.Fatal(st)
		}
	})
	t.Run("metered work", func(t *testing.T) {
		now := time.Now()
		var slept time.Duration
		clk := &clock{now: func() time.Time { return now }, sleep: func(_ context.Context, d time.Duration) error { now = now.Add(d); slept += d; return nil }}
		runner := newRunnerLimits(clk, nil)
		lim := newLimits(clk, runner, 0, nil)
		for _, b := range []*bucket{lim.ops, lim.fsync, lim.walks, lim.prefetch, lim.readBytes, lim.writeBytes, runner.readBytes, runner.writeBytes, runner.walks, lim.sweep} {
			if !b.try(b.burst) || b.try(1) {
				t.Fatal("incorrect burst", b.rate)
			}
			slept = 0
			mustOK(t, b.take(context.Background(), b.rate))
			if slept != time.Second {
				t.Fatal("rate did not delay for work", slept)
			}
		}
	})
	t.Run("shared filesystem floor", func(t *testing.T) {
		runner := NewRunnerLimits(nil)
		space := func() (uint64, uint64, error) { return 20 << 30, floorMinBytes + entryBytes, nil }
		a := daemon(t, Config{Runner: runner, Space: space})
		b := daemon(t, Config{Runner: runner, Space: space})
		a.ask(OpCreate, RequestBody{Name: "a", Mode: 0644}, OK)
		b.ask(OpCreate, RequestBody{Name: "b", Mode: 0644}, ENOSPC)
	})
	t.Run("walk", func(t *testing.T) {
		d := daemon(t, Config{})
		for i := 0; i < 12; i++ {
			put(t, d.s.cfg.Root, fmt.Sprint(i), "x")
		}
		d.s.lim.walks = newBucket(d.s.clk, 100, 13)
		start := time.Now()
		for i := 0; i < 4; i++ {
			d.ask(OpListdir, RequestBody{}, OK)
		}
		if time.Since(start) < 280*time.Millisecond {
			t.Fatal("listings did not wait for the entries they visited")
		}
	})
	t.Run("prefetch", func(t *testing.T) {
		d := daemon(t, Config{})
		put(t, d.s.cfg.Root, "f", "waited")
		g := d.ask(OpLookup, RequestBody{Name: "f"}, OK).Entry.Gen
		d.s.lim.prefetch.debt(prefetchBurst + prefetchPerSecond*10)
		start := time.Now()
		r := d.ask(OpBulkread, RequestBody{Names: []BulkName{{"f", g}, {"f", g}}}, OK)
		if len(r.Bulk) != 2 || string(r.Bulk[0].Data) != "waited" || r.Bulk[1].Outcome != BulkPrefetchEmpty || time.Since(start) > time.Second {
			t.Fatal("waited and prefetch files did not have independent budgets")
		}
	})
	t.Run("fsync", func(t *testing.T) {
		d := daemon(t, Config{})
		d.s.lim.fsync.debt(fsyncBurst + 2)
		start := time.Now()
		// A missing directory still draws from the fsync bucket, but avoids
		// measuring the host filesystem's flush latency.
		d.ask(OpFsyncdir, RequestBody{Path: Path{"missing"}}, ENOENT)
		if time.Since(start) < 90*time.Millisecond {
			t.Fatal("fsync bypassed its bucket")
		}
	})
	t.Run("watch cap", func(t *testing.T) {
		root := t.TempDir()
		put(t, root, "a/f", "x")
		put(t, root, "b/f", "x")
		d := daemon(t, Config{Root: root, Runner: NewRunnerLimits(func() int { return 4 })})
		tree := d.ask(OpTree, RequestBody{}, OK).Tree
		if len(tree) != 3 {
			t.Fatalf("tree includes untracked children: %d", len(tree))
		}
		n, total, limit := d.s.Unwatched()
		if n != 2 || total != 3 || limit != 4 {
			t.Fatal(n, total, limit)
		}
		off := 0
		for _, e := range d.events {
			if b, ok := e.Body.(*TrustBody); ok && !b.On {
				off++
			}
		}
		if off != 2 {
			t.Fatal("missing TRUST off")
		}
		d.ask(OpRead, RequestBody{Path: Path{"a", "f"}, Size: 1}, OK)
	})
	t.Run("ping", func(t *testing.T) {
		d := daemon(t, Config{})
		d.ping()
		start := time.Now()
		d.ping()
		if time.Since(start) < 85*time.Millisecond {
			t.Fatal("PING drained too early")
		}
		for i := 0; i <= MaxWaitingPings; i++ {
			d.send(&Message{Type: MsgTypePing, Body: &PingBody{}})
		}
		if end := d.until(MsgTypeEnd).Body.(*EndBody); !strings.Contains(end.Text, ProtoPingOverflow) {
			t.Fatal(end)
		}
	})
}
