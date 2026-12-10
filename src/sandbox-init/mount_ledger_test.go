package main

import (
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func TestParseLedger(t *testing.T) {
	for _, c := range []struct {
		name  string
		text  string
		want  []unappliedEntry
		known bool
	}{
		{"no header", "", nil, false},
		{"broken", ledgerBroken + "j 1 10 \"a\"\n", nil, false},
		{"empty", ledgerHeader, []unappliedEntry{}, true},
		{"pending, dispatched and applied", ledgerHeader +
			"j 1 10 \"a\"\nd 1 7\nj 2 9 \"b c\"\nj 3 15 \"new\\nline\"\nd 2 8\na 1\n",
			[]unappliedEntry{{ID: 8, Path: "b c"}, {Path: "new\nline"}}, true},
		{"torn last line", ledgerHeader + "j 1 10 \"a\"\nj 2 10 \"b", []unappliedEntry{{Path: "a"}}, true},
		{"garbage", ledgerHeader + "q 1\n", nil, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			got, known := parseLedger(strings.NewReader(c.text))
			if known != c.known || (c.known && !reflect.DeepEqual(got, c.want)) {
				t.Fatalf("parseLedger = %+v, %v; want %+v, %v", got, known, c.want, c.known)
			}
		})
	}
}

func TestMountLedgerTrimsOnlyWhenEmptyAndLarge(t *testing.T) {
	f, err := os.Create(filepath.Join(t.TempDir(), "x.lost.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	l := newMountLedger(f)
	long := strings.Repeat("p", 4000)
	var seq uint64
	for l.off < ledgerTrimAt {
		seq++
		l.journalled(seq, opCreate, long)
		l.dispatched(seq, seq)
		l.flush()
	}
	for s := uint64(1); s <= seq; s++ {
		l.applied(s)
	}
	l.empty()
	l.flush()
	if st, _ := f.Stat(); st.Size() != int64(len(ledgerHeader)) {
		t.Fatalf("after the journal emptied the ledger holds %d bytes", st.Size())
	}
	l.journalled(seq+1, opCreate, "after")
	l.flush()
	f.Seek(0, 0)
	if got, known := parseLedger(f); !known || len(got) != 1 || got[0].Path != "after" {
		t.Fatalf("after a trim: %+v, %v", got, known)
	}
}

// The ledger names what the journal holds whenever the daemon may be killed: after any answer, and
// whether or not the entry has an id yet.
func TestMountLedgerFollowsJournal(t *testing.T) {
	r := newRig(t, testOpen())
	f, err := os.Create(filepath.Join(t.TempDir(), "x.lost.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	r.d.mu.Lock()
	r.d.ledger = newMountLedger(f)
	r.d.mu.Unlock()
	enableWB(t, r)
	read := func() []unappliedEntry {
		t.Helper()
		b, err := os.ReadFile(f.Name())
		if err != nil {
			t.Fatal(err)
		}
		got, known := parseLedger(strings.NewReader(string(b)))
		if !known {
			t.Fatalf("the ledger is not a list: %q", b)
		}
		return got
	}
	create := func(name string) {
		r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte(name+"\x00")...), 0)
	}

	create("f1")
	create("f2")
	q1, q2 := r.req(t, opCreate), r.req(t, opCreate)
	if got, want := read(), []unappliedEntry{{ID: q1.ID, Path: "f1"}, {ID: q2.ID, Path: "f2"}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("ledger = %+v, want %+v", got, want)
	}
	f1 := fixture("f1", 10, unix.S_IFREG|0644, 0)
	r.reply(t, q1, &replyBody{Attrs: &f1.Attrs, Gen: &f1.Gen})
	r.until(t, func() bool { return len(r.d.journal) == 1 })

	// Answered while the link is down: in the ledger before it has an id.
	r.Close()
	r.until(t, func() bool { return r.d.stream == nil })
	create("f3")
	r.d.mu.Lock()
	want := r.d.collectUnappliedLocked()
	r.d.mu.Unlock()
	if got := read(); !reflect.DeepEqual(got, want) || len(got) != 2 || got[1] != (unappliedEntry{Path: "f3"}) {
		t.Fatalf("ledger = %+v, journal = %+v", got, want)
	}

	r.reattach(t, 2)
	rq2, rq3 := r.req(t, opCreate), r.req(t, opCreate)
	if got := read(); len(got) != 2 || got[1] != (unappliedEntry{ID: rq3.ID, Path: "f3"}) {
		t.Fatalf("after the reattach the ledger = %+v", got)
	}
	f2, f3 := fixture("f2", 11, unix.S_IFREG|0644, 0), fixture("f3", 12, unix.S_IFREG|0644, 0)
	r.reply(t, rq2, &replyBody{Attrs: &f2.Attrs, Gen: &f2.Gen})
	r.reply(t, rq3, &replyBody{Attrs: &f3.Attrs, Gen: &f3.Gen})
	r.until(t, func() bool { return len(r.d.journal) == 0 })
	if got := read(); len(got) != 0 {
		t.Fatalf("every change was applied, yet the ledger names %+v", got)
	}
}

// ctl gives the daemon's final list when there is one, the ledger's once the daemon is gone, and
// nothing final while it runs.
func TestReadLostListFallsBackToLedger(t *testing.T) {
	vol := t.TempDir()
	dir, err := openRecords(vol)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	id := strings.Repeat("ab", 16)
	write := func(name, text string) {
		if err := os.WriteFile(filepath.Join(vol, "orbit", "mounts", id+name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(".lost.json", "")
	write(".lost.log", ledgerHeader+"j 1 10 \"a\"\nd 1 5\nj 2 10 \"b\"\nd 2 6\na 1\n")
	if _, known := readLostList(dir, id, true); known {
		t.Fatal("a running daemon's ledger was taken as its final list")
	}
	if got, known := readLostRecord(dir, id); !known || !reflect.DeepEqual(got, []unappliedEntry{{ID: 6, Path: "b"}}) {
		t.Fatalf("a gone daemon's ledger gave %+v, %v", got, known)
	}
	write(".lost.json", `{"final":true,"unapplied":[{"id":9,"path":"c"}]}`)
	if got, known := readLostList(dir, id, true); !known || !reflect.DeepEqual(got, []unappliedEntry{{ID: 9, Path: "c"}}) {
		t.Fatalf("the final list gave %+v, %v", got, known)
	}
	removeLostRecords(dir, id)
	if _, known := readLostRecord(dir, id); known {
		t.Fatal("a list is left after removeLostRecords")
	}
}
