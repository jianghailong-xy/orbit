package mountfs

import (
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestHistBuckets(t *testing.T) {
	var h Hist
	for _, d := range []time.Duration{0, time.Microsecond, 2 * time.Microsecond, 3 * time.Microsecond, time.Millisecond, time.Hour} {
		h.add(d)
	}
	// 0 and 1 µs in bucket 0, 2 and 3 µs in bucket 1, 1 ms (1000 µs) in bucket 9, an hour in the last.
	want := map[int]uint64{0: 2, 1: 2, 9: 1, HistBuckets - 1: 1}
	for i, n := range h {
		if n != want[i] {
			t.Fatalf("bucket %d holds %d, want %d (%v)", i, n, want[i], h)
		}
	}
}

// Every request the runner serves is timed in its queue, its work and its reply's wait in the
// stream's queue; PONGs and drains are counted; the totals are logged once when the mount ends.
// A request is timed when it is counted and lands in the histogram, not when its time is nonzero:
// Windows' monotonic clock is coarse enough that a fast local request measures 0 ns there.
func TestServerStats(t *testing.T) {
	root := t.TempDir()
	put(t, root, "f", "hello")
	var mu sync.Mutex
	var logged []string
	d := daemon(t, Config{Root: root, Logf: func(f string, a ...any) {
		mu.Lock()
		defer mu.Unlock()
		if strings.HasPrefix(f, "mount stats: ") {
			logged = append(logged, string(a[0].([]byte)))
		}
	}})
	d.ask(OpGetattr, RequestBody{Path: Path{"f"}}, OK)
	d.ask(OpRead, RequestBody{Path: Path{"f"}, Size: 5}, OK)
	d.ask(OpRead, RequestBody{Path: Path{"f"}, Size: 5}, OK)
	d.ask(OpCreate, RequestBody{Name: "g", Mode: 0644}, OK)
	d.ping()

	st := d.s.Stats()
	for op, n := range map[string]uint64{"GETATTR": 1, "READ": 2, "CREATE": 1} {
		o := st.Ops[op]
		if o.Count != n || o.QueueNs < 0 || o.WorkNs < 0 || o.OutNs < 0 {
			t.Fatalf("%s: %+v, want %d timed requests", op, o, n)
		}
		if total := histTotal(o.Hist); total != n {
			t.Fatalf("%s: histogram holds %d, want %d", op, total, n)
		}
	}
	if st.PongCount != 1 || st.PongNs < 0 || histTotal(st.PongHist) != 1 || st.Drains == 0 || st.OutPeakBytes == 0 {
		t.Fatalf("stats %+v", st)
	}

	d.s.Close()
	mu.Lock()
	defer mu.Unlock()
	if len(logged) != 1 {
		t.Fatalf("logged %d stats lines, want 1", len(logged))
	}
	var back Stats
	if err := json.Unmarshal([]byte(logged[0]), &back); err != nil || back.MountID != st.MountID || back.Ops["READ"].Count != 2 {
		t.Fatalf("logged %s (%v)", logged[0], err)
	}
}

func histTotal(h Hist) (n uint64) {
	for _, c := range h {
		n += c
	}
	return n
}
