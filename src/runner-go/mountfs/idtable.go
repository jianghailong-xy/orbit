package mountfs

import (
	"context"
	"crypto/sha256"
	"sync"
)

// The id table (plan §6.4.2): per mount, in the runner's memory, mutating requests only. It is
// what makes a resend after a reattach an answer from memory and never a second application.

// An idEntry is one mutating request the daemon may still ask about.
type idEntry struct {
	digest  [32]byte
	started bool // applying: a CANCEL no longer stops it
	done    bool
	errno   Errno              // reply errno once done: OK means applied, EINTR means cancelled/not applied
	reply   []byte             // the encoded REPLY once done: an errno and attributes, never data
	asked   uint64             // the attach epoch that last asked for the reply
	cancel  context.CancelFunc // ends the wait of a request not yet applying
}

type idTable struct {
	mu      sync.Mutex
	entries map[uint64]*idEntry
	digests map[uint64][32]byte
	floor   uint64
	highest uint64
	window  int
}

func newIDTable() *idTable {
	return &idTable{entries: map[uint64]*idEntry{}, digests: map[uint64][32]byte{}, window: IDTableWindow}
}

func (t *idTable) setWindow(n int) {
	t.mu.Lock()
	if n > t.window {
		t.window = n
	}
	t.mu.Unlock()
}

// requestDigest is the SHA-256 of a request as sent, without the header's floor and seq, which a
// resend of the same request carries anew.
func requestDigest(wire []byte) [32]byte {
	h := sha256.New()
	h.Write(wire[:16])
	h.Write(wire[32:])
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}

// noteFloor takes the floor every daemon message carries and drops the entries below it.
func (t *idTable) noteFloor(floor uint64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if floor <= t.floor {
		return
	}
	t.floor = floor
	for id := range t.entries {
		if id < floor {
			delete(t.entries, id)
			delete(t.digests, id)
		}
	}
}

// noteSeen records the id of a non-mutating request: only the highest id seen matters.
func (t *idTable) noteSeen(id uint64) {
	t.mu.Lock()
	if id > t.highest {
		t.highest = id
	}
	t.mu.Unlock()
}

func (t *idTable) highestSeen() uint64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.highest
}

// admit applies §6.4.2's five rules to a mutating request that arrived on the stream of the given
// epoch. A new id gets an entry and isNew; a known id returns its stored reply if it is done, or
// nil while it is still in progress, in which case its reply goes out when it is ready. A
// protocol error ends the mount.
func (t *idTable) admit(id uint64, digest [32]byte, epoch uint64, cancel context.CancelFunc) (isNew bool, stored []byte, err error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	duplicate, err := checkMutatingIDWindow(id, t.floor, t.highest, t.digests, digest, t.window)
	if err != nil {
		return false, nil, err
	}
	if duplicate {
		e := t.entries[id]
		if e.done {
			return false, e.reply, nil
		}
		e.asked = epoch
		return false, nil, nil
	}
	t.entries[id] = &idEntry{digest: digest, asked: epoch, cancel: cancel}
	t.digests[id] = digest
	t.highest = id
	return true, nil, nil
}

// begin marks a request as applying. It returns false when a CANCEL got there first.
func (t *idTable) begin(id uint64, ctx context.Context) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	if ctx.Err() != nil {
		return false
	}
	if e := t.entries[id]; e != nil {
		e.started = true
	}
	return true
}

// cancelRequest is CANCEL (§6.4.4): it stops a request that is not applying yet and is ignored
// otherwise.
func (t *idTable) cancelRequest(id uint64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if e := t.entries[id]; e != nil && !e.started && !e.done && e.cancel != nil {
		e.cancel()
	}
}

// finish enters a request as done with its reply and returns the epoch that is waiting for it.
// ok is false when the daemon's floor has passed the id: nobody waits for the reply any more.
func (t *idTable) finish(id uint64, reply []byte, errno Errno) (asked uint64, ok bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	e := t.entries[id]
	if e == nil {
		return 0, false
	}
	e.done, e.reply, e.errno = true, reply, errno
	return e.asked, true
}

// status reports whether a mutating id finished on the runner and with what errno. An id below the
// daemon's floor was already acknowledged to the daemon before the mount ended.
func (t *idTable) status(id uint64) (done bool, errno Errno) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if id < t.floor {
		return true, OK
	}
	e := t.entries[id]
	if e == nil || !e.done {
		return false, OK
	}
	return true, e.errno
}
