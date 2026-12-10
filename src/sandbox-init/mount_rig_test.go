package main

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/signal"
	"strconv"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The sandbox's half of the mount bench rig (scripts/mount-bench/rig.sh): the real daemon of this
// commit on a real kernel FUSE mount (Linux, not gVisor), and between it and the runner's half
// (src/runner-go/mountfs/benchrig_test.go) an emulated relay: one ordered stream each way at a
// fixed rate and one-way delay, holding at most 4 MiB, as the apiserver's relay does before it
// pauses. Skipped unless ORBIT_MOUNT_RIG_SOCKET is set.
//
//	ORBIT_MOUNT_RIG_SOCKET  the runner half's socket
//	ORBIT_MOUNT_RIG_POINT   the directory to mount on
//	ORBIT_MOUNT_RIG_ID      the mount id, 32 hexadecimal digits
//	ORBIT_MOUNT_RIG_RATE    the relay's rate each way, in MB/s (default 25)
//	ORBIT_MOUNT_RIG_RTT_MS  the relay's round trip, in ms (default 12)
//	ORBIT_MOUNT_RIG_READY   a file written once the tree is loaded
//	ORBIT_MOUNT_RIG_STATS   where the daemon's totals go when it is told to stop (SIGTERM)
func TestBenchRigDaemon(t *testing.T) {
	sock := os.Getenv("ORBIT_MOUNT_RIG_SOCKET")
	if sock == "" {
		t.Skip("the mount bench rig runs only from scripts/mount-bench/rig.sh")
	}
	point, id := os.Getenv("ORBIT_MOUNT_RIG_POINT"), os.Getenv("ORBIT_MOUNT_RIG_ID")
	rate, rtt := 25.0, 12.0
	if v := os.Getenv("ORBIT_MOUNT_RIG_RATE"); v != "" {
		rate, _ = strconv.ParseFloat(v, 64)
	}
	if v := os.Getenv("ORBIT_MOUNT_RIG_RTT_MS"); v != "" {
		rtt, _ = strconv.ParseFloat(v, 64)
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, unix.SIGTERM, unix.SIGINT)

	runner, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	// OPEN comes before the relay is up; the handshake's timing is not measured.
	var wire []byte
	for {
		f, err := readRigFragment(runner)
		if err != nil {
			t.Fatal(err)
		}
		wire = append(wire, f[1:]...)
		if f[0] == 0 {
			break
		}
	}
	m, err := decodeMountMessage(wire)
	if err != nil || m.Type != msgTypeOpen {
		t.Fatalf("the runner's first message: %v", err)
	}

	fd, err := unix.Open("/dev/fuse", unix.O_RDWR|unix.O_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	opts := fmt.Sprintf("fd=%d,rootmode=40000,user_id=0,group_id=0,allow_other,default_permissions,max_read=1048576", fd)
	if err := unix.Mount("orbit-rig", point, "fuse", unix.MS_NOSUID|unix.MS_NODEV, opts); err != nil {
		t.Fatal(err)
	}
	defer unix.Unmount(point, unix.MNT_DETACH)
	if err := unix.SetNonblock(fd, true); err != nil {
		t.Fatal(err)
	}
	dev := os.NewFile(uintptr(fd), "worktree FUSE")

	d := newMountDaemon(mountID(id), *m.Body.(*openBody), 4<<30)
	daemonEnd, relayEnd := net.Pipe()
	oneWay := time.Duration(rtt / 2 * float64(time.Millisecond))
	up, down := newRigShaper(rate*1e6, oneWay), newRigShaper(rate*1e6, oneWay)
	go up.run(func(f []byte) error { return writeRigFragment(runner, f) })
	go func() { // the daemon's whole messages, as fragments, up to the runner
		for {
			b, err := readMountWire(relayEnd)
			if err != nil {
				up.close()
				return
			}
			for off := 0; off < len(b); {
				n := min(maxFragmentData, len(b)-off)
				flag := byte(0)
				if off+n < len(b) {
					flag = fragmentFlagMore
				}
				up.push(append([]byte{flag}, b[off:off+n]...))
				off += n
			}
		}
	}()
	var whole []byte
	go down.run(func(f []byte) error { // reassembled, down to the daemon
		whole = append(whole, f[1:]...)
		if f[0] != 0 {
			return nil
		}
		err := writeMountWire(relayEnd, whole)
		whole = nil
		return err
	})
	go func() {
		for {
			f, err := readRigFragment(runner)
			if err != nil {
				down.close()
				return
			}
			down.push(f)
		}
	}()

	d.start(daemonEnd, time.Now())
	go d.serveFuse(dev)
	if ln := listenStats(); ln != nil {
		go d.serveStats(ln)
		defer ln.Close()
	}
	select {
	case <-d.ready:
	case <-d.end:
		t.Fatal("the mount ended before its tree was loaded")
	case <-time.After(10 * time.Minute):
		t.Fatal("the tree did not load")
	}
	t.Logf("mounted on %s (relay %.1f MB/s, %.1f ms round trip)", point, rate, rtt)
	if p := os.Getenv("ORBIT_MOUNT_RIG_READY"); p != "" {
		os.WriteFile(p, []byte("ready\n"), 0o644)
	}
	select {
	case <-stop:
	case <-d.end:
		t.Log("the mount ended by itself")
	}
	d.mu.Lock()
	st := d.statsJSON()
	d.mu.Unlock()
	if p := os.Getenv("ORBIT_MOUNT_RIG_STATS"); p != "" {
		b, _ := json.Marshal(st)
		os.WriteFile(p, b, 0o644)
	}
	unix.Unmount(point, unix.MNT_DETACH)
	d.terminate()
	select {
	case <-d.end:
	case <-time.After(10 * time.Second):
	}
	time.Sleep(500 * time.Millisecond) // let END reach the runner
	runner.Close()
}

func readRigFragment(r io.Reader) ([]byte, error) {
	var h [4]byte
	if _, err := io.ReadFull(r, h[:]); err != nil {
		return nil, err
	}
	n := binary.BigEndian.Uint32(h[:])
	if n < 2 || n > maxFragmentData+1 {
		return nil, fmt.Errorf("a fragment of %d bytes", n)
	}
	b := make([]byte, n)
	_, err := io.ReadFull(r, b)
	return b, err
}

func writeRigFragment(w io.Writer, f []byte) error {
	b := make([]byte, 4+len(f))
	binary.BigEndian.PutUint32(b, uint32(len(f)))
	copy(b[4:], f)
	_, err := w.Write(b)
	return err
}

// rigShaper is one direction of the emulated relay: fragments leave in order, each once the link
// has carried its bytes at the rate and the one-way delay has passed. At most 4 MiB wait in it;
// past that, the side that feeds it waits, as the relay pauses its sender.
type rigShaper struct {
	mu     sync.Mutex
	cond   *sync.Cond
	rate   float64
	delay  time.Duration
	free   time.Time // when the link has carried everything queued so far
	queue  []rigItem
	bytes  int
	closed bool
}

type rigItem struct {
	b   []byte
	due time.Time
}

func newRigShaper(rate float64, delay time.Duration) *rigShaper {
	s := &rigShaper{rate: rate, delay: delay}
	s.cond = sync.NewCond(&s.mu)
	return s
}

func (s *rigShaper) push(b []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for s.bytes > 4<<20 && !s.closed {
		s.cond.Wait()
	}
	now := time.Now()
	if s.free.Before(now) {
		s.free = now
	}
	s.free = s.free.Add(time.Duration(float64(len(b)) / s.rate * float64(time.Second)))
	s.queue = append(s.queue, rigItem{b, s.free.Add(s.delay)})
	s.bytes += len(b)
	s.cond.Broadcast()
}

func (s *rigShaper) close() {
	s.mu.Lock()
	s.closed = true
	s.cond.Broadcast()
	s.mu.Unlock()
}

func (s *rigShaper) run(deliver func([]byte) error) {
	for {
		s.mu.Lock()
		for len(s.queue) == 0 && !s.closed {
			s.cond.Wait()
		}
		if len(s.queue) == 0 {
			s.mu.Unlock()
			return
		}
		it := s.queue[0]
		s.queue = s.queue[1:]
		s.mu.Unlock()
		if wait := time.Until(it.due); wait > 0 {
			time.Sleep(wait)
		}
		s.mu.Lock()
		s.bytes -= len(it.b)
		s.cond.Broadcast()
		s.mu.Unlock()
		if deliver(it.b) != nil {
			return
		}
	}
}
