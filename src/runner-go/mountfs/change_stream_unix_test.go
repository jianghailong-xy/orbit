//go:build linux

package mountfs

import (
	"context"
	"fmt"
	"golang.org/x/sys/unix"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// A sweep blocked acquiring the view has no watcher changes to publish for this PING.
func TestCleanDrainDuringBlockedSweep(t *testing.T) {
	d := daemon(t, Config{Root: t.TempDir()})
	d.ask(OpTree, RequestBody{}, OK)
	d.ping()
	d.s.viewMu.Lock()
	defer d.s.viewMu.Unlock()
	d.s.startScan(false)
	d.s.kick()
	deadline := time.Now().Add(time.Second)
	for {
		d.s.mu.Lock()
		started := d.s.scan != nil && len(d.s.scan.queue) == 0
		d.s.mu.Unlock()
		if started {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("sweep did not start")
		}
		time.Sleep(time.Millisecond)
	}
	before := d.s.Stats().PongCount
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 43}})
	deadline = time.Now().Add(750 * time.Millisecond)
	for d.s.Stats().PongCount == before {
		if time.Now().After(deadline) {
			t.Fatal("PONG waited for the sweep's disk pass")
		}
		time.Sleep(time.Millisecond)
	}
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 43 {
		t.Fatal("unexpected PONG")
	}
}

// An optional walk yields at an entry boundary when a dirty refresh needs the view.
func TestDirtyDrainDuringHeldWalkStep(t *testing.T) {
	root := t.TempDir()
	put(t, root, "seed", "old")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.ping()
	d.events = nil

	started := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	var entered atomic.Bool
	d.s.testWalkEntry = func() {
		if !entered.CompareAndSwap(false, true) {
			return
		}
		close(started)
		for d.s.refreshWaiting.Load() == 0 {
			select {
			case <-release:
				return
			default:
				time.Sleep(time.Millisecond)
			}
		}
	}
	d.s.startScan(false)
	d.s.kick()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("walk step did not start")
	}
	time.Sleep(2 * time.Second)

	d.s.mu.Lock()
	d.s.dirty["seed"] = evSeen
	d.s.mu.Unlock()
	before := d.s.Stats().PongCount
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 43}})
	deadline := time.Now().Add(750 * time.Millisecond)
	for d.s.Stats().PongCount == before {
		if time.Now().After(deadline) {
			t.Fatal("PONG waited for the held walk step instead of refreshing the dirty key")
		}
		time.Sleep(time.Millisecond)
	}
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 43 {
		t.Fatal("unexpected PONG")
	}
	change, ok := changes(d.events)["seed"]
	if !ok || change.Kind != EntryServed {
		t.Fatalf("PONG did not follow the dirty key's refresh: %v", d.events)
	}
}

func TestWriteReplyUnderChangedView(t *testing.T) {
	for _, bulk := range []bool{false, true} {
		t.Run(fmt.Sprintf("bulk=%v", bulk), func(t *testing.T) {
			root := t.TempDir()
			d := daemon(t, Config{Root: root})
			path := Path{"file"}
			op := uint16(OpWrite)
			req := RequestBody{Path: path, Data: []byte("daemon")}
			if bulk {
				op = OpBulkwrite
				req = RequestBody{Puts: []BulkPut{{Name: "file", Mode: 0600, Data: req.Data}}}
				d.s.PeerFeatures([]string{FeatureWriteBehind})
			} else {
				req.ID = d.ask(OpCreate, RequestBody{Name: "file", Mode: 0600}, OK).Gen.ID
			}
			d.ask(OpTree, RequestBody{}, OK)
			func() {
				d.s.viewMu.Lock()
				defer d.s.viewMu.Unlock()
				d.send(d.makeRequest(op, req))
				deadline := time.Now().Add(2 * time.Second)
				for d.s.viewWaiting.Load() == 0 {
					if time.Now().After(deadline) {
						t.Fatal("write never reached the final view lock")
					}
					time.Sleep(time.Millisecond)
				}
				data, err := os.ReadFile(filepath.Join(root, "file"))
				if err != nil || string(data) != "daemon" {
					t.Fatalf("disk write did not precede the view lock: %q, %v", data, err)
				}
				put(t, root, "file", "runner-side change")
				dir, e := d.s.root.walk(nil)
				if e != OK {
					t.Fatal(e)
				}
				defer dir.close()
				b := &batch{s: d.s}
				budget := d.s.tune.inline
				d.s.refresh(dir, "", path, evContents, b, &budget)
				b.flush()
			}()
			r := d.until(MsgTypeReply).Body.(*ReplyBody)
			gen := r.GenAfter
			if bulk {
				if len(r.Results) != 1 || r.Results[0].Gen == nil {
					t.Fatalf("unexpected batch reply: %+v", r)
				}
				gen = *r.Results[0].Gen
			}
			change := changes(d.events)["file"]
			if gen.Size != uint64(len("runner-side change")) || !sameGen(gen, change.Gen) {
				t.Fatalf("reply generation %+v after CHANGE %+v", gen, change.Gen)
			}
		})
	}
}

func TestMountSweep(t *testing.T) {
	if sweepEvery != 120*time.Second {
		t.Fatal(sweepEvery)
	}
	root := t.TempDir()
	other := filepath.Join(t.TempDir(), "outside")
	put(t, root, "shared", "old")
	mustOK(t, os.Link(filepath.Join(root, "shared"), other))
	put(t, root, "mapped", "old")
	f, err := os.OpenFile(filepath.Join(root, "mapped"), os.O_RDWR, 0)
	mustOK(t, err)
	defer f.Close()
	mem, err := unix.Mmap(int(f.Fd()), 0, 3, unix.PROT_READ|unix.PROT_WRITE, unix.MAP_SHARED)
	mustOK(t, err)
	defer unix.Munmap(mem)
	d := daemon(t, Config{Root: root, tune: tuning{sweepEvery: 400 * time.Millisecond}})
	d.ask(OpTree, RequestBody{}, OK)
	d.ping()
	time.Sleep(2 * settleW)
	d.ping()
	d.events = nil
	mustOK(t, os.WriteFile(other, []byte("new bytes"), 0644))
	copy(mem, "new")
	mustOK(t, unix.Msync(mem, unix.MS_SYNC))
	start := time.Now()
	for {
		d.ping()
		if d.contentMark("shared").MayChanged && d.contentMark("mapped").MayChanged {
			break
		}
		if time.Since(start) > time.Second {
			t.Fatalf("sweep missed a change: %v", changes(d.events))
		}
	}
}
func TestMountBound(t *testing.T) {
	root := t.TempDir()
	d := daemonOnLink(t, Config{Root: root}, 5*time.Millisecond)
	d.ask(OpTree, RequestBody{}, OK)
	put(t, root, "busy", "x")
	stop := make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		p := filepath.Join(root, "busy")
		f, err := os.OpenFile(p, os.O_WRONLY, 0)
		if err != nil {
			return
		}
		defer f.Close()
		for {
			select {
			case <-stop:
				return
			default:
				f.WriteAt([]byte("y"), 0)
			}
		}
	}()
	defer func() { close(stop); <-finished }()
	start := time.Now()
	d.ping()
	if time.Since(start) > 2*time.Second || changes(d.events)["busy"].Kind != EntryServed {
		t.Fatal("PONG exceeded freshness bound or overtook change")
	}
	// Creating the burst can outlast the relay's idle timeout on slow disks.
	// Keep exchanging traffic like a live daemon, without a drain before READ.
	lastPing := time.Now()
	for i := 0; i < 10000; i++ {
		if time.Since(lastPing) >= time.Second {
			d.ping()
			lastPing = time.Now()
		}
		put(t, root, fmt.Sprint(i), "test")
	}
	start = time.Now()
	d.ask(OpRead, RequestBody{Path: Path{"9999"}, Size: 4}, OK)
	if time.Since(start) > 2*time.Second {
		t.Fatal("waited read held by burst")
	}
}
func TestMountModeAndBarrier(t *testing.T) {
	var refused atomic.Bool
	d := daemon(t, Config{Refuses: refused.Load})
	d.ask(OpTree, RequestBody{}, OK)
	for _, off := range []bool{true, false, true, false} {
		refused.Store(off)
		want := OK
		if off {
			want = EROFS
		}
		d.ask(OpCreate, RequestBody{Name: "file", Mode: 0600}, want)
		found := false
		for _, m := range d.events {
			if b, ok := m.Body.(*ModeBody); ok && b.Refused == off {
				found = true
			}
		}
		if !found {
			t.Fatal("missing MODE")
		}
		d.events = nil
	}
	put(t, d.s.cfg.Root, "pre-command", "value")
	result := make(chan bool, 1)
	go func() { result <- d.s.Barrier(context.Background()) }()
	m := d.until(MsgTypeBarrier)
	if changes(d.events)["pre-command"].Kind != EntryServed {
		t.Fatal("barrier overtook change")
	}
	d.send(m)
	if !<-result {
		t.Fatal("barrier not confirmed")
	}
	start := time.Now()
	if d.s.Barrier(context.Background()) || time.Since(start) < 2900*time.Millisecond || time.Since(start) > 3500*time.Millisecond {
		t.Fatal("3 second barrier deadline")
	}
}
