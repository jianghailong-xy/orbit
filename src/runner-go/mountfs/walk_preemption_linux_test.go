//go:build linux

package mountfs

import (
	"fmt"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestInterruptedScanExpansionPreservesChanges(t *testing.T) {
	root := t.TempDir()
	put(t, root, "a-file", "a")
	put(t, root, "new/child", "child")
	put(t, root, "z-file", "z")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.ping()
	d.events = nil

	d.s.mu.Lock()
	d.s.dropLocked("new")
	rootState := d.s.dirs[""]
	delete(rootState.children, "new")
	rootState.children["ghost"] = 1
	rootState.children["z-file"] ^= 0xff
	d.s.mu.Unlock()

	started := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	var calls atomic.Int32
	var entered atomic.Bool
	d.s.testWalkEntry = func() {
		if calls.Add(1) != 4 || !entered.CompareAndSwap(false, true) {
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
	d.s.startScan(true)
	d.s.kick()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("expansion did not reach its first entry")
	}

	d.s.mu.Lock()
	d.s.dirty["a-file"] = evSeen
	d.s.mu.Unlock()
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 43}})
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 43 {
		t.Fatal("unexpected PONG")
	}
	newUntrusted := false
	for _, m := range d.events {
		if b, ok := m.Body.(*TrustBody); ok && keyOf(b.Path) == "new" && !b.On {
			newUntrusted = true
		}
	}

	deadline := time.Now().Add(5 * time.Second)
	for {
		d.s.mu.Lock()
		done := d.s.scan == nil
		d.s.mu.Unlock()
		if done {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("interrupted rescan did not finish")
		}
		d.ping()
	}
	d.ping()
	rootOn := false
	beforeTrustOn := map[string]ChangeItem{}
	for _, m := range d.events {
		if b, ok := m.Body.(*TrustBody); ok && len(b.Path) == 0 && b.On {
			rootOn = true
		}
		if rootOn {
			continue
		}
		if b, ok := m.Body.(*ChangeBody); ok {
			for _, item := range b.Changes {
				beforeTrustOn[keyOf(item.Path)] = item
			}
		}
	}
	if !rootOn {
		t.Fatal("rescan did not restore root trust")
	}
	if ghost, ok := beforeTrustOn["ghost"]; !ok || ghost.Kind != changeGone {
		t.Fatalf("interrupted rescan lost the deletion before TRUST on: %+v", beforeTrustOn)
	}
	if z, ok := beforeTrustOn["z-file"]; !ok || z.Kind != EntryServed {
		t.Fatalf("interrupted rescan lost a later change before TRUST on: %+v", beforeTrustOn)
	}
	if !newUntrusted {
		t.Fatal("served directory was neither expanded nor marked untrusted before PONG")
	}
}

func TestRescanDiscardsSavedSweepRead(t *testing.T) {
	root := t.TempDir()
	outside := t.TempDir()
	for i := range 30 {
		name := fmt.Sprintf("f%02d", i)
		put(t, root, name, "old")
		mustOK(t, os.Link(filepath.Join(root, name), filepath.Join(outside, name)))
	}
	put(t, root, "seed", "old")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.pingUntil(func() bool {
		d.s.mu.Lock()
		defer d.s.mu.Unlock()
		return len(d.s.settleDue) == 0
	})
	d.events = nil

	started := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	var calls atomic.Int32
	var entered atomic.Bool
	d.s.testWalkEntry = func() {
		if calls.Add(1) != 30 || !entered.CompareAndSwap(false, true) {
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
		t.Fatal("sweep did not reach its saved-read boundary")
	}

	for i := range 30 {
		name := fmt.Sprintf("f%02d", i)
		mustOK(t, os.WriteFile(filepath.Join(outside, name), []byte("new-contents"), 0644))
	}
	d.s.mu.Lock()
	d.s.wantRescan = true
	d.s.dirty["seed"] = evSeen
	d.s.mu.Unlock()
	d.s.kick()
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 43}})
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 43 {
		t.Fatal("unexpected PONG")
	}

	deadline := time.Now().Add(5 * time.Second)
	for {
		trusted := false
		for _, m := range d.events {
			if b, ok := m.Body.(*TrustBody); ok && len(b.Path) == 0 && b.On {
				trusted = true
			}
		}
		if trusted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("rescan did not restore root trust")
		}
		d.ping()
	}
	got := changes(d.events)
	missing := 0
	for i := range 30 {
		name := fmt.Sprintf("f%02d", i)
		if item, ok := got[name]; !ok || item.Kind != EntryServed || item.Gen.Size != uint64(len("new-contents")) {
			missing++
		}
	}
	if missing != 0 {
		t.Fatalf("rescan trusted the root again with %d of 30 changed files never sent", missing)
	}
}

func TestRescanAfterCommitPreservesSweepDifferences(t *testing.T) {
	root := t.TempDir()
	for _, prefix := range []string{"f", "z"} {
		for i := range 30 {
			put(t, root, fmt.Sprintf("%s%02d", prefix, i), "contents")
		}
	}
	put(t, root, "new/inner", "inner")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.pingUntil(func() bool {
		d.s.mu.Lock()
		defer d.s.mu.Unlock()
		return len(d.s.settleDue) == 0
	})

	d.s.viewMu.Lock()
	d.s.mu.Lock()
	d.s.dropLocked("new")
	rootState := d.s.dirs[""]
	delete(rootState.children, "new")
	for _, prefix := range []string{"f", "z"} {
		for i := range 30 {
			rootState.children[fmt.Sprintf("%s%02d", prefix, i)] ^= 0xff
		}
	}
	rootState.children["ghost"] = 1
	d.s.mu.Unlock()
	d.s.viewMu.Unlock()
	d.events = nil

	started := make(chan struct{})
	release := make(chan struct{})
	defer close(release)
	var calls atomic.Int32
	var entered atomic.Bool
	d.s.testWalkEntry = func() {
		if calls.Add(1) != 62 || !entered.CompareAndSwap(false, true) {
			return
		}
		close(started)
		<-release
	}
	beforeGen := d.s.rescanGen.Load()
	d.s.startScan(false)
	d.s.kick()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("sweep did not reach the new directory")
	}

	d.s.mu.Lock()
	d.s.wantRescan = true
	d.s.mu.Unlock()
	d.s.kick()
	d.send(&Message{Type: MsgTypePing, Body: &PingBody{Clock: 43}})
	if d.until(MsgTypePong).Body.(*PingBody).Clock != 43 {
		t.Fatal("unexpected PONG")
	}
	if d.s.rescanGen.Load() == beforeGen {
		t.Fatal("PING drain did not start the requested rescan")
	}
	release <- struct{}{}

	deadline := time.Now().Add(5 * time.Second)
	for {
		trusted := false
		for _, m := range d.events {
			if b, ok := m.Body.(*TrustBody); ok && len(b.Path) == 0 && b.On {
				trusted = true
			}
		}
		if trusted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("rescan did not restore root trust")
		}
		d.ping()
	}
	got := changes(d.events)
	missing := 0
	for _, prefix := range []string{"f", "z"} {
		for i := range 30 {
			if item, ok := got[fmt.Sprintf("%s%02d", prefix, i)]; !ok || item.Kind != EntryServed {
				missing++
			}
		}
	}
	if missing != 0 {
		t.Fatalf("root trusted again with %d of 60 changed files never sent", missing)
	}
	if ghost, ok := got["ghost"]; !ok || ghost.Kind != changeGone {
		t.Fatal("the deletion of ghost was never sent")
	}
	if inner, ok := got["new/inner"]; !ok || inner.Kind != EntryServed {
		t.Fatal("new/inner was never sent")
	}
}

func TestDroppedDirectoryDoesNotResumeSavedRead(t *testing.T) {
	root := t.TempDir()
	put(t, root, "dir/a", "a")
	put(t, root, "dir/b", "b")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.ping()

	d.s.viewMu.Lock()
	defer d.s.viewMu.Unlock()
	d.s.mu.Lock()
	oldState := d.s.dirs["dir"]
	oldState.read = &walkRead{
		id: oldState.id, gen: d.s.rescanGen.Load(), names: []string{"a"}, next: 1,
		entries: map[string]listed{"sentinel": {name: "sentinel"}},
	}
	d.s.dropLocked("dir")
	d.s.mu.Unlock()

	handle, e := d.s.root.walk(Path{"dir"})
	if e != OK {
		t.Fatal(e)
	}
	defer handle.close()
	if !d.s.prepare("dir", handle) {
		t.Fatal("directory was not prepared again")
	}
	d.s.mu.Lock()
	newState := d.s.dirs["dir"]
	d.s.mu.Unlock()
	if newState == oldState || newState.id != oldState.id || newState.read != nil {
		t.Fatal("re-prepared directory retained its old saved read")
	}
	now, _, _, e := d.s.loadWalkDir("dir", handle)
	if e != OK || len(now) != 2 || now[0].name != "a" || now[1].name != "b" {
		t.Fatalf("dropped directory resumed stale entries: %+v, %v", now, e)
	}
}

func TestSettlementReconcilesSavedRead(t *testing.T) {
	root := t.TempDir()
	put(t, root, "file", "contents")
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	d.pingUntil(func() bool {
		d.s.mu.Lock()
		defer d.s.mu.Unlock()
		return len(d.s.settleDue) == 0
	})

	d.s.mu.Lock()
	state := d.s.dirs[""]
	state.read = &walkRead{
		id: state.id, gen: d.s.rescanGen.Load(),
		entries: map[string]listed{"file": {name: "file", digest: 1}},
	}
	due := d.s.clk.now().UnixNano()
	d.s.settleDue["file"] = due
	d.s.settleQ = append(d.s.settleQ, settleItem{key: "file", due: due})
	d.s.mu.Unlock()
	d.s.settleDueNow()

	d.s.mu.Lock()
	saved := state.read.entries["file"]
	published := state.children["file"]
	d.s.mu.Unlock()
	if saved.digest == 1 || saved.digest != published {
		t.Fatalf("settlement left an older saved view: saved=%d published=%d", saved.digest, published)
	}
}

func startContinuousTouches(t *testing.T, path string) {
	t.Helper()
	stop := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		n := 0
		for {
			select {
			case <-stop:
				done <- nil
				return
			default:
				if err := os.WriteFile(path, []byte(fmt.Sprint(n)), 0644); err != nil {
					done <- err
					return
				}
				n++
				time.Sleep(20 * time.Millisecond)
			}
		}
	}()
	t.Cleanup(func() {
		close(stop)
		if err := <-done; err != nil {
			t.Errorf("continuous touch failed: %v", err)
		}
	})
}

func TestWalkProgressUnderContinuousTouches(t *testing.T) {
	for _, kind := range []string{"rescan", "expansion"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			dir := filepath.Join(root, "walk")
			for i := range 200 {
				put(t, root, filepath.Join("walk", fmt.Sprintf("f%03d", i)), "old")
			}
			d := daemon(t, Config{Root: root})
			d.ask(OpTree, RequestBody{}, OK)
			d.ping()
			d.events = nil
			d.s.testWalkEntry = func() { time.Sleep(5 * time.Millisecond) }
			startContinuousTouches(t, filepath.Join(dir, "f000"))

			if kind == "rescan" {
				d.s.startScan(true)
			} else {
				d.s.mu.Lock()
				d.s.pending["walk"] = true
				d.s.expandQ = append(d.s.expandQ, "walk")
				d.s.emitTrustLocked(Path{"walk"}, false)
				d.s.mu.Unlock()
			}
			d.s.kick()

			start := time.Now()
			deadline := start.Add(8 * time.Second)
			for {
				d.s.mu.Lock()
				done := d.s.scan == nil
				if kind == "expansion" {
					done = !d.s.pending["walk"] && len(d.s.expandQ) == 0
				}
				d.s.mu.Unlock()
				if done {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("%s made no bounded progress under continuous touches", kind)
				}
				d.ping()
			}
		})
	}
}
