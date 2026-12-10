package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Each FUSE request is split into local, freshness, room and runner time; each request to the
// runner is timed to its last reply; cache, PONG and byte counters move; the socket serves it all.
func TestMountStats(t *testing.T) {
	f := fixture("f", 2, unix.S_IFREG|0644, 3)
	r := newRig(t, testOpen(), f)
	ino := r.lookup(t, 1, "f")
	fh := r.openFile(t, ino, 0)

	// A read the runner answers 20 ms late, then the same read from the cache.
	id := r.issue(t, fRead, ino, rwBody(fh, 0, 3, nil))
	q := r.req(t, opBulkread)
	time.Sleep(20 * time.Millisecond)
	r.reply(t, q, &replyBody{Bulk: []bulkResult{{Name: "f", Gen: f.Gen, Data: []byte("abc")}}})
	if string(r.answer(t, id, 0)) != "abc" || string(r.call(t, fRead, ino, rwBody(fh, 0, 3, nil), 0)) != "abc" {
		t.Fatal("wrong bytes")
	}

	// A GETATTR that waits for freshness: the view goes stale, and a PONG comes 20 ms later.
	r.trust(t, nil, false)
	r.autoPong.Store(false)
	r.d.mu.Lock()
	r.d.confirmed = time.Time{}
	r.d.mu.Unlock()
	gid := r.issue(t, fGetattr, ino, nil)
	r.held(t)
	time.Sleep(20 * time.Millisecond)
	r.autoPong.Store(true)
	r.d.mu.Lock()
	r.d.tick()
	r.d.mu.Unlock()
	g := r.req(t, opGetattr)
	r.reply(t, g, &replyBody{Attrs: &f.Attrs, Gen: &f.Gen})
	r.answer(t, gid, 0)

	r.d.mu.Lock()
	st := r.d.statsJSON()
	r.d.mu.Unlock()
	read, getattr := st.Fuse["READ"], st.Fuse["GETATTR"]
	if read.Count != 2 || read.RunnerNs < int64(20*time.Millisecond) || read.LocalNs <= 0 || read.TotalNs < read.RunnerNs {
		t.Fatalf("READ %+v", read)
	}
	if getattr.Count != 1 || getattr.FreshNs < int64(20*time.Millisecond) || getattr.RunnerNs <= 0 {
		t.Fatalf("GETATTR %+v", getattr)
	}
	if b := st.Runner["BULKREAD"]; b.Count != 1 || b.RttNs < int64(20*time.Millisecond) {
		t.Fatalf("BULKREAD %+v", b)
	}
	if st.Runner["TREE"].Count != 1 || st.TreeEntries != 2 || st.CacheHits != 1 || st.CacheMisses != 1 || st.BulkRequests != 1 ||
		st.BulkNames != 1 || st.PongCount == 0 || st.BytesUp == 0 || st.BytesDown == 0 || st.MemoryLimitBytes != 4<<30 {
		t.Fatalf("stats %+v", st)
	}

	var nonce [8]byte
	rand.Read(nonce[:])
	ln, err := net.Listen("unix", fmt.Sprintf("@orbit-mount-stats-test-%x", nonce))
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go r.d.serveStats(ln)
	c, err := net.Dial("unix", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	b, err := io.ReadAll(c)
	var served mountStatsJSON
	if err != nil || json.Unmarshal(b, &served) != nil || served.Fuse["READ"].Count != 2 || served.Runner["BULKREAD"].Count != 1 {
		t.Fatalf("served %s (%v)", b, err)
	}
}

func TestLatencyHist(t *testing.T) {
	var h latencyHist
	for _, d := range []time.Duration{0, time.Microsecond, 2 * time.Microsecond, 3 * time.Microsecond, time.Millisecond, time.Hour} {
		h.add(d)
	}
	want := map[int]uint64{0: 2, 1: 2, 9: 1, histBuckets - 1: 1}
	for i, n := range h {
		if n != want[i] {
			t.Fatalf("bucket %d holds %d, want %d (%v)", i, n, want[i], h)
		}
	}
}
