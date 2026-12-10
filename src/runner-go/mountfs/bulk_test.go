//go:build linux || windows

package mountfs

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// enableBatches turns write-behind on as a W4 daemon would and checks the runner says, in its
// enabling DRAIN(0), that it takes batches.
func enableBatches(t *testing.T, d *fakeDaemon) {
	t.Helper()
	d.s.PeerFeatures([]string{FeatureMkdirGeneration, FeatureWriteBehind})
	en := d.until(MsgTypeDrain)
	if en.ID != 0 || en.Seq != batchLevel {
		t.Fatalf("enabling DRAIN id %d seq %d, want id 0 seq %d", en.ID, en.Seq, batchLevel)
	}
}

// A BULKWRITE is applied entry by entry with every check a single CREATE, WRITE and SETATTR get, and
// its reply names each entry's result; a refused entry does not stop the ones after it, and each
// refusal is named, by its path, in what the command's drain reports.
func TestMountBulkwritePerEntryResults(t *testing.T) {
	d := daemon(t, Config{})
	root := d.s.cfg.Root
	put(t, root, "taken.txt", "before")
	enableBatches(t, d)
	cursor := d.s.RefusalCursor()

	mtime := int64(4_000_000_000_000_000_000)
	r := d.ask(OpBulkwrite, RequestBody{Puts: []BulkPut{
		{Name: "a.txt", Mode: 0o644, Exclusive: true, Data: []byte("hello"),
			Valid: SetattrMtime, MtimeKind: TimeValue, Mtime: mtime},
		{Name: ".claude", Mode: 0o644, Exclusive: true, Data: []byte("denied")}, // a denied path (E-rules)
		{Name: "taken.txt", Mode: 0o644, Exclusive: true, Data: []byte("x")},    // O_EXCL on an existing name
		{Name: "ro.txt", Mode: 0o644, Exclusive: true, Data: []byte("kept"),
			Valid: SetattrMode, SetMode: 0o444}, // a mode that takes the owner's write away
		{Name: "empty.txt", Mode: 0o600, Exclusive: true},
	}}, OK)
	want := []Errno{OK, EACCES, EEXIST, EPERM, OK}
	if len(r.Results) != len(want) {
		t.Fatalf("%d results, want %d", len(r.Results), len(want))
	}
	for i, w := range want {
		if Errno(r.Results[i].Errno) != w {
			t.Fatalf("entry %d: errno %d, want %d", i, r.Results[i].Errno, w)
		}
	}
	a := r.Results[0]
	if a.Attrs == nil || a.Gen == nil || a.Attrs.Size != 5 || a.Attrs.Mtime != mtime || a.Gen.Size != 5 {
		t.Fatalf("a.txt's result: %+v %+v", a.Attrs, a.Gen)
	}
	for name, content := range map[string]string{"a.txt": "hello", "taken.txt": "before", "ro.txt": "kept", "empty.txt": ""} {
		got, err := os.ReadFile(filepath.Join(root, name))
		mustOK(t, err)
		if string(got) != content {
			t.Fatalf("%s holds %q, want %q", name, got, content)
		}
	}
	if _, err := os.Lstat(filepath.Join(root, ".claude")); err == nil {
		t.Fatal("a refused entry was created")
	}

	refused := d.s.RefusalsSince(cursor)
	var paths []string
	for _, c := range refused {
		paths = append(paths, fmt.Sprintf("%s:%d", c.Path, c.Errno))
	}
	if got := strings.Join(paths, ","); got != fmt.Sprintf(".claude:%d,taken.txt:%d,ro.txt:%d", EACCES, EEXIST, EPERM) {
		t.Fatalf("refusals %s", got)
	}
}

// A BULKUNLINK removes each name it can and names the ones it cannot.
func TestMountBulkunlinkPerEntryResults(t *testing.T) {
	d := daemon(t, Config{})
	root := d.s.cfg.Root
	mustOK(t, os.Mkdir(filepath.Join(root, "d"), 0o755))
	for _, n := range []string{"x1", "x2", "x3"} {
		put(t, root, filepath.Join("d", n), n)
	}
	mustOK(t, os.Mkdir(filepath.Join(root, "d", "sub"), 0o755))
	enableBatches(t, d)
	cursor := d.s.RefusalCursor()
	r := d.ask(OpBulkunlink, RequestBody{Path: Path{"d"}, Unlinks: []BulkUnlink{
		{Name: "x1"}, {Name: "gone"}, {Name: "sub"}, {Name: "x3"},
	}}, OK)
	want := []Errno{OK, ENOENT, EISDIR, OK}
	for i, w := range want {
		if Errno(r.Results[i].Errno) != w {
			t.Fatalf("entry %d: errno %d, want %d", i, r.Results[i].Errno, w)
		}
	}
	names, err := os.ReadDir(filepath.Join(root, "d"))
	mustOK(t, err)
	var left []string
	for _, n := range names {
		left = append(left, n.Name())
	}
	if strings.Join(left, ",") != "sub,x2" {
		t.Fatalf("left %v", left)
	}
	if n := len(d.s.RefusalsSince(cursor)); n != 2 {
		t.Fatalf("%d refusals, want 2", n)
	}
}

// A batch sent again after a reattach is answered from the id table and never applied twice: its
// exclusive creates would otherwise fail on the second pass.
func TestMountBulkAtMostOnce(t *testing.T) {
	d := daemon(t, Config{})
	enableBatches(t, d)
	m := d.makeRequest(OpBulkwrite, RequestBody{Puts: []BulkPut{
		{Name: "p", Mode: 0o644, Exclusive: true, Data: []byte("1")},
		{Name: "q", Mode: 0o644, Exclusive: true, Data: []byte("2")},
	}})
	d.send(m)
	first, err := EncodeMessage(d.until(MsgTypeReply))
	mustOK(t, err)
	d.cut()
	mustOK(t, d.attach(d.seq, true))
	d.send(m)
	again, err := EncodeMessage(d.until(MsgTypeReply))
	mustOK(t, err)
	if !bytes.Equal(first, again) {
		t.Fatal("the resent batch did not get its first reply")
	}
	for _, r := range d.reply(d.makeRequest(OpBulkwrite, RequestBody{Puts: []BulkPut{{Name: "p", Mode: 0o644, Exclusive: true}}})).Results {
		if Errno(r.Errno) != EEXIST {
			t.Fatal("p was not created once", r.Errno)
		}
	}
}

// A daemon the runner never told it takes batches cannot send one: it ends the mount.
func TestMountBulkNeedsWriteBehind(t *testing.T) {
	d := daemon(t, Config{})
	d.send(d.makeRequest(OpBulkunlink, RequestBody{Unlinks: []BulkUnlink{{Name: "a"}}}))
	for {
		m := d.receive()
		if m.Type == MsgTypeEnd {
			if !strings.Contains(m.Body.(*EndBody).Text, ProtoUnknownOp) {
				t.Fatalf("END %q", m.Body.(*EndBody).Text)
			}
			return
		}
		if m.Type == MsgTypeReply {
			t.Fatal("a batch was answered on a mount without write-behind")
		}
	}
}

// The ops bucket counts a batch per file at 10,000 a second (§4 as amended for W4).
func TestMountOpsBucketCountsPerFile(t *testing.T) {
	now := time.Now()
	var slept time.Duration
	clk := &clock{now: func() time.Time { return now }, sleep: func(_ context.Context, d time.Duration) error { now = now.Add(d); slept += d; return nil }}
	s := &Server{lim: newLimits(clk, newRunnerLimits(clk, nil), 0, nil)}
	if s.lim.ops.rate != 10000 || s.lim.ops.burst != 20000 {
		t.Fatalf("ops bucket %v/s, burst %v", s.lim.ops.rate, s.lim.ops.burst)
	}
	s.lim.ops.try(s.lim.ops.burst)
	puts := make([]BulkPut, 250)
	for i := range puts {
		puts[i] = BulkPut{Name: fmt.Sprint(i)}
	}
	mustOK(t, s.tokens(context.Background(), &Message{Op: OpBulkwrite, Body: &RequestBody{Puts: puts}}))
	if slept != 25*time.Millisecond {
		t.Fatalf("250 files waited %v, want 25ms", slept)
	}
	slept = 0
	mustOK(t, s.tokens(context.Background(), &Message{Op: OpBulkunlink, Body: &RequestBody{Unlinks: make([]BulkUnlink, 100)}}))
	if slept != 10*time.Millisecond {
		t.Fatalf("100 names waited %v, want 10ms", slept)
	}
}
