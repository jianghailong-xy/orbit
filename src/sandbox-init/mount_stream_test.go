package main

import (
	"crypto/rand"
	"net"
	"strconv"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

func (r *mountRig) barrier(t *testing.T, id uint64) {
	t.Helper()
	r.send(t, &mountMessage{Type: msgTypeBarrier, ID: id, Body: &struct{}{}})
}

func TestFreshnessQueuePreservesRequestOrder(t *testing.T) {
	d := newMountDaemon([16]byte{}, testOpen(), 1<<20)
	d.stream = &mountStream{}
	write := mountMessage{Type: msgTypeRequest, Op: opWrite, ID: 1}
	read := mountMessage{Type: msgTypeRequest, Op: opRead, ID: 2}
	bulk := mountMessage{Type: msgTypeRequest, Op: opBulkread, ID: 3}
	ping := mountMessage{Type: msgTypePing}
	barrier := mountMessage{Type: msgTypeBarrier, ID: 4}
	for _, m := range []mountMessage{write, read, ping, bulk, barrier} {
		d.send(m)
	}
	for i, want := range []mountMessage{ping, barrier, write, read, bulk} {
		if got := d.stream.queue[i]; got != want {
			t.Fatalf("queue[%d] = %+v, want %+v", i, got, want)
		}
	}
}

func TestMountStreamTrustAndRescan(t *testing.T) {
	f := fixture("d/f", 3, unix.S_IFREG|0644, 3)
	dir := fixture("d", 2, unix.S_IFDIR|0755, 0)
	r := newRig(t, testOpen(), dir, f)
	di := r.lookup(t, 1, "d")
	fi := r.lookup(t, di, "f")
	fh := r.openFile(t, fi, 0)
	r.trust(t, mountPath{"d", "future"}, false)
	r.trust(t, dir.Path, false)
	kid := r.issue(t, fLookup, di, []byte("f\x00"))
	q := r.req(t, opLookup)
	e := entryOf(f)
	r.reply(t, q, &replyBody{Entry: &e})
	r.answer(t, kid, 0)
	kid = r.issue(t, fGetattr, fi, nil)
	q = r.req(t, opGetattr)
	r.reply(t, q, &replyBody{Attrs: &f.Attrs, Gen: &f.Gen})
	r.answer(t, kid, 0)
	kid = r.issue(t, fRead, fi, rwBody(fh, 0, 3, nil))
	q = r.req(t, opRead)
	r.reply(t, q, &replyBody{Data: []byte("one"), Gen: &f.Gen})
	r.answer(t, kid, 0)
	kid = r.issue(t, fRead, fi, rwBody(fh, 0, 3, nil))
	q = r.req(t, opRead)
	r.reply(t, q, &replyBody{Data: []byte("two"), Gen: &f.Gen})
	r.answer(t, kid, 0)
	kid = r.issue(t, fOpendir, di, nil)
	q = r.req(t, opListdir)
	r.reply(t, q, &replyBody{Entries: []mountProtoEntry{e}})
	r.answer(t, kid, 0)
	r.trust(t, dir.Path, true)
	r.lookup(t, di, "f")
	r.quiet(t)
	r.d.mu.Lock()
	stillOff := !r.d.cache.trusted(mountPath{"d", "future", "sub"})
	r.d.mu.Unlock()
	if !stillOff {
		t.Fatal("TRUST on cleared another subtree's mark")
	}
	r.sendChange(t, changeItem{Path: dir.Path, Kind: 3})
	r.d.mu.Lock()
	trusted := r.d.cache.trusted(mountPath{"d", "future"})
	r.d.mu.Unlock()
	if !trusted {
		t.Fatal("gone subtree kept its TRUST marks")
	}
	r.call(t, fLookup, 1, []byte("d\x00"), unix.ENOENT)
}

func TestMountRootGetattrUsesCacheWhenRunnerStalls(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "f")
	r.trust(t, nil, false)
	r.autoPong.Store(false)
	r.d.mu.Lock()
	r.d.confirmed = time.Time{}
	r.d.mu.Unlock()

	start := time.Now()
	root := r.call(t, fGetattr, 1, nil, 0)
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("root GETATTR waited %s for the stalled runner", elapsed)
	}
	if got := native.Uint32(root[76:]); got&unix.S_IFMT != unix.S_IFDIR {
		t.Fatalf("root GETATTR returned mode %#o, want directory", got)
	}

	id := r.issue(t, fGetattr, ino, nil)
	r.held(t)
	// Leave this request unanswered: the existing freshness wait must remain in force.
	_ = id
}

func TestMountTrustMarksRespectMetadataBudget(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "f")
	r.d.mu.Lock()
	cache := r.d.cache
	cache.treeBudget = cache.treeBytes + 100
	r.d.mu.Unlock()
	r.trust(t, mountPath{"first"}, false)
	r.trust(t, mountPath{"second"}, false)
	r.trust(t, mountPath{"first"}, true)
	r.d.mu.Lock()
	within := cache.treeBytes <= cache.treeBudget
	r.d.mu.Unlock()
	if !within {
		t.Fatal("untrusted paths exceeded the metadata budget")
	}
	id := r.issue(t, fGetattr, ino, nil)
	r.reply(t, r.req(t, opGetattr), &replyBody{Attrs: &f.Attrs, Gen: &f.Gen})
	r.answer(t, id, 0)
}

func TestMountStreamReplayAndPastLog(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	gone := fixture("vanished", 3, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), f, gone)
	ino := r.lookup(t, 1, "f")
	fh := r.openFile(t, ino, 0)
	old := r.lookup(t, 1, "vanished")
	r.sendChange(t, changed(f, false))
	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	prove := r.reattach(t, 2)
	if prove.Seq != 1 {
		t.Fatalf("PROVE seq=%d", prove.Seq)
	}
	f.Attrs.Size, f.Gen.Size = 4, 4
	r.sendChange(t, changed(f, true))
	r.barrier(t, 1)
	r.next(t, msgTypeBarrier, 0)
	if got := native.Uint64(r.call(t, fGetattr, ino, nil, 0)[24:]); got != 4 {
		t.Fatal("missed replayed change")
	}
	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	prove = r.reattach(t, 3)
	if prove.Seq != 2 {
		t.Fatal("lost seq across consecutive reconnects")
	}
	r.seq = 99
	r.trust(t, nil, false)
	r.sendChange(t, changed(fixture("", 1, unix.S_IFDIR|0755, 0), false), changed(f, false))
	r.trust(t, nil, true)
	r.call(t, fLookup, 1, []byte("vanished\x00"), unix.ENOENT)
	r.call(t, fGetattr, old, nil, unix.ESTALE)
	if fresh := r.lookup(t, 1, "f"); fresh != ino {
		t.Fatal("lost a still-open file's identity in the full walk")
	}
	kid := r.issue(t, fRead, ino, rwBody(fh, 0, 4, nil))
	q := r.req(t, opBulkread)
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "f", Gen: f.Gen, Data: []byte("back")}}})
	if string(r.answer(t, kid, 0)) != "back" {
		t.Fatal("open handle did not survive the walk")
	}
}

func TestMountFreshnessCompoundKernelBound(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "f")
	r.autoPong.Store(false)
	// The fake clock advances only under the daemon lock. The runner's next change finishes
	// just after the last confirmed PING, before a final stale attribute grant to the fake kernel.
	r.d.mu.Lock()
	start := r.d.confirmed
	now := start
	r.d.now = func() time.Time { return now }
	now = start.Add(mountFreshness - time.Nanosecond)
	r.d.mu.Unlock()
	old := r.call(t, fGetattr, ino, nil, 0)
	valid := time.Duration(native.Uint64(old))*time.Second + time.Duration(native.Uint32(old[8:]))
	if oldSize := native.Uint64(old[24:]); oldSize != 3 || valid != time.Second {
		t.Fatal("bad kernel attribute grant")
	}
	expires := now.Add(valid)
	if age := expires.Sub(start); age > 1750*time.Millisecond || age < 1749*time.Millisecond {
		t.Fatalf("compound stale view lasted %v", age)
	}
	r.d.mu.Lock()
	now = start.Add(mountFreshness)
	r.d.mu.Unlock()
	kid := r.issue(t, fGetattr, ino, nil)
	r.held(t)
	// Four unanswered PINGs are the most a stalled runner can accumulate.
	r.d.mu.Lock()
	for range 8 {
		now = now.Add(mountPingPeriod)
		r.d.tick()
	}
	n := len(r.d.pings)
	var latest int64
	for clock := range r.d.pings {
		latest = max(latest, clock)
	}
	r.d.mu.Unlock()
	if n != 4 {
		t.Fatalf("%d unanswered PINGs", n)
	}
	f.Gen.Size, f.Attrs.Size = 7, 7
	r.sendChange(t, changed(f, true))
	r.held(t)
	r.send(t, &mountMessage{Type: msgTypePong, Body: &pingBody{Clock: latest}})
	r.held(t) // an old PONG cannot refresh the view by its arrival time
	r.d.mu.Lock()
	now = now.Add(mountPingPeriod)
	r.d.tick()
	clock := now.UnixNano()
	r.d.mu.Unlock()
	r.send(t, &mountMessage{Type: msgTypePong, Body: &pingBody{Clock: clock}})
	if got := native.Uint64(r.answer(t, kid, 0)[24:]); got != 7 {
		t.Fatal("new PONG released a stale answer")
	}
}

func TestMountBarrierOnlyWaitsForKernelGrants(t *testing.T) {
	o := testOpen()
	o.Tk = 200
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	other := fixture("other", 3, unix.S_IFREG|0644, 3)
	r := newRig(t, o, f, other)
	ino := r.lookup(t, 1, "f")
	r.sendChange(t, changed(other, true))
	at := time.Now()
	r.barrier(t, 1)
	r.next(t, msgTypeBarrier, 0)
	if elapsed := time.Since(at); elapsed >= 150*time.Millisecond {
		t.Fatalf("waited %s for a node the kernel had never seen", elapsed)
	}
	r.call(t, fGetattr, ino, nil, 0)
	at = time.Now()
	f.Gen.Size, f.Attrs.Size = 8, 8
	r.sendChange(t, changed(f, true))
	r.barrier(t, 2)
	m := r.next(t, msgTypeBarrier, 0)
	if elapsed := time.Since(at); elapsed < 160*time.Millisecond || elapsed > 300*time.Millisecond || m.Seq != r.seq || m.ID != 2 {
		t.Fatalf("barrier returned at %s, seq %d", elapsed, m.Seq)
	}
	r.call(t, fGetattr, ino, nil, 0)
	r.issue(t, fForget, ino, words64(1))
	r.until(t, func() bool { return r.d.cache.nodes[ino] == nil })
	r.sendChange(t, changed(f, true))
	at = time.Now()
	r.barrier(t, 3)
	r.next(t, msgTypeBarrier, 0)
	if elapsed := time.Since(at); elapsed >= 150*time.Millisecond {
		t.Fatalf("waited %s for a forgotten node", elapsed)
	}
}

func TestMountRendezvousProofAndBounds(t *testing.T) {
	r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0600, 0))
	dial := func() net.Conn {
		c, err := net.Dial("unix", r.s.ln.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { c.Close() })
		return c
	}
	hello := func(c net.Conn, epoch uint64) *mountMessage {
		var nr [32]byte
		rand.Read(nr[:])
		m := &mountMessage{Type: msgTypeHello, ID: epoch, Body: &helloBody{MountID: r.d.id, Nr: nr}}
		if err := writeMountMsg(c, m); err != nil {
			t.Fatal(err)
		}
		return m
	}
	closed := func(c net.Conn, within time.Duration) {
		t.Helper()
		c.SetReadDeadline(time.Now().Add(within))
		var b [1]byte
		n, err := c.Read(b[:])
		if n != 0 || err == nil {
			t.Fatalf("unproven socket stayed open (%d %v)", n, err)
		}
		if ne, ok := err.(net.Error); ok && ne.Timeout() {
			t.Fatalf("unproven socket exceeded %s", within)
		}
	}
	bad := dial()
	hello(bad, 2)
	proof, err := readMountMsg(bad)
	if err != nil || proof.Type != msgTypeProve {
		t.Fatal("missing proof", err)
	}
	// Even the daemon's own correct MAC is not a runner proof.
	if err := writeMountMsg(bad, &mountMessage{Type: msgTypeAccept, ID: 2, Body: &acceptBody{Macr: proof.Body.(*proveBody).Macd}}); err != nil {
		t.Fatal(err)
	}
	closed(bad, time.Second)
	stale := dial()
	hello(stale, 1)
	closed(stale, time.Second)
	r.lookup(t, 1, "f")
	r.d.mu.Lock()
	epoch := r.d.epoch
	r.d.mu.Unlock()
	if epoch != 1 {
		t.Fatal("bad proof moved epoch")
	}
	stalled := dial()
	hello(stalled, 2)
	if _, err := readMountMsg(stalled); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	a, b, c := dial(), dial(), dial()
	r.until(t, func() bool { return len(r.d.proofs) == 4 })
	fifth := dial()
	closed(fifth, time.Second)
	closed(a, 6*time.Second)
	closed(b, time.Second)
	closed(c, time.Second)
	if time.Since(start) < 4800*time.Millisecond {
		t.Fatal("HELLO deadline was shorter than 5 s")
	}
	closed(stalled, 6*time.Second)
	if time.Since(start) < 9800*time.Millisecond {
		t.Fatal("ACCEPT deadline was shorter than 10 s")
	}
	r.until(t, func() bool { return len(r.d.proofs) == 0 })
	r.reattach(t, 2)
}

func TestMountSIGTERMDrainAndReattachLimit(t *testing.T) {
	for _, tc := range []string{"ack during drain", "drain deadline", "60 second loss", "runner restart"} {
		t.Run(tc, func(t *testing.T) {
			f := fixture("f", 2, unix.S_IFREG|0600, 0)
			r := newRig(t, testOpen(), f)
			ino := r.lookup(t, 1, "f")
			fh := r.openFile(t, ino, unix.O_APPEND)
			kid := r.issue(t, fWrite, ino, rwBody(fh, 0, 1, []byte("x")))
			q := r.req(t, opWrite)
			r.d.mu.Lock()
			now := r.d.now()
			r.d.now = func() time.Time { return now }
			r.d.mu.Unlock()
			switch tc {
			case "ack during drain", "drain deadline":
				r.d.terminate()
				r.call(t, fGetattr, ino, nil, unix.EIO)
				r.held(t)
				if tc == "ack during drain" {
					r.reply(t, q, &replyBody{Count: 1, GenAfter: f.Gen})
					r.answer(t, kid, 0)
				} else {
					r.d.mu.Lock()
					now = now.Add(mountDrain - time.Nanosecond)
					r.d.tick()
					r.d.mu.Unlock()
					r.held(t)
				}
				r.d.mu.Lock()
				now = now.Add(mountDrain)
				r.d.tick()
				r.d.mu.Unlock()
				if tc == "drain deadline" {
					r.answer(t, kid, unix.EIO)
				}
				if end := r.next(t, msgTypeEnd, 0).Body.(*endBody); end.Reason != 1 {
					t.Fatal("unexpected shutdown reason")
				}
				r.control(t, "end")
			case "60 second loss":
				r.Close()
				r.until(t, func() bool { return r.d.stream == nil })
				r.d.mu.Lock()
				now = r.d.lost.Add(60*time.Second - time.Nanosecond)
				r.d.tick()
				r.d.mu.Unlock()
				r.held(t)
				r.d.mu.Lock()
				now = now.Add(time.Nanosecond)
				r.d.tick()
				r.d.mu.Unlock()
				r.answer(t, kid, unix.EIO)
			case "runner restart":
				r.send(t, &mountMessage{Type: msgTypeEnd, Body: &endBody{Reason: 4, Text: "The runner restarted."}})
				r.answer(t, kid, unix.EIO)
				r.next(t, msgTypeEnd, 0)
				r.control(t, "end")
				r.quiet(t)
			}
			select {
			case <-r.d.end:
			default:
				t.Fatal("daemon did not end")
			}
		})
	}
}

// A TREE that crosses a slow relay holds the runner's PONGs behind it. The runner takes 10 s
// with no message from the daemon as a lost stream, so while the TREE keeps arriving the daemon
// must go on pinging past its four unanswered ones. Live on .3, a mount set up behind a 4.4 MB
// TREE at 0.4 MB/s sent READY, TREE and four PINGs, then nothing, and was dropped at 10 s.
func TestMountPingsWhileTheRunnerStillSends(t *testing.T) {
	r, q := newTreeRig(t, testOpen())
	r.autoPong.Store(false)
	r.d.mu.Lock()
	now := r.d.now()
	r.d.now = func() time.Time { return now }
	r.d.mu.Unlock()
	const pongDelay = 12 * time.Second // PONGs queued behind the TREE on the relay
	sent := map[int64]bool{}
	var pending []int64
	lastPing, worstGap := now, time.Duration(0)
	tick := func() {
		r.d.mu.Lock()
		now = now.Add(mountPingPeriod)
		r.d.tick()
		if len(r.d.pings) > maxWaitingPings {
			t.Errorf("%d PINGs unanswered", len(r.d.pings))
		}
		for clock := range r.d.pings {
			if !sent[clock] {
				sent[clock] = true
				pending = append(pending, clock)
				worstGap, lastPing = max(worstGap, now.Sub(lastPing)), now
			}
		}
		at := now
		r.d.mu.Unlock()
		for len(pending) > 0 && at.Sub(time.Unix(0, pending[0])) >= pongDelay {
			r.send(t, &mountMessage{Type: msgTypePong, Body: &pingBody{Clock: pending[0]}})
			clock := pending[0]
			pending = pending[1:]
			r.until(t, func() bool { _, waiting := r.d.pings[clock]; return !waiting })
		}
	}
	root := fixture("", 1, unix.S_IFDIR|0755, 0)
	for i := range 40 {
		entries := []pathEntry{fixture("f"+strconv.Itoa(i), uint64(i+2), unix.S_IFREG|0644, 1)}
		if i == 0 {
			entries = append([]pathEntry{root}, entries...)
		}
		r.d.mu.Lock()
		now = now.Add(time.Nanosecond) // marks this chunk's arrival in lastHeard
		chunk := now
		r.d.mu.Unlock()
		r.send(t, &mountMessage{Type: msgTypeReply, Op: opTree, ID: q.ID, Flags: flagMore, Body: &replyBody{Tree: entries}})
		r.until(t, func() bool { return r.d.lastHeard.Equal(chunk) })
		for range 4 { // one chunk a second: 40 s of TREE
			tick()
		}
	}
	if worstGap >= 10*time.Second {
		t.Fatalf("the daemon sent no PING for %v while the TREE was arriving", worstGap)
	}
	// With the runner silent, the daemon is back to at most four unanswered.
	pending = nil
	r.d.mu.Lock()
	clear(r.d.pings)
	r.d.mu.Unlock()
	for range 16 {
		r.d.mu.Lock()
		now = now.Add(mountPingPeriod)
		r.d.tick()
		n := len(r.d.pings)
		r.d.mu.Unlock()
		if n > 4 {
			t.Fatalf("%d unanswered PINGs with the runner silent", n)
		}
	}
}

// The drill of 2026-12-14 (candidate 54qGEUcgSjx1Wup235de44): a sandbox slow to take a 7.7 MB TREE held the
// runner's PONGs for over 20 s, while TREE chunks of 92 KB kept arriving. Four PINGs went at once and one more with
// each chunk, so the daemon had 16 unanswered within 4 s and then said nothing: the runner took the stream as lost
// after 10 s, and again on every reattach. While the runner's messages arrive the daemon must keep saying it is
// alive, at most a few seconds apart, without asking for more PONGs than the runner takes; once the runner is
// silent, it must say nothing more, so that a runner that stopped hearing it still finds the stream lost.
func TestMountKeepsTalkingWhileATreeHoldsThePongs(t *testing.T) {
	r, q := newTreeRig(t, testOpen())
	r.autoPong.Store(false)
	r.d.mu.Lock()
	now := r.d.now()
	r.d.now = func() time.Time { return now }
	r.d.mu.Unlock()
	const pongDelay = 25 * time.Second
	sentPings := map[int64]bool{}
	var pending []int64
	lastSaid, worstGap, keepalives := now, time.Duration(0), 0
	said := func(at time.Time) { worstGap, lastSaid = max(worstGap, at.Sub(lastSaid)), at }
	drain := func(at time.Time) {
		for {
			select {
			case m := <-r.events:
				if m.Type != msgTypeBarrier || m.ID != 0 {
					t.Fatalf("the daemon sent type %d op %d id %d", m.Type, m.Op, m.ID)
				}
				keepalives++
				said(at)
			default:
				return
			}
		}
	}
	tick := func() {
		r.d.mu.Lock()
		now = now.Add(mountPingPeriod)
		r.d.tick()
		if len(r.d.pings) > maxWaitingPings {
			t.Errorf("%d PINGs unanswered", len(r.d.pings))
		}
		for clock := range r.d.pings {
			if !sentPings[clock] {
				sentPings[clock] = true
				pending = append(pending, clock)
				said(now)
			}
		}
		at := now
		r.d.mu.Unlock()
		r.until(t, func() bool { return len(r.d.stream.queue) == 0 }) // what tick sent is on its way to the runner
		time.Sleep(5 * time.Millisecond)
		drain(at)
		for len(pending) > 0 && at.Sub(time.Unix(0, pending[0])) >= pongDelay {
			r.send(t, &mountMessage{Type: msgTypePong, Body: &pingBody{Clock: pending[0]}})
			clock := pending[0]
			pending = pending[1:]
			r.until(t, func() bool { _, waiting := r.d.pings[clock]; return !waiting })
		}
	}
	root := fixture("", 1, unix.S_IFDIR|0755, 0)
	for i := range 160 { // one chunk a tick: 40 s of TREE
		entries := []pathEntry{fixture("f"+strconv.Itoa(i), uint64(i+2), unix.S_IFREG|0644, 1)}
		if i == 0 {
			entries = append([]pathEntry{root}, entries...)
		}
		r.d.mu.Lock()
		now = now.Add(time.Nanosecond) // marks this chunk's arrival in lastHeard
		chunk := now
		r.d.mu.Unlock()
		r.send(t, &mountMessage{Type: msgTypeReply, Op: opTree, ID: q.ID, Flags: flagMore, Body: &replyBody{Tree: entries}})
		r.until(t, func() bool { return r.d.lastHeard.Equal(chunk) })
		tick()
	}
	t.Logf("worst gap %v; %d PINGs and %d keepalives in 40 s of TREE", worstGap, len(sentPings), keepalives)
	if worstGap > 2*time.Second {
		t.Fatalf("the daemon said nothing for %v while the TREE was arriving", worstGap)
	}
	// With the runner silent, nothing but PINGs, and at most four unanswered.
	r.d.mu.Lock()
	clear(r.d.pings)
	r.d.mu.Unlock()
	for range 80 {
		r.d.mu.Lock()
		now = now.Add(mountPingPeriod)
		r.d.tick()
		n := len(r.d.pings)
		r.d.mu.Unlock()
		if n > 4 {
			t.Fatalf("%d unanswered PINGs with the runner silent", n)
		}
	}
	r.until(t, func() bool { return len(r.d.stream.queue) == 0 })
	time.Sleep(50 * time.Millisecond)
	r.quiet(t)
}

// While the stream is down and the runner reattaches, what a process asks of the mount waits (§6.5): a read and a
// GETATTR made with no stream are answered once it is back, after up to 59 s, and only L, 60 s without a stream,
// ends a waiting request with EIO. The drill of 2026-12-14 read its mount every 10 s while the stream was being
// reattached.
func TestMountRequestsWaitThroughAReattach(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 4)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "f")
	fh := r.openFile(t, ino, 0)
	r.d.mu.Lock()
	now := r.d.now()
	r.d.now = func() time.Time { return now }
	r.d.mu.Unlock()
	down := func() {
		r.Close()
		r.until(t, func() bool { return r.d.stream == nil })
	}
	wait := func(d time.Duration) {
		for end := now.Add(d); now.Before(end); {
			r.d.mu.Lock()
			now = now.Add(250 * time.Millisecond)
			r.d.tick()
			r.d.mu.Unlock()
		}
		r.held(t)
	}

	down()
	read := r.issue(t, fRead, ino, rwBody(fh, 0, 4, nil))
	wait(59 * time.Second)
	r.reattach(t, 2)
	q := r.req(t, opBulkread)
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "f", Gen: f.Gen, Data: []byte("back")}}})
	if got := string(r.answer(t, read, 0)); got != "back" {
		t.Fatalf("the read made with no stream = %q", got)
	}

	down()
	attr := r.issue(t, fGetattr, ino, nil)
	wait(59 * time.Second)
	r.reattach(t, 3)
	r.d.mu.Lock()
	r.d.tick() // a PING on the new stream, and its PONG
	r.d.mu.Unlock()
	if got := native.Uint64(r.answer(t, attr, 0)[24:]); got != 4 {
		t.Fatalf("the GETATTR made with no stream says size %d", got)
	}

	down()
	last := r.issue(t, fGetattr, ino, nil)
	wait(60*time.Second - 250*time.Millisecond)
	r.d.mu.Lock()
	now = r.d.lost.Add(60 * time.Second)
	r.d.tick()
	r.d.mu.Unlock()
	r.answer(t, last, unix.EIO)
}
