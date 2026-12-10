package main

import (
	"fmt"
	"net"
	"os"
	"os/signal"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// TestW3LinkCutDaemon is the sandbox-side helper for src/runner-go/sandbox_mount_w3_linkcut_test.go:
// it runs the real mountDaemon on a real Linux /dev/fuse mountpoint, accepts reattaches via the
// real HELLO/PROVE/ACCEPT listener on ORBIT_W3_LINKCUT_REATTACH, persists unapplied journal entries
// to ORBIT_W3_LINKCUT_LOST, and exits on SIGTERM (drain unmount) or SIGUSR1 (link-cut expiry L).
// Skipped unless ORBIT_W3_LINKCUT_POINT is set.
func TestW3LinkCutDaemon(t *testing.T) {
	point := os.Getenv("ORBIT_W3_LINKCUT_POINT")
	if point == "" {
		t.Skip("runs only as the daemon half of TestMountW3LinkCut")
	}
	sock := os.Getenv("ORBIT_W3_LINKCUT_SOCK")
	reattachSock := os.Getenv("ORBIT_W3_LINKCUT_REATTACH")
	id := os.Getenv("ORBIT_W3_LINKCUT_ID")
	lostPath := os.Getenv("ORBIT_W3_LINKCUT_LOST")
	readyPath := os.Getenv("ORBIT_W3_LINKCUT_READY")
	rate, rtt := 25.0, 12.0
	if v := os.Getenv("ORBIT_W3_LINKCUT_RATE_MBPS"); v != "" {
		rate, _ = strconv.ParseFloat(v, 64)
	}
	if v := os.Getenv("ORBIT_W3_LINKCUT_RTT_MS"); v != "" {
		rtt, _ = strconv.ParseFloat(v, 64)
	}

	c, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := readMountWire(c)
	if err != nil {
		t.Fatal(err)
	}
	m, err := decodeMountMessage(wire)
	if err != nil || m.Type != msgTypeOpen {
		t.Fatalf("first message: %v", err)
	}

	fd, err := unix.Open("/dev/fuse", unix.O_RDWR|unix.O_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	opts := fmt.Sprintf("fd=%d,rootmode=40000,user_id=0,group_id=0,allow_other,default_permissions,max_read=1048576", fd)
	if err := unix.Mount("orbit-w3-test", point, "fuse", unix.MS_NOSUID|unix.MS_NODEV, opts); err != nil {
		unix.Close(fd)
		t.Fatal(err)
	}
	defer unix.Unmount(point, unix.MNT_DETACH)
	if err := unix.SetNonblock(fd, true); err != nil {
		unix.Close(fd)
		t.Fatal(err)
	}
	dev := os.NewFile(uintptr(fd), "worktree FUSE")
	defer dev.Close()

	d := newMountDaemon(mountID(id), *m.Body.(*openBody), 4<<30)
	if lostPath != "" {
		lf, err := os.OpenFile(lostPath, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		defer lf.Close()
		d.lostFile = lf
	}

	// Shape initial stream and reattaches with optional RTT/rate so journal fills naturally.
	wrapShaped := func(raw net.Conn) net.Conn {
		if rtt <= 0 && rate <= 0 {
			return raw
		}
		daemonEnd, relayEnd := net.Pipe()
		oneWay := time.Duration(rtt / 2 * float64(time.Millisecond))
		up, down := newRigShaper(rate*1e6, oneWay), newRigShaper(rate*1e6, oneWay)
		go up.run(func(b []byte) error {
			err := writeMountWire(raw, b)
			if err != nil {
				relayEnd.Close()
			}
			return err
		})
		go func() {
			for {
				b, err := readMountWire(relayEnd)
				if err != nil {
					up.close()
					raw.Close()
					return
				}
				up.push(b)
			}
		}()
		go down.run(func(b []byte) error {
			err := writeMountWire(relayEnd, b)
			if err != nil {
				raw.Close()
			}
			return err
		})
		go func() {
			for {
				b, err := readMountWire(raw)
				if err != nil {
					down.close()
					relayEnd.Close()
					return
				}
				down.push(b)
			}
		}()
		return daemonEnd
	}

	ln, err := net.Listen("unix", reattachSock)
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		for {
			rc, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				sc := wrapShaped(rc)
				if !d.prove(sc) {
					sc.Close()
					rc.Close()
				}
			}()
		}
	}()

	d.start(wrapShaped(c), time.Now())
	go d.serveFuse(dev)

	select {
	case <-d.ready:
	case <-d.end:
		t.Fatal("mount ended before tree loaded")
	case <-time.After(30 * time.Second):
		t.Fatal("tree did not load")
	}
	if readyPath != "" {
		_ = os.WriteFile(readyPath, []byte("ready\n"), 0o644)
	}

	sigTerm := make(chan os.Signal, 1)
	sigUsr1 := make(chan os.Signal, 1)
	signal.Notify(sigTerm, unix.SIGTERM, unix.SIGINT)
	signal.Notify(sigUsr1, unix.SIGUSR1)

	select {
	case <-sigTerm:
		d.terminate()
	case <-sigUsr1:
		// Simulate reattach limit L expiring while disconnected.
		d.mu.Lock()
		d.endLocked(2, "The runner did not reattach within the mount's time limit.")
		d.mu.Unlock()
	case <-d.end:
	}

	select {
	case <-d.end:
	case <-time.After(10 * time.Second):
	}
	d.mu.Lock()
	for len(d.active) != 0 {
		d.cond.Wait()
	}
	st := d.stream
	d.mu.Unlock()
	if st != nil {
		select {
		case <-st.done:
		case <-time.After(2 * time.Second):
		}
	}
}
