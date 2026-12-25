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
