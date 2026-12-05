//go:build darwin

package mountfs

import (
	"encoding/json"
	"fmt"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// The measurements RUN-MAC reports (plan §6.3.8, §6.11): D, the Mac's term of the staleness bound,
// and what one sweep of a 100,000-entry tree costs. They assert only that every change arrives;
// the figures are logged, and the line that starts with "MOUNT-MAC-RESULT" carries them as JSON.

// A changeLog records when each CHANGE item reached the daemon's side of the link.
type changeLog struct {
	mu   sync.Mutex
	seen map[string][]changeSeen
}

type changeSeen struct {
	at   time.Time
	kind int
	may  bool
}

// listen reads every message the runner sends, from now on, and records each CHANGE item with
// the time it arrived. The link has no latency, so that is when the runner sent it. It also keeps
// the stream up: the runner takes one that brings nothing for its liveness limit as lost, and the
// test relay gives up a read after 8 s, so a GETATTR of the root goes every 2 s. A PING would
// drain the watcher and so cut D short; a GETATTR drains nothing. From here on listen owns d.
func listen(d *fakeDaemon) *changeLog {
	l := &changeLog{seen: map[string][]changeSeen{}}
	link := d.link
	stop := make(chan struct{})
	go func() {
		tick := time.NewTicker(2 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-stop:
				return
			case <-tick.C:
				if writeMessage(link, d.makeRequest(OpGetattr, RequestBody{})) != nil {
					return
				}
			}
		}
	}()
	go func() {
		defer close(stop)
		for {
			w, err := readWire(link)
			if err != nil {
				return
			}
			at := time.Now()
			m, err := DecodeMessage(w)
			if err != nil {
				continue
			}
			if b, ok := m.Body.(*ChangeBody); ok {
				l.mu.Lock()
				for _, c := range b.Changes {
					k := keyOf(c.Path)
					l.seen[k] = append(l.seen[k], changeSeen{at: at, kind: c.Kind, may: c.MayChanged})
				}
				l.mu.Unlock()
			}
		}
	}()
	return l
}

// A change is one change made on the runner: when the call that made it began and returned, and
// what the daemon must be told of it.
type change struct {
	began, done time.Time
	want        []want
}

type want struct {
	path string
	ok   func(changeSeen) bool
}

func served(s changeSeen) bool   { return s.kind == EntryServed }
func contents(s changeSeen) bool { return s.kind == EntryServed && s.may }
func gone(s changeSeen) bool     { return s.kind == changeGone }

// delay is D for one change: from the call's return to the last of the CHANGE items it needs,
// or false while one has not arrived.
func (l *changeLog) delay(c change) (time.Duration, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	var last time.Time
	for _, w := range c.want {
		found := false
		for _, s := range l.seen[w.path] {
			if s.at.After(c.began) && w.ok(s) {
				if s.at.After(last) {
					last = s.at
				}
				found = true
				break
			}
		}
		if !found {
			return 0, false
		}
	}
	return max(0, last.Sub(c.done)), true
}

// await waits for every change to arrive, and returns their delays.
func (l *changeLog) await(t *testing.T, cs []change, limit time.Duration) []time.Duration {
	t.Helper()
	deadline := time.Now().Add(limit)
	out := make([]time.Duration, len(cs))
	for i := 0; i < len(cs); {
		if d, ok := l.delay(cs[i]); ok {
			out[i] = d
			i++
			continue
		}
		if time.Now().After(deadline) {
			t.Fatalf("change %d of %d never arrived: %+v", i+1, len(cs), cs[i].want[0].path)
		}
		time.Sleep(2 * time.Millisecond)
	}
	return out
}

type dRow struct {
	Kind  string  `json:"kind"`
	Mode  string  `json:"mode"`
	N     int     `json:"n"`
	P50ms float64 `json:"p50Ms"`
	P99ms float64 `json:"p99Ms"`
	MaxMs float64 `json:"maxMs"`
}

func rowOf(kind, mode string, ds []time.Duration) dRow {
	s := slices.Clone(ds)
	slices.Sort(s)
	at := func(q float64) float64 {
		i := int(math.Ceil(q*float64(len(s)))) - 1
		return float64(s[max(0, i)].Microseconds()) / 1000
	}
	return dRow{Kind: kind, Mode: mode, N: len(s), P50ms: at(0.50), P99ms: at(0.99), MaxMs: at(1)}
}

// timed makes one change and returns when its call began and returned.
func timed(t *testing.T, f func() error) (time.Time, time.Time) {
	t.Helper()
	began := time.Now()
	mustOK(t, f())
	return began, time.Now()
}

func writeFile(path, data string) func() error {
	return func() error { return os.WriteFile(path, []byte(data), 0644) }
}

// TestMountMacStalenessD measures D on the runner it runs on (§6.3.8): the time from a change
// finishing on the runner to the runner sending its CHANGE, for a create, a modify, a rename and
// a delete, one at a time (200 of each, 0 to 120 ms apart, so that some fall inside FSEvents'
// 50 ms latency and some after a quiet period) and in a burst of 10,000 made as fast as one
// process can. Nothing pings: what is measured is the stream as the watcher drives it.
func TestMountMacStalenessD(t *testing.T) {
	const singles, burst = 200, 10000
	root := t.TempDir()
	mkdir(t, root, "s")
	for i := 0; i < singles; i++ {
		for _, p := range []string{"m", "r", "d"} {
			put(t, root, fmt.Sprintf("s/%s-%d", p, i), "settled")
		}
	}
	d := daemon(t, Config{Root: root})
	d.ask(OpTree, RequestBody{}, OK)
	log := listen(d)
	time.Sleep(time.Second) // past W and the coarse settle, so no settled CHANGE is still due
	var rows []dRow
	rng := rand.New(rand.NewSource(1))
	one := func(kind string, mk func(i int) change) {
		ds := make([]time.Duration, 0, singles)
		for i := 0; i < singles; i++ {
			time.Sleep(time.Duration(rng.Intn(120)) * time.Millisecond)
			ds = append(ds, log.await(t, []change{mk(i)}, 30*time.Second)...)
		}
		rows = append(rows, rowOf(kind, "single", ds))
	}
	s := func(name string, i int) string { return fmt.Sprintf("s/%s-%d", name, i) }
	at := func(rel string) string { return filepath.Join(root, rel) }
	one("create", func(i int) change {
		p := s("c", i)
		b, e := timed(t, writeFile(at(p), "new"))
		return change{b, e, []want{{p, served}}}
	})
	one("modify", func(i int) change {
		p := s("m", i)
		b, e := timed(t, writeFile(at(p), "modified"))
		return change{b, e, []want{{p, contents}}}
	})
	one("rename", func(i int) change {
		p, q := s("r", i), s("r", i)+"-renamed"
		b, e := timed(t, func() error { return os.Rename(at(p), at(q)) })
		return change{b, e, []want{{p, gone}, {q, served}}}
	})
	one("delete", func(i int) change {
		p := s("d", i)
		b, e := timed(t, func() error { return os.Remove(at(p)) })
		return change{b, e, []want{{p, gone}}}
	})

	mkdir(t, root, "b")
	bursts := func(kind string, mk func(i int) change) {
		cs := make([]change, burst)
		for i := range cs {
			cs[i] = mk(i)
		}
		rows = append(rows, rowOf(kind, "burst", log.await(t, cs, 5*time.Minute)))
		time.Sleep(time.Second)
	}
	b := func(name string, i int) string { return fmt.Sprintf("b/%s-%d", name, i) }
	bursts("create", func(i int) change {
		p := b("f", i)
		bg, e := timed(t, writeFile(at(p), "new"))
		return change{bg, e, []want{{p, served}}}
	})
	bursts("modify", func(i int) change {
		p := b("f", i)
		bg, e := timed(t, writeFile(at(p), "modified"))
		return change{bg, e, []want{{p, contents}}}
	})
	bursts("rename", func(i int) change {
		p, q := b("f", i), b("g", i)
		bg, e := timed(t, func() error { return os.Rename(at(p), at(q)) })
		return change{bg, e, []want{{p, gone}, {q, served}}}
	})
	bursts("delete", func(i int) change {
		p := b("g", i)
		bg, e := timed(t, func() error { return os.Remove(at(p)) })
		return change{bg, e, []want{{p, gone}}}
	})

	worst := 0.0
	for _, r := range rows {
		t.Logf("D %-6s %-6s n=%-5d p50 %8.1f ms  p99 %8.1f ms  max %8.1f ms", r.Kind, r.Mode, r.N, r.P50ms, r.P99ms, r.MaxMs)
		worst = max(worst, r.MaxMs)
	}
	bound := math.Ceil((2000+worst)/500) * 500 / 1000
	t.Logf("D at most %.1f ms: the Mac's staleness bound is 2 s + D, rounded up to the next half second: %.1f s", worst, bound)
	var uts unix.Utsname
	_ = unix.Uname(&uts)
	out, _ := json.Marshal(map[string]any{"d": rows, "dMaxMs": worst, "macBoundS": bound,
		"darwin": unix.ByteSliceToString(uts.Release[:]), "machine": unix.ByteSliceToString(uts.Machine[:])})
	t.Logf("MOUNT-MAC-RESULT %s", out)
}

// TestMountMacSweepCost reports what one sweep (§6.3.8) of a tree of 100,000 entries costs in CPU
// time on the runner it runs on: 100 directories of 999 files, swept at the sweep's own rate
// (5,000 entries a second, §4) with nothing changed.
func TestMountMacSweepCost(t *testing.T) {
	const dirs, files = 100, 999
	root := t.TempDir()
	for i := 0; i < dirs; i++ {
		dir := filepath.Join(root, fmt.Sprintf("d%03d", i))
		mustOK(t, os.Mkdir(dir, 0755))
		for j := 0; j < files; j++ {
			mustOK(t, os.WriteFile(filepath.Join(dir, fmt.Sprintf("f%03d", j)), []byte("x"), 0644))
		}
	}
	d := daemon(t, Config{Root: root})
	tree := d.ask(OpTree, RequestBody{}, OK).Tree
	if len(tree) < dirs*(files+1) {
		t.Fatalf("the tree has %d entries", len(tree))
	}
	listen(d)                   // keep the stream up and drained; nothing is sent while nothing changes
	time.Sleep(3 * time.Second) // past every settle, and the walk budget's debt from TREE
	var before, after unix.Rusage
	mustOK(t, unix.Getrusage(unix.RUSAGE_SELF, &before))
	start := time.Now()
	d.s.startScan(false)
	d.s.kick()
	for {
		d.s.mu.Lock()
		done := d.s.scan == nil
		d.s.mu.Unlock()
		if done {
			break
		}
		if time.Since(start) > 3*time.Minute {
			t.Fatal("the sweep did not finish")
		}
		time.Sleep(50 * time.Millisecond)
	}
	wall := time.Since(start)
	mustOK(t, unix.Getrusage(unix.RUSAGE_SELF, &after))
	cpu := func(r unix.Rusage) time.Duration {
		return time.Duration(r.Utime.Nano() + r.Stime.Nano())
	}
	user := time.Duration(after.Utime.Nano() - before.Utime.Nano())
	sys := time.Duration(after.Stime.Nano() - before.Stime.Nano())
	total := cpu(after) - cpu(before)
	t.Logf("sweep of %d entries: wall %.1f s, CPU %.2f s (user %.2f s, system %.2f s), %.1f ms of CPU per 1,000 entries",
		len(tree), wall.Seconds(), total.Seconds(), user.Seconds(), sys.Seconds(), float64(total.Milliseconds())*1000/float64(len(tree)))
	out, _ := json.Marshal(map[string]any{"sweepEntries": len(tree), "sweepWallS": wall.Seconds(), "sweepCpuS": total.Seconds(),
		"sweepUserS": user.Seconds(), "sweepSystemS": sys.Seconds()})
	t.Logf("MOUNT-MAC-RESULT %s", out)
}
