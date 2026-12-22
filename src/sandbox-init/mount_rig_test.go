package main

import (
	"bufio"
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
//	ORBIT_MOUNT_RIG_TRACE   where to trace the relay toward the daemon (rigTrace), if anywhere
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
	tr := newRigTrace(t, os.Getenv("ORBIT_MOUNT_RIG_TRACE"))
	defer tr.close()
	var whole []byte
	var first time.Time
	go down.run(func(f []byte) error { // reassembled, down to the daemon
		if len(whole) == 0 {
			first = down.taken
		}
		whole = append(whole, f[1:]...)
		if f[0] != 0 {
			return nil
		}
		err := writeMountWire(relayEnd, whole)
		tr.message(first, time.Now(), whole)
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
	go tr.sample(d, down)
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

	// What it delivered, and the time it was busy delivering it: each fragment from the moment it
	// could have arrived (taken, plus the delay) or the previous one was delivered, whichever is
	// later, to its own delivery. Their ratio is the relay's real rate while it has data to carry.
	carried   int64
	busy      time.Duration
	delivered time.Time
	taken     time.Time // when the relay took the fragment being delivered (run's goroutine only)
}

type rigItem struct {
	b   []byte
	at  time.Time // when the relay took it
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
	s.queue = append(s.queue, rigItem{b, now, s.free.Add(s.delay)})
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
		s.taken = it.at
		err := deliver(it.b)
		end := time.Now()
		s.mu.Lock()
		s.busy += end.Sub(maxTime(it.at.Add(s.delay), s.delivered))
		s.carried += int64(len(it.b))
		s.delivered = end
		s.mu.Unlock()
		if err != nil {
			return
		}
	}
}

func maxTime(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

// rigTrace writes a line per message the relay delivers to the daemon, and every 100 ms the
// daemon's measured rate beside the relay's counters, all times in Unix nanoseconds:
//
//	m TAKEN DELIVERED BYTES TYPE OP FLAGS SENT RTT
//	r TIME DOWNRATEBPS BYTESDOWN CARRIED BUSYNS QUEUED
//
// TAKEN is when the relay took the message's first fragment, DELIVERED when the daemon had read it
// all. SENT is the runner's send clock, if the message carries one (contract v1, amendment
// 2026-12-18); RTT is a PONG's round trip, from its PING's clock to its delivery.
type rigTrace struct {
	mu sync.Mutex
	f  *os.File
	w  *bufio.Writer
}

func newRigTrace(t *testing.T, path string) *rigTrace {
	if path == "" {
		return nil
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	return &rigTrace{f: f, w: bufio.NewWriterSize(f, 1<<20)}
}

func (tr *rigTrace) message(taken, delivered time.Time, wire []byte) {
	if tr == nil || len(wire) < mountHeaderSize {
		return
	}
	flags := binary.BigEndian.Uint32(wire[4:8])
	var sent, rtt int64
	if flags&0x04 != 0 {
		sent = int64(binary.BigEndian.Uint64(wire[32:40]))
	}
	if wire[0] == msgTypePong && len(wire) >= mountHeaderSize+8 {
		rtt = delivered.UnixNano() - int64(binary.BigEndian.Uint64(wire[40:48]))
	}
	tr.mu.Lock()
	fmt.Fprintf(tr.w, "m %d %d %d %d %d %d %d %d\n", taken.UnixNano(), delivered.UnixNano(), len(wire), wire[0],
		binary.BigEndian.Uint16(wire[2:4]), flags, sent, rtt)
	tr.mu.Unlock()
}

func (tr *rigTrace) sample(d *mountDaemon, down *rigShaper) {
	if tr == nil {
		return
	}
	for n := 1; ; n++ {
		time.Sleep(100 * time.Millisecond)
		d.mu.Lock()
		bps, bytesDown := d.down.bps, d.stats.bytesDown
		d.mu.Unlock()
		down.mu.Lock()
		carried, busy, queued := down.carried, down.busy, down.bytes
		down.mu.Unlock()
		tr.mu.Lock()
		if tr.w == nil {
			tr.mu.Unlock()
			return
		}
		fmt.Fprintf(tr.w, "r %d %.0f %d %d %d %d\n", time.Now().UnixNano(), bps, bytesDown, carried, int64(busy), queued)
		if n%10 == 0 {
			tr.w.Flush()
		}
		tr.mu.Unlock()
	}
}

func (tr *rigTrace) close() {
	if tr == nil {
		return
	}
	tr.mu.Lock()
	defer tr.mu.Unlock()
	tr.w.Flush()
	tr.f.Close()
	tr.w = nil
}
