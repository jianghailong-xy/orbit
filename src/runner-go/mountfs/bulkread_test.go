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
