//go:build linux

package mountfs

import (
	"slices"
	"strings"
	"testing"
)

// E24 on Linux: there are no dataless files, so the name stays absent.
const placeholderKind = "absent"

var osVisibilityCases []visibilityCase

func makePlaceholder(*testing.T, string, string) {}

func TestMountEscapeTableMountPoint(t *testing.T) {
	// /dev/shm is a separate tmpfs on Linux CI. This read-only fixture requires no mount privilege.
	// Replay only shm, independent of the host's device tree. Anchor the
	// exclusions so they cannot hide a mistaken traversal below shm.
	d := daemon(t, Config{
		Root: "/dev", ReadOnly: true,
		Excludes: []string{"/[!s]*", "/s", "/s[!h]*", "/sh", "/sh[!m]*", "/shm?*"},
	})
	p := Path{"shm"}
	tree := treeEntries(d.ask(OpTree, RequestBody{}, OK).Tree)
	e := tree["shm"]
	if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
		t.Fatalf("E28: /dev/shm must be a child mount on Linux CI: %+v", e)
	}
	for _, op := range []uint16{OpGetattr, OpRead, OpListdir, OpBulkread} {
		d.ask(op, RequestBody{Path: p, Names: []BulkName{{Name: "item"}}}, EXDEV)
	}
	d.ask(OpLookup, RequestBody{Parent: p, Name: "item"}, EXDEV)
	entry := d.ask(OpLookup, RequestBody{Name: "shm"}, OK).Entry
	if entry.Errno != uint32(EXDEV) {
		t.Fatal(entry)
	}
	b := d.ask(OpBulkread, RequestBody{Names: []BulkName{{Name: "shm"}}}, OK)
	if b.Bulk[0].Outcome != BulkNotServedFile {
		t.Fatal("E27 bulk opened mount point")
	}
	entries := d.ask(OpListdir, RequestBody{}, OK).Entries
	if !slices.ContainsFunc(entries, func(e Entry) bool { return e.Name == "shm" && e.Errno == uint32(EXDEV) }) {
		t.Fatal("E28 missing from listing")
	}
	// Deliver the kernel watch's name without changing the host's mount table.
	d.s.mu.Lock()
	wd := d.s.dirs[""].wd
	d.s.mu.Unlock()
	d.events = nil
	d.s.applyEvents([]fsEvent{{wd: wd, name: "shm", flags: evEntries}})
	d.ping()
	check := func(snapshot map[string]ChangeItem) {
		t.Helper()
		e := snapshot["shm"]
		if e.Kind != EntryRefused || e.Errno != uint32(EXDEV) {
			t.Fatal("mount point on change stream", e)
		}
		for path := range snapshot {
			if strings.HasPrefix(path, "shm/") {
				t.Fatal("change stream crossed the mount", path)
			}
		}
	}
	check(changes(d.events))
	for _, rescan := range []bool{true, false} {
		check(replayVisibleTree(t, d, rescan))
	}
}
