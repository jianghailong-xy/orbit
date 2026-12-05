//go:build linux

package mountfs

import (
	"context"
	"fmt"
	"golang.org/x/sys/unix"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestMountChangeStream(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root, Excludes: []string{"excluded"}, Locals: []string{"local"}})
	d.ask(OpTree, RequestBody{}, OK)
	put(t, root, "a/b/c/f", "one")
	put(t, root, "excluded/file", "x")
	put(t, root, "local/file", "x")
	put(t, root, ".git/config", "x")
	d.ping()
	current := changes(d.events)
	for _, name := range []string{"a", "a/b", "a/b/c", "a/b/c/f"} {
		if current[name].Kind != EntryServed {
			t.Fatalf("missing nested create %s", name)
		}
	}
	for name := range current {
		if strings.HasPrefix(name, ".git") || strings.HasPrefix(name, "excluded") || strings.HasPrefix(name, "local") {
			t.Fatalf("hidden change %q", name)
		}
	}
	if it := current["a/b/c/f"]; !it.MayChanged || it.Gen.Settled {
		t.Fatalf("first contents mark %+v", it)
	}
	d.events = nil
	put(t, root, "a/b/c/f", "two")
	put(t, root, "a/b/c/f", "new")
	d.ping()
	if !changes(d.events)["a/b/c/f"].MayChanged {
		t.Fatal("missing second contents change")
	}
	if b := d.ask(OpRead, RequestBody{Path: Path{"a", "b", "c", "f"}, Size: 32}, OK); string(b.Data) != "new" {
		t.Fatal("old bytes remained")
	}
	deadline := time.Now().Add(3 * time.Second)
	for !changes(d.events)["a/b/c/f"].Gen.Settled {
		if time.Now().After(deadline) {
			t.Fatal("generation never settled")
		}
		d.ping()
	}
	d.events = nil
	mustOK(t, os.Chmod(filepath.Join(root, "a/b/c/f"), 0600))
	d.ping()
	if it := changes(d.events)["a/b/c/f"]; it.MayChanged || it.Attrs.Mode&0777 != 0600 {
		t.Fatal("attribute mark", it)
	}
	d.events = nil
	mustOK(t, os.Rename(filepath.Join(root, "a/b/c/f"), filepath.Join(root, "a/b/c/g")))
	d.ping()
	c := changes(d.events)
	if c["a/b/c/f"].Kind != changeGone || !c["a/b/c/g"].MayChanged {
		t.Fatal("rename not delivered", c)
	}
	d.events = nil
	mustOK(t, os.Remove(filepath.Join(root, "a/b/c/g")))
	d.ping()
	if changes(d.events)["a/b/c/g"].Kind != changeGone {
		t.Fatal("delete missing")
	}
	mkdir(t, root, "repo/objects")
	put(t, root, "repo/HEAD", "head")
	d.ping()
	d.events = nil
	mkdir(t, root, "repo/refs")
	d.ping()
	if changes(d.events)["repo"].Kind != changeGone {
		t.Fatal("new bare repo still visible")
	}
	mustOK(t, os.Remove(filepath.Join(root, "repo/refs")))
	d.events = nil
	d.ping()
	if changes(d.events)["repo/HEAD"].Kind != EntryServed {
		t.Fatal("former bare repo did not return")
	}
	d.events = nil
	d.s.applyEvents([]fsEvent{{flags: evOverflow}})
	d.s.kick()
	for {
		m := d.until(MsgTypeTrust)
		if b := m.Body.(*TrustBody); len(b.Path) == 0 {
			if b.On {
				t.Fatal("rescan trusted before walking")
			}
			break
		}
	}
	if b := d.until(MsgTypeTrust).Body.(*TrustBody); !b.On || len(b.Path) != 0 {
		t.Fatal("rescan did not restore trust")
	}
	seq := d.seq
	d.events = nil
	put(t, root, "last", "replayed")
	d.ping()
	lastSeq := d.seq
	d.cut()
	d.events = nil
	mustOK(t, d.attach(seq, true))
	if d.seq != lastSeq || changes(d.events)["last"].Kind != EntryServed {
		t.Fatal("change log did not resume")
	}
	// Deterministically prune the log, as if its byte cap had been reached.
	d.cut()
	d.s.mu.Lock()
	d.s.log = nil
	d.s.logBytes = 0
	d.s.logItems = 0
	d.s.mu.Unlock()
	d.events = nil
	mustOK(t, d.attach(0, true))
	until := time.Now().Add(3 * time.Second)
	for {
		d.ping()
		restored := false
		for _, m := range d.events {
			if b, ok := m.Body.(*TrustBody); ok && b.On && len(b.Path) == 0 {
				restored = true
			}
		}
		if restored {
			break
		}
		if time.Now().After(until) {
			t.Fatal("past log, trust never restored")
		}
	}
	if changes(d.events)["last"].Kind != EntryServed || changes(d.events)["repo/HEAD"].Kind != EntryServed {
		t.Fatal("past log, tree was not walked")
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
		got := changes(d.events)
		if got["shared"].MayChanged && got["mapped"].MayChanged {
			break
		}
		if time.Since(start) > time.Second {
			t.Fatalf("sweep missed a change: %v", got)
		}
	}
}
func TestMountBound(t *testing.T) {
	root := t.TempDir()
	d := daemon(t, Config{Root: root})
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
	time.Sleep(15 * time.Millisecond)
	d.ping()
	time.Sleep(15 * time.Millisecond)
	if time.Since(start) > 2*time.Second || changes(d.events)["busy"].Kind != EntryServed {
		t.Fatal("PONG exceeded freshness bound or overtook change")
	}
	for i := 0; i < 10000; i++ {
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
