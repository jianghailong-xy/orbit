package main

import (
	"io"
	"sync"
	"time"
)

// link is one direction of the link model (plan section 6.9): one ordered byte stream with a throughput limit
// (bytes leave the sender at `rate`) and a fixed one-way delay after that. Pipelined messages overlap, and bulk
// transfers pay for their bytes. A stall holds delivery; a cut drops everything from then on.
type link struct {
	mu        sync.Mutex
	cond      *sync.Cond
	delay     time.Duration
	rate      float64 // bytes per second; 0 is unlimited
	q         []linkItem
	qBytes    int
	busyUntil time.Time // when the last queued byte leaves the sender
	stallTill time.Time
	cut       bool
	closed    bool
	bytes     uint64
}

type linkItem struct {
	b  []byte
	at time.Time
}

const (
	linkChunk      = 32 << 10
	linkQueueBytes = 8 << 20               // what the path may hold before the sender blocks
	linkBacklog    = 20 * time.Millisecond // how far ahead of the rate a sender may queue
)

func newLink(delay time.Duration, rate float64) *link {
	l := &link{delay: delay, rate: rate}
	l.cond = sync.NewCond(&l.mu)
	return l
}

func (l *link) Write(p []byte) (int, error) {
	n := len(p)
	for len(p) > 0 {
		c := len(p)
		if c > linkChunk {
			c = linkChunk
		}
		b := make([]byte, c)
		copy(b, p[:c])
		p = p[c:]
		l.mu.Lock()
		for !l.cut && !l.closed {
			now := time.Now()
			if l.qBytes > linkQueueBytes {
				l.cond.Wait()
				continue
			}
			if ahead := l.busyUntil.Sub(now); ahead > linkBacklog {
				l.mu.Unlock()
				time.Sleep(ahead - linkBacklog)
				l.mu.Lock()
				continue
			}
			break
		}
		if l.cut || l.closed {
			l.mu.Unlock()
			continue // a cut link takes the bytes and loses them
		}
		dep := time.Now()
		if l.busyUntil.After(dep) {
			dep = l.busyUntil
		}
		if l.rate > 0 {
			dep = dep.Add(time.Duration(float64(c) / l.rate * float64(time.Second)))
		}
		l.busyUntil = dep
		l.q = append(l.q, linkItem{b, dep.Add(l.delay)})
		l.qBytes += c
		l.bytes += uint64(c)
		l.cond.Broadcast()
		l.mu.Unlock()
	}
	return n, nil
}

// pump delivers to dst in order, each chunk no earlier than its arrival time.
func (l *link) pump(dst io.Writer) {
	for {
		l.mu.Lock()
		for len(l.q) == 0 && !l.closed {
			l.cond.Wait()
		}
		if l.closed {
			l.mu.Unlock()
			return
		}
		it := l.q[0]
		l.mu.Unlock()
		for {
			l.mu.Lock()
			at := it.at
			if l.stallTill.After(at) {
				at = l.stallTill
			}
			cut := l.cut
			l.mu.Unlock()
			d := time.Until(at)
			if cut || d <= 0 {
				break
			}
			time.Sleep(d)
		}
		l.mu.Lock()
		l.q = l.q[1:]
		l.qBytes -= len(it.b)
		cut := l.cut
		l.cond.Broadcast()
		l.mu.Unlock()
		if cut {
			continue
		}
		if _, err := dst.Write(it.b); err != nil {
			l.mu.Lock()
			l.closed = true
			l.cond.Broadcast()
			l.mu.Unlock()
			return
		}
	}
}

func (l *link) stall(d time.Duration) {
	l.mu.Lock()
	l.stallTill = time.Now().Add(d)
	l.mu.Unlock()
}

func (l *link) cutNow() {
	l.mu.Lock()
	l.cut = true
	l.cond.Broadcast()
	l.mu.Unlock()
}
