package main

import (
	"math/rand/v2"
	"net"
	"slices"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// linkSim plays a runner, the link and the daemon's reader on the daemon's clock (contract v1,
// amendment 2026-12-18): the runner stamps a message with its own clock when it begins to send it,
// the link carries one message at a time at rate and brings it delay later, whole, and the reader
// takes it when it is not stalled.
type linkSim struct {
	rate   float64       // the link's bytes per second
	delay  time.Duration // its fixed delay
	buffer int           // what the runner may have sent ahead of the link
	offset time.Duration // the runner's clock minus the daemon's, at time zero
	drift  float64       // how much faster the runner's clock runs
	jitter time.Duration // the reader takes a message up to this much late
	stalls []stall       // when the reader takes nothing
	rng    *rand.Rand

	sent, arrived, free time.Duration // the previous message's sending and arrival; when the link is done
	bytes               float64       // what the link carried, and in how long
	linkTime            time.Duration
}

type stall struct{ at, until time.Duration }

func (l *linkSim) span(n int) time.Duration {
	return time.Duration(float64(n) / l.rate * float64(time.Second))
}

// send hands the link a message of n bytes the runner has ready at ready, and has the daemon's
// estimate observe it. It returns when the runner sent it.
func (l *linkSim) send(r *downRate, base time.Time, ready time.Duration, n int) time.Duration {
	t := max(ready, l.sent, l.free-l.span(l.buffer)) // the runner waits for room ahead of the link
	start := max(t, l.free)
	l.free = start + l.span(n)
	l.bytes += float64(n)
	l.linkTime += l.free - start
	a := l.free + l.delay
	if l.jitter > 0 {
		a += time.Duration(l.rng.Int64N(int64(l.jitter)))
	}
	for _, s := range l.stalls {
		if a >= s.at && a < s.until {
			a = s.until
		}
	}
	a = max(a, l.arrived) // the reader takes messages in order
	l.sent, l.arrived = t, a
	clock := int64(l.offset) + int64(float64(t)*(1+l.drift))
	r.observeSent(base.Add(a), clock, n)
	return t
}

// pong is a small message the runner sends at once.
func (l *linkSim) pong(r *downRate, base time.Time, at time.Duration) { l.send(r, base, at, 48) }

func (l *linkSim) realRate() float64 { return l.bytes / l.linkTime.Seconds() }

// A runner slow on its disk, on a fast link: 256 KiB every 100 ms on a 50 MB/s link. The time
// between its replies is the runner's, so the rate stays the link's and the budget does not
// collapse; arrival times alone (the measure without the send clock) put the rate at the disk's.
func TestMountRateSlowDiskFastLink(t *testing.T) {
	l := &linkSim{rate: 50e6, delay: 6 * time.Millisecond, buffer: 4 << 20, offset: 3 * time.Hour}
	var r, old downRate
	r.bps, old.bps = 16e6, 16e6
	base := time.Now()
	at := time.Duration(0)
	for i := range 300 {
		if i%2 == 0 {
			l.pong(&r, base, at)
		}
		l.send(&r, base, at, 256<<10)
		old.observe(base.Add(l.arrived), 256<<10, true) // loading the whole time
		at += 100 * time.Millisecond
	}
	if got := r.bps / l.realRate(); got < 0.98 || got > 1.01 {
		t.Fatalf("measured %.0f B/s on a link of %.0f B/s", r.bps, l.realRate())
	}
	d := newMountDaemon([16]byte{}, testOpen(), 4<<30)
	d.down = r
	if got, want := d.loadBudget(), 50e6*loadWindow.Seconds(); float64(got) < 0.98*want || float64(got) > 1.01*want {
		t.Fatalf("budget %d, want %.0f", got, want)
	}
	if old.bps > 3e6 {
		t.Fatalf("by arrivals alone %.0f B/s: the test no longer shows the disk's time counted as the link's", old.bps)
	}
}

// A slow link the runner keeps busy: the rate is the link's, and never above it, whatever the clocks'
// offset and drift, the reader's jitter, or its stalls, after which messages that waited for it
// arrive together.
func TestMountRateSlowLinkNoOvershoot(t *testing.T) {
	for _, c := range []struct {
		name string
		l    linkSim
	}{
		{"steady", linkSim{rate: 4e6, delay: 30 * time.Millisecond}},
		{"runner clock ahead, drifting fast", linkSim{rate: 4e6, delay: 30 * time.Millisecond, offset: 1e15, drift: 50e-6}},
		{"runner clock behind, drifting slow", linkSim{rate: 4e6, delay: 30 * time.Millisecond, offset: -1e15, drift: -50e-6}},
		{"reader jitter", linkSim{rate: 12e6, delay: 6 * time.Millisecond, jitter: 5 * time.Millisecond}},
		{"reader stalls", linkSim{rate: 12e6, delay: 6 * time.Millisecond, stalls: everyStall(400*time.Millisecond, time.Second, 10*time.Minute)}},
	} {
		t.Run(c.name, func(t *testing.T) {
			l := c.l
			l.buffer, l.rng = 4<<20, rand.New(rand.NewPCG(1, 2))
			var r downRate
			r.bps = 16e6
			base := time.Now()
			at, worst := time.Duration(0), 0.0
			for at < 10*time.Minute {
				l.pong(&r, base, at)
				for range 8 {
					at = l.send(&r, base, at, 1<<20) // the runner has its next chunk at once
				}
				worst = max(worst, r.bps/l.rate)
				at += 2 * time.Second // and then nothing for a while
			}
			t.Logf("measured %.4f times the link's rate, at most %.4f", r.bps/l.rate, worst)
			if worst > 1.01 {
				t.Fatalf("measured up to %.3f times the link's rate", worst)
			}
			if got := r.bps / l.rate; got < 0.9 {
				t.Fatalf("measured %.3f times the link's rate", got)
			}
		})
	}
}

// A daemon that stalls for seconds now and then, as the bench rig's did for up to 4 s (plan
// §6.8.6), on a fast link and a runner slow on its disk: what the runner sent during a stall
// arrives together after it, as a stretch that measures the stall rather than the link. That
// stretch holds the median until as many bytes have come after it, about as long as the stall
// lasted, so the rate is low during the stalls and as long again at most (20% of the time here);
// the rest of the time it is the link's, and it is never above it.
func TestMountRateDaemonStalls(t *testing.T) {
	l := &linkSim{rate: 12e6, delay: 6 * time.Millisecond, buffer: 4 << 20,
		stalls: everyStall(2*time.Second, 20*time.Second, 10*time.Minute)} // 10% of the time
	var r downRate
	r.bps = 16e6
	base := time.Now()
	var seen []float64
	low := 0
	for at := time.Duration(0); at < 10*time.Minute; at += 300 * time.Millisecond {
		l.pong(&r, base, at)
		l.send(&r, base, at, 1<<20)
		seen = append(seen, r.bps/l.rate)
		if r.bps < 0.9*l.rate {
			low++
		}
	}
	slices.Sort(seen)
	med, high, share := seen[len(seen)/2], seen[len(seen)-1], float64(low)/float64(len(seen))
	t.Logf("measured %.4f times the link's rate at the median, %.4f at most; under 0.9 times it %.1f%% of the time",
		med, high, 100*share)
	if med < 0.98 || high > 1.01 || share > 0.2 {
		t.Fatalf("measured %.3f times the link's rate at the median, %.3f at most; under 0.9 times it %.1f%% of the time",
			med, high, 100*share)
	}
}

// A link that slows from 12 to 2 MB/s under a runner that keeps it busy: the rate follows once the
// link has brought half of rateWindow at its new rate, and is never above the faster rate.
func TestMountRateFollowsASlowerLink(t *testing.T) {
	l := &linkSim{rate: 12e6, delay: 6 * time.Millisecond, buffer: 4 << 20}
	var r downRate
	r.bps = 16e6
	base := time.Now()
	at := time.Duration(0)
	for ; at < 30*time.Second; at += 300 * time.Millisecond {
		l.pong(&r, base, at)
		l.send(&r, base, at, 1<<20)
	}
	if got := r.bps / 12e6; got < 0.99 || got > 1.01 {
		t.Fatalf("measured %.3f times the faster link's rate", got)
	}
	l.rate = 2e6
	slowed, followed := l.free, time.Duration(-1) // the link brings what comes next at 2 MB/s
	for ; at < 60*time.Second; at += 300 * time.Millisecond {
		l.pong(&r, base, at)
		at = l.send(&r, base, at, 1<<20)
		if r.bps > 1.01*12e6 {
			t.Fatalf("measured %.0f B/s", r.bps)
		}
		if followed < 0 && r.bps <= 1.1*l.rate {
			followed = l.arrived - slowed
		}
	}
	t.Logf("followed %v after the link slowed; measured %.4f times its rate", followed, r.bps/l.rate)
	if followed < 0 || followed > 3*time.Second {
		t.Fatalf("followed the slower link after %v", followed)
	}
	if got := r.bps / l.rate; got < 0.98 || got > 1.01 {
		t.Fatalf("measured %.3f times the slower link's rate", got)
	}
}

func everyStall(d, period, until time.Duration) []stall {
	var out []stall
	for at := period; at < until; at += period {
		out = append(out, stall{at, at + d})
	}
	return out
}

// Replies the runner sends one at a time, each found the link idle: small ones are left out, and
// the rate stays what the busy stretches measured.
func TestMountRateIgnoresSmallStretches(t *testing.T) {
	l := &linkSim{rate: 12e6, delay: 6 * time.Millisecond, buffer: 4 << 20, jitter: 3 * time.Millisecond, rng: rand.New(rand.NewPCG(3, 4))}
	var r downRate
	r.bps = 16e6
	base := time.Now()
	at := time.Duration(0)
	l.pong(&r, base, at)
	for range 8 {
		at = l.send(&r, base, at, 1<<20)
	}
	busy := r.bps
	if busy < 0.95*12e6 || busy > 1.01*12e6 {
		t.Fatalf("measured %.0f B/s on a 12 MB/s link", busy)
	}
	// A cold grep, once the link has carried what the runner sent ahead: 16 KiB replies, 40 ms apart.
	at = l.free + time.Second
	for range 1000 {
		at += 40 * time.Millisecond
		l.pong(&r, base, at)
		l.send(&r, base, at, 16<<10)
	}
	if r.bps != busy {
		t.Fatalf("small stretches moved the rate from %.0f to %.0f B/s", busy, r.bps)
	}
}

// A runner that does not stamp its messages (older than the send clock) is measured as before, by
// arrivals while loading; once a stream's messages are stamped, unstamped ones are not counted, and
// a new stream learns its own lag.
func TestMountRateFallsBackWithoutSendClock(t *testing.T) {
	d := newMountDaemon([16]byte{}, testOpen(), 4<<30)
	now := time.Now()
	d.down.observe(now, 0, false)
	for i := range 20 { // 1 MB every 200 ms while loading: 5 MB/s
		d.down.observe(now.Add(time.Duration(i+1)*200*time.Millisecond), 1e6, true)
	}
	if d.down.timed || d.down.bps < 4.5e6 || d.down.bps > 5.5e6 {
		t.Fatalf("an unstamped stream measured %.0f B/s (timed %v), want about 5e6", d.down.bps, d.down.timed)
	}
	l := &linkSim{rate: 12e6, delay: 6 * time.Millisecond, buffer: 4 << 20, offset: time.Hour}
	at := 5 * time.Second
	base := now
	l.sent, l.arrived, l.free = at, at, at
	l.pong(&d.down, base, at)
	for range 4 {
		at = l.send(&d.down, base, at, 1<<20)
	}
	if !d.down.timed || d.down.bps < 0.98*12e6 || d.down.bps > 1.01*12e6 {
		t.Fatalf("a stamped stream measured %.0f B/s (timed %v), want 12e6", d.down.bps, d.down.timed)
	}
	daemonEnd, runnerEnd := net.Pipe()
	defer runnerEnd.Close()
	d.mu.Lock()
	d.attach(daemonEnd, 2)
	timed, bps := d.down.timed, d.down.bps
	d.mu.Unlock()
	if timed || bps < 0.98*12e6 {
		t.Fatalf("a new stream: timed %v, %.0f B/s", timed, bps)
	}
}

// The same, end to end: a fake runner stamps its messages with its own clock and sends them
// through ctl to the daemon's reader.
func TestMountRateFromSendClockEndToEnd(t *testing.T) {
	r := newRig(t, testOpen())
	start := time.Now()
	clock := func() int64 { return int64(time.Since(start)) + 7e15 } // the runner's own origin
	stamped := func(m *mountMessage) *mountMessage { m.Flags |= flagSent; m.Sent = clock(); return m }
	pong := func() int {
		m := stamped(&mountMessage{Type: msgTypePong, Body: &pingBody{Clock: 1}}) // answers no PING
		r.send(t, m)
		return mountHeaderSize + 8
	}
	reply := func(n int) []byte { // to a READ the daemon never asked: read and dropped
		g := fixture("f", 9, unix.S_IFREG|0644, uint64(n)).Gen
		m := stamped(&mountMessage{Type: msgTypeReply, Op: opRead, ID: 1 << 40, Body: &replyBody{Data: make([]byte, n), Gen: &g}})
		b, err := encodeMountMessage(m)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	var expect uint64
	r.d.mu.Lock()
	expect = r.d.stats.bytesDown
	r.d.mu.Unlock()
	measured := func(t *testing.T) (float64, bool) {
		t.Helper()
		r.until(t, func() bool { return r.d.stats.bytesDown >= expect })
		r.d.mu.Lock()
		defer r.d.mu.Unlock()
		return r.d.down.bps, r.d.down.timed
	}

	t.Run("slow disk, fast link", func(t *testing.T) {
		for range 4 {
			expect += uint64(pong())
			time.Sleep(300 * time.Millisecond) // the runner reads its disk
			b := reply(1 << 20)
			expect += uint64(len(b))
			r.sendSlowly(t, b, 0)
		}
		bps, timed := measured(t)
		t.Logf("measured %.0f B/s", bps)
		// Counting the disk's time would put the rate under 1 MiB in 300 ms, 3.5 MB/s. The floor is
		// twice that, which still tells the two apart: what a pipe through ctl reaches under -race
		// depends on the host's load, and a higher floor fails on a busy one.
		if !timed || bps < 7e6 {
			t.Fatalf("measured %.0f B/s (timed %v): the runner's time counted as the link's", bps, timed)
		}
	})

	t.Run("slow link", func(t *testing.T) {
		const rate = 2e6
		r.d.mu.Lock()
		r.d.down.bps = 16e6
		r.d.down.untimed() // the measure starts over, as on a new stream
		r.d.mu.Unlock()
		expect += uint64(pong())
		var bytes int
		var took time.Duration
		for range 4 {
			b := reply(256 << 10)
			began := time.Now()
			r.sendSlowly(t, b, rate)
			took += time.Since(began)
			bytes += len(b)
			expect += uint64(len(b))
		}
		bps, timed := measured(t)
		real := float64(bytes) / took.Seconds() // what the link delivered: at most rate
		t.Logf("measured %.0f B/s on a link that delivered %.0f B/s", bps, real)
		if !timed || bps > 1.02*real || bps < 0.7*real {
			t.Fatalf("measured %.0f B/s (timed %v) on a link that delivered %.0f B/s", bps, timed, real)
		}
	})
}

// sendSlowly writes a message as fragments of 32 KiB, each after its time on a link of rate (if
// not zero).
func (p *testPeer) sendSlowly(t *testing.T, wire []byte, rate float64) {
	t.Helper()
	p.mu.Lock()
	defer p.mu.Unlock()
	for off := 0; off < len(wire); {
		n := min(32<<10, len(wire)-off)
		flag := byte(0)
		if off+n < len(wire) {
			flag = fragmentFlagMore
		}
		if rate > 0 {
			time.Sleep(time.Duration(float64(n) / rate * float64(time.Second)))
		}
		if err := writeFrame(p.Conn, kindMount, append([]byte{flag}, wire[off:off+n]...)); err != nil {
			t.Fatal(err)
		}
		off += n
	}
}
