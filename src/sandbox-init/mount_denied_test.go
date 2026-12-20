package main

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// deniedTable is contracts/sandbox-mount/v1/denied-names.json: S22's fixed denied names, with cases
// and the errno of each operation on a denied path. runner-go's mountfs runs the same table against
// the runner's rules, so the daemon's up-front refusals and the runner's cannot drift apart.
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
	path := filepath.Join("..", "..", "contracts", "sandbox-mount", "v1", "denied-names.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var tab deniedTable
	if err := json.Unmarshal(raw, &tab); err != nil {
		t.Fatal(err)
	}
	if tab.Version != 1 || len(tab.Fixed) == 0 || len(tab.Cases) == 0 {
		t.Fatalf("%s: version %d, %d names, %d cases", path, tab.Version, len(tab.Fixed), len(tab.Cases))
	}
	return tab
}

// deniedRig is a write-behind mount whose tree holds the path p, its last component a file or an
// empty directory, and a file "src" at the root. It returns the inode of p's directory and of p.
func deniedRig(t *testing.T, p mountPath, leafDir bool) (*mountRig, uint64, uint64) {
	t.Helper()
	files := []pathEntry{fixture("src", 2, unix.S_IFREG|0644, 1)}
	for i := range p {
		mode := uint32(unix.S_IFDIR | 0755)
		if i == len(p)-1 && !leafDir {
			mode = unix.S_IFREG | 0644
		}
		files = append(files, fixture(strings.Join(p[:i+1], "/"), uint64(10+i), mode, 0))
	}
	r := newRig(t, testOpen(), files...)
	enableWB(t, r)
	dir, ino := uint64(1), uint64(1)
	for i, c := range p {
		if i == len(p)-1 {
			dir = ino
		}
		ino = r.lookup(t, ino, c)
	}
	return r, dir, ino
}

func TestMountW3DeniedNamesTable(t *testing.T) {
	tab := readDeniedTable(t)
	keys := func(m map[string]bool) []string { return slices.Sorted(maps.Keys(m)) }
	if got, want := keys(daemonFixedDenied), slices.Sorted(slices.Values(tab.Fixed)); !slices.Equal(got, want) {
		t.Fatalf("daemonFixedDenied %v, the table %v", got, want)
	}
	if got, want := keys(daemonDeniedUnderGithub), slices.Sorted(slices.Values(tab.UnderGithub)); !slices.Equal(got, want) {
		t.Fatalf("daemonDeniedUnderGithub %v, the table %v", got, want)
	}

	type deniedCase struct {
		path   string
		denied bool
	}
	var cases []deniedCase
	for _, c := range tab.Cases {
		cases = append(cases, deniedCase{c.Path, c.Denied})
	}
	for _, name := range tab.Fixed {
		cases = append(cases, deniedCase{name, true}, deniedCase{"a/" + strings.ToUpper(name) + "/b", true})
	}
	for _, name := range tab.UnderGithub {
		cases = append(cases, deniedCase{".github/" + name, true}, deniedCase{name, false})
	}
	for _, c := range cases {
		if got := daemonDenied(strings.Split(c.path, "/")); got != c.denied {
			t.Errorf("daemonDenied(%q) = %v, the table says %v", c.path, got, c.denied)
		}
	}

	errnos := map[string]unix.Errno{"EACCES": unix.EACCES, "EPERM": unix.EPERM}
	want := func(op string) unix.Errno {
		e, ok := errnos[tab.Errno[op]]
		if !ok {
			t.Fatalf("the table's errno for %s is %q", op, tab.Errno[op])
		}
		return e
	}
	nothingJournalled := func(t *testing.T, r *mountRig) {
		t.Helper()
		r.quiet(t)
		r.d.mu.Lock()
		defer r.d.mu.Unlock()
		if r.d.journalSeq != 0 || len(r.d.journal) != 0 {
			t.Fatalf("%d changes journalled", r.d.journalSeq)
		}
	}
	for _, c := range tab.Cases {
		if !c.Denied {
			continue
		}
		t.Run(c.Path, func(t *testing.T) {
			p := mountPath(strings.Split(c.Path, "/"))
			name := []byte(p[len(p)-1] + "\x00")
			r, dir, ino := deniedRig(t, p, false)
			r.call(t, fCreate, dir, append(words32(unix.O_CREAT|unix.O_RDWR, 0644, 0, 0), name...), want("create"))
			r.call(t, fMknod, dir, append(words32(unix.S_IFREG|0644, 0, 0, 0), name...), want("create"))
			r.call(t, fMkdir, dir, append(words32(0755, 0), name...), want("mkdir"))
			r.call(t, fSymlink, dir, append(slices.Clone(name), "src\x00"...), want("symlink"))
			r.call(t, fSymlink, 1, []byte("link\x00"+c.Path+"\x00"), want("symlinkTarget"))
			fh := r.openFile(t, ino, unix.O_RDWR) // opening without O_TRUNC changes nothing
			r.call(t, fWrite, ino, rwBody(fh, 0, 1, []byte("x")), want("write"))
			r.call(t, fOpen, ino, words32(unix.O_RDWR|unix.O_TRUNC, 0), want("openTruncate"))
			r.call(t, fSetattr, ino, setBody(8, 0, 0), want("setattr"))
			r.call(t, fSetattr, ino, setBody(1, 0, 0), want("setattr"))
			r.call(t, fUnlink, dir, name, want("unlink"))
			r.call(t, fRename, dir, append(words64(1), append(slices.Clone(name), "moved\x00"...)...), want("renameFrom"))
			r.call(t, fRename, 1, append(words64(dir), append([]byte("src\x00"), name...)...), want("renameTo"))
			r.call(t, fRelease, ino, words64(fh), 0)
			nothingJournalled(t, r)

			r, dir, _ = deniedRig(t, p, true)
			r.call(t, fRmdir, dir, name, want("rmdir"))
			r.call(t, fRename, dir, append(words64(1), append(slices.Clone(name), "moved\x00"...)...), want("renameFrom"))
			nothingJournalled(t, r)
		})
	}
}

// answers reads one FUSE reply for each id in want, in whatever order they come.
func (r *mountRig) answers(t *testing.T, want map[uint64]unix.Errno) {
	t.Helper()
	buf := make([]byte, 4096)
	for len(want) > 0 {
		r.kernel.SetReadDeadline(time.Now().Add(testWait))
		n, err := r.kernel.Read(buf)
		if err != nil || n < 16 {
			t.Fatalf("FUSE reply: %v", err)
		}
		id, errno := native.Uint64(buf[8:]), unix.Errno(-int32(native.Uint32(buf[4:])))
		e, ok := want[id]
		if !ok || e != errno {
			t.Fatalf("FUSE reply id %d errno %s, want %v", id, errno, want)
		}
		delete(want, id)
	}
}

// A directory's RENAME is answered with the runner's reply under write-behind too: its EXDEV (the
// subtree holds a denied name, an embedded repository, more than 10,000 entries...) reaches mv,
// which then copies and deletes, each step meeting the rules on its own.
func TestMountW3DirectoryRenameWaitsForTheRunner(t *testing.T) {
	r := newRig(t, testOpen(),
		fixture("proj", 2, unix.S_IFDIR|0755, 4096),
		fixture("proj/.husky", 3, unix.S_IFDIR|0755, 4096),
		fixture("proj/.husky/pre-commit", 4, unix.S_IFREG|0755, 2),
		fixture("proj/main.go", 5, unix.S_IFREG|0644, 2),
		fixture("docs", 6, unix.S_IFDIR|0755, 4096),
		fixture("docs/a.md", 7, unix.S_IFREG|0644, 2),
		fixture("notes.txt", 8, unix.S_IFREG|0644, 2))
	enableWB(t, r)
	projIno := r.lookup(t, 1, "proj")
	huskyIno := r.lookup(t, projIno, ".husky")

	// A change already in the journal goes first: the RENAME waits for its reply.
	r.call(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("pending.txt\x00")...), 0)
	qPending := r.req(t, opCreate)
	rename := r.issue(t, fRename, 1, append(words64(1), []byte("proj\x00moved\x00")...))
	r.held(t)
	r.quiet(t)
	pending := fixture("pending.txt", 20, unix.S_IFREG|0644, 0)
	r.reply(t, qPending, &replyBody{Attrs: &pending.Attrs, Gen: &pending.Gen})
	qRename := r.req(t, opRename)
	if qRename.ID <= qPending.ID {
		t.Fatalf("RENAME id %d went before the journal's %d", qRename.ID, qPending.ID)
	}

	// While it waits, the journal takes nothing: a change queued now would name proj's old path.
	late := r.issue(t, fCreate, 1, append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte("late.txt\x00")...))
	r.held(t)
	r.quiet(t)

	// The runner's EXDEV is the caller's, at the call.
	r.reply(t, qRename, &replyBody{Errno: uint32(unix.EXDEV)})
	r.answers(t, map[uint64]unix.Errno{rename: unix.EXDEV, late: 0})
	qLate := r.req(t, opCreate)
	lateFile := fixture("late.txt", 21, unix.S_IFREG|0644, 0)
	r.reply(t, qLate, &replyBody{Attrs: &lateFile.Attrs, Gen: &lateFile.Gen})
	r.lookup(t, 1, "proj")
	r.call(t, fLookup, 1, []byte("moved\x00"), unix.ENOENT)

	// mv's copy and delete: what may move is written behind, and only the denied entries are
	// refused, at the call.
	movedIno := native.Uint64(r.call(t, fMkdir, 1, append(words32(0755, 0), []byte("moved\x00")...), 0))
	r.call(t, fMkdir, movedIno, append(words32(0755, 0), []byte(".husky\x00")...), unix.EACCES)
	r.call(t, fCreate, movedIno, append(words32(unix.O_CREAT|unix.O_EXCL|unix.O_WRONLY, 0644, 0, 0), []byte("main.go\x00")...), 0)
	r.call(t, fUnlink, projIno, []byte("main.go\x00"), 0)
	r.call(t, fUnlink, huskyIno, []byte("pre-commit\x00"), unix.EACCES)
	r.call(t, fRmdir, projIno, []byte(".husky\x00"), unix.EACCES)
	r.call(t, fRmdir, 1, []byte("proj\x00"), unix.ENOTEMPTY)
	movedDir := fixture("moved", 22, unix.S_IFDIR|0755, 4096)
	movedFile := fixture("moved/main.go", 23, unix.S_IFREG|0644, 0)
	r.reply(t, r.req(t, opMkdir), &replyBody{Attrs: &movedDir.Attrs, Gen: &movedDir.Gen})
	r.reply(t, r.req(t, opCreate), &replyBody{Attrs: &movedFile.Attrs, Gen: &movedFile.Gen})
	r.reply(t, r.req(t, opUnlink), &replyBody{})
	r.quiet(t)

	// A directory the runner moves is moved in the daemon's tree when the reply comes.
	rename = r.issue(t, fRename, 1, append(words64(1), []byte("docs\x00guide\x00")...))
	r.held(t)
	r.reply(t, r.req(t, opRename), &replyBody{})
	r.answer(t, rename, 0)
	guideIno := r.lookup(t, 1, "guide")
	r.lookup(t, guideIno, "a.md")
	r.call(t, fLookup, 1, []byte("docs\x00"), unix.ENOENT)

	// A file's RENAME is still answered before the runner's reply.
	r.call(t, fRename, 1, append(words64(1), []byte("notes.txt\x00notes2.txt\x00")...), 0)
	r.reply(t, r.req(t, opRename), &replyBody{})
	r.lookup(t, 1, "notes2.txt")
}

// The runner answers a change at `.git` with EROFS from its read-only view, and, with no view (not
// a repository, or `.git` excluded), with the hidden name's EACCES (E4). The daemon predicts which
// from whether the runner's TREE showed `.git`.
func TestMountW3GitErrnoFollowsTheRunnersView(t *testing.T) {
	create := append(words32(unix.O_CREAT|unix.O_EXCL, 0644, 0, 0), []byte(".git\x00")...)
	mkdir := append(words32(0755, 0), []byte(".git\x00")...)
	rename := append(words64(1), []byte("f\x00.git\x00")...)

	r := newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0644, 1))
	enableWB(t, r)
	r.call(t, fCreate, 1, create, unix.EACCES)
	r.call(t, fMkdir, 1, mkdir, unix.EACCES)
	r.call(t, fRename, 1, rename, unix.EACCES)
	r.quiet(t)

	r = newRig(t, testOpen(), fixture("f", 2, unix.S_IFREG|0644, 1),
		fixture(".git", 3, unix.S_IFDIR|0555, 4096), fixture(".git/HEAD", 4, unix.S_IFREG|0444, 20))
	enableWB(t, r)
	r.call(t, fCreate, 1, create, unix.EROFS)
	r.call(t, fMkdir, 1, mkdir, unix.EROFS)
	r.call(t, fRename, 1, rename, unix.EROFS)
	r.call(t, fUnlink, r.lookup(t, 1, ".git"), []byte("HEAD\x00"), unix.EROFS)
	r.quiet(t)
}
