package mountfs

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// deniedTable is contracts/sandbox-mount/v1/denied-names.json: S22's fixed denied names, with cases
// and the errno of each operation on a denied path. src/sandbox-init runs the same table against
// the daemon's up-front refusals, so the runner's list and the daemon's cannot drift apart.
type deniedTable struct {
	Version     int               `json:"version"`
	Fixed       []string          `json:"fixed"`
	UnderGithub []string          `json:"underGithub"`
	Errno       map[string]string `json:"errno"`
	Cases       []struct {
		Path   string `json:"path"`
		Denied bool   `json:"denied"`
	} `json:"cases"`
}

func readDeniedTable(t *testing.T) deniedTable {
	t.Helper()
	path := filepath.Join("..", "..", "..", "contracts", "sandbox-mount", "v1", "denied-names.json")
	raw, err := os.ReadFile(path)
	mustOK(t, err)
	var tab deniedTable
	mustOK(t, json.Unmarshal(raw, &tab))
	if tab.Version != 1 || len(tab.Fixed) == 0 || len(tab.Cases) == 0 {
		t.Fatalf("%s: version %d, %d names, %d cases", path, tab.Version, len(tab.Fixed), len(tab.Cases))
	}
	return tab
}

type deniedCase struct {
	path   string
	denied bool
}

// deniedCases are the table's cases, and for each name of its lists the name alone and in upper
// case at depth.
func deniedCases(tab deniedTable) []deniedCase {
	cases := []deniedCase{}
	for _, c := range tab.Cases {
		cases = append(cases, deniedCase{c.Path, c.Denied})
	}
	for _, name := range tab.Fixed {
		cases = append(cases, deniedCase{name, true}, deniedCase{"a/" + strings.ToUpper(name) + "/b", true})
	}
	for _, name := range tab.UnderGithub {
		cases = append(cases, deniedCase{".github/" + name, true}, deniedCase{name, false})
	}
	return cases
}

// TestDeniedNamesTable holds the runner's lists and its denied() to the table, on every OS.
func TestDeniedNamesTable(t *testing.T) {
	tab := readDeniedTable(t)
	if got, want := slices.Sorted(maps.Keys(fixedDenied)), slices.Sorted(slices.Values(tab.Fixed)); !slices.Equal(got, want) {
		t.Fatalf("fixedDenied %v, the table %v", got, want)
	}
	if got, want := slices.Sorted(maps.Keys(deniedUnderGithub)), slices.Sorted(slices.Values(tab.UnderGithub)); !slices.Equal(got, want) {
		t.Fatalf("deniedUnderGithub %v, the table %v", got, want)
	}
	for _, c := range deniedCases(tab) {
		if got := denied(canonicalPath(strings.Split(c.path, "/")), nil); got != c.denied {
			t.Errorf("denied(%q) = %v, the table says %v", c.path, got, c.denied)
		}
	}
}

// TestDeniedNamesTableOps sends every operation on each denied path of the table to a file
// server and expects the table's errno.
func TestDeniedNamesTableOps(t *testing.T) {
	tab := readDeniedTable(t)
	errnos := map[string]Errno{"EACCES": EACCES, "EPERM": EPERM}
	want := func(op string) Errno {
		e, ok := errnos[tab.Errno[op]]
		if !ok {
			t.Fatalf("the table's errno for %s is %q", op, tab.Errno[op])
		}
		return e
	}
	d := daemon(t, Config{})
	put(t, d.s.cfg.Root, "src", "x")
	for _, c := range deniedCases(tab) {
		if !c.denied {
			continue
		}
		p := Path(strings.Split(c.path, "/"))
		parent, name := p[:len(p)-1], p[len(p)-1]
		named := RequestBody{Parent: parent, Name: name, Mode: 0755, Target: "x"}
		d.ask(OpCreate, named, want("create"))
		d.ask(OpMkdir, named, want("mkdir"))
		d.ask(OpSymlink, named, want("symlink"))
		d.ask(OpSymlink, RequestBody{Name: "link", Target: c.path}, want("symlinkTarget"))
		d.ask(OpWrite, RequestBody{Path: p, Data: []byte("x")}, want("write"))
		d.ask(OpOpen, RequestBody{Path: p, OpenTruncate: true}, want("openTruncate"))
		d.ask(OpSetattr, RequestBody{Path: p, Valid: SetattrMtime, MtimeKind: TimeNow}, want("setattr"))
		d.ask(OpUnlink, named, want("unlink"))
		d.ask(OpRmdir, named, want("rmdir"))
		d.ask(OpRename, RequestBody{Parent: parent, Name: name, ToName: "moved"}, want("renameFrom"))
		d.ask(OpRename, RequestBody{Name: "src", ToParent: parent, ToName: name}, want("renameTo"))
	}
}

// TestRenameWalkCap is §3.4's last reason for EXDEV: a directory with more entries than the
// rename walk takes is not moved, so mv copies it entry by entry.
func TestRenameWalkCap(t *testing.T) {
	cfg := Config{Root: t.TempDir()}
	cfg.tune.renameWalkCap = 4
	for _, name := range []string{"small/a", "small/b", "big/a", "big/b", "big/c", "big/d", "big/e"} {
		put(t, cfg.Root, name, "x")
	}
	d := daemon(t, cfg)
	d.ask(OpRename, RequestBody{Name: "big", ToName: "moved-big"}, EXDEV)
	d.ask(OpRename, RequestBody{Name: "small", ToName: "moved-small"}, OK)
}
