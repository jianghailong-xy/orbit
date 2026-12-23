package mountfs

import (
	"bytes"
	"fmt"
	"testing"
)

// A BULKREAD reads its files side by side, and its reply still names every file in the order
// asked, each with its own bytes or its own reason, across several reply chunks.
func TestMountBulkreadParallel(t *testing.T) {
	d := daemon(t, Config{})
	const n = 3 * bulkReadWorkers
	content := func(i int) string { return string(bytes.Repeat([]byte{byte('a' + i%26)}, 50<<10+i)) }
	names := make([]BulkName, 0, n)
	for i := 0; i < n; i++ {
		name := fmt.Sprintf("f%02d", i)
		put(t, d.s.cfg.Root, name, content(i))
		g := d.ask(OpLookup, RequestBody{Name: name}, OK).Entry.Gen
		if i == 7 {
			g.Size++ // asked for under a generation the file no longer has
		}
		names = append(names, BulkName{name, g})
	}
	names = append(names[:20], append([]BulkName{{Name: "gone"}}, names[20:]...)...)

	r := d.ask(OpBulkread, RequestBody{Names: names}, OK)
	if len(r.Bulk) != len(names) {
		t.Fatalf("%d results for %d names", len(r.Bulk), len(names))
	}
	for k, res := range r.Bulk {
		if res.Name != names[k].Name {
			t.Fatalf("result %d is %q, asked for %q", k, res.Name, names[k].Name)
		}
		i := -1
		fmt.Sscanf(res.Name, "f%02d", &i)
		switch {
		case res.Name == "gone":
			if res.Outcome != BulkChanged || res.Data != nil {
				t.Fatalf("a missing file was not left out as changed: %+v", res.Outcome)
			}
		case i == 7:
			if res.Outcome != BulkChanged || res.Data != nil {
				t.Fatalf("a file asked for under another generation was served")
			}
		default:
			if string(res.Data) != content(i) || !sameGen(res.Gen, names[k].Gen) {
				t.Fatalf("%s came back with %d bytes, not its own %d", res.Name, len(res.Data), len(content(i)))
			}
		}
	}
	if held := len(d.s.lim.runner.bulkReads); held != 0 {
		t.Fatalf("%d of the runner's read slots still held", held)
	}
}

// The file a process waits on comes back in a chunk of its own as soon as it is read, while the
// request's other files are still being read; a PREFETCH BULKREAD, which nobody waits on, does not
// split its reply for it.
func TestMountBulkreadWaitedFileFirst(t *testing.T) {
	release := make(chan struct{})
	d := daemon(t, Config{tune: tuning{bulkRead: func(name string) {
		if name != "a" {
			<-release
		}
	}}})
	var names []BulkName
	for _, name := range []string{"a", "b", "c"} {
		put(t, d.s.cfg.Root, name, name+name)
		names = append(names, BulkName{name, d.ask(OpLookup, RequestBody{Name: name}, OK).Entry.Gen})
	}
	d.send(d.makeRequest(OpBulkread, RequestBody{Names: names}))
	first := d.until(MsgTypeReply)
	b := first.Body.(*ReplyBody)
	if first.Flags&FlagMore == 0 || len(b.Bulk) != 1 || b.Bulk[0].Name != "a" || string(b.Bulk[0].Data) != "aa" {
		t.Fatalf("the waited file did not come first and alone: flags %d, %+v", first.Flags, b.Bulk)
	}
	close(release)
	var rest []BulkResult
	for {
		r := d.until(MsgTypeReply)
		rest = append(rest, r.Body.(*ReplyBody).Bulk...)
		if r.Flags&FlagMore == 0 {
			break
		}
	}
	if len(rest) != 2 || rest[0].Name != "b" || string(rest[0].Data) != "bb" || rest[1].Name != "c" || string(rest[1].Data) != "cc" {
		t.Fatalf("the rest of the request: %+v", rest)
	}

	m := d.makeRequest(OpBulkread, RequestBody{Names: names})
	m.Flags = FlagPrefetch
	d.send(m)
	if r := d.until(MsgTypeReply); r.Flags&FlagMore != 0 || len(r.Body.(*ReplyBody).Bulk) != 3 {
		t.Fatalf("a PREFETCH BULKREAD was split: flags %d, %d results", r.Flags, len(r.Body.(*ReplyBody).Bulk))
	}
}
