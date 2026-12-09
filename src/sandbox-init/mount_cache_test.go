package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"

	"golang.org/x/sys/unix"
)

// Stream bounded TREE chunks in RUN's root-first, breadth-first order. Names, attributes
// and link targets go through the real codec, ctl relay and daemon before measuring them.
func streamMeasuredTree(t *testing.T, r *mountRig, q *mountMessage, root string) int {
	t.Helper()
	chunk := []pathEntry{fixture("", 1, unix.S_IFDIR|0755, 0)}
	var count int
	dirs := []string{""}
	for len(dirs) > 0 {
		dir := dirs[0]
		dirs[0] = ""
		dirs = dirs[1:]
		entries, err := os.ReadDir(filepath.Join(root, dir))
		if err != nil {
			t.Fatal(err)
		}
		for _, d := range entries {
			if d.Name() == ".git" {
				continue
			}
			rel := filepath.Join(dir, d.Name())
			info, err := d.Info()
			if err != nil {
				t.Fatal(err)
			}
			st := info.Sys().(*syscall.Stat_t)
			a := mountAttrs{Mode: st.Mode, Nlink: uint32(st.Nlink), Size: uint64(info.Size()),
				Mtime: st.Mtim.Nano(), Atime: st.Atim.Nano(), Ctime: st.Ctim.Nano()}
			e := pathEntry{Path: strings.Split(rel, "/"), Kind: entryServed, Type: objTypeFile, Attrs: a,
				Gen: mountGeneration{ID: mountFileID{Dev: uint64(st.Dev), Ino: st.Ino}, Size: a.Size, Mtime: a.Mtime, Ctime: a.Ctime, Settled: true}}
			switch {
			case d.IsDir():
				e.Type = objTypeDir
				dirs = append(dirs, rel)
			case d.Type()&fs.ModeSymlink != 0:
				e.Type = objTypeLink
				e.Target, err = os.Readlink(filepath.Join(root, rel))
				if err != nil {
					t.Fatal(err)
				}
			}
			chunk = append(chunk, e)
			count++
			if len(chunk) == 128 {
				r.send(t, &mountMessage{Type: msgTypeReply, Op: q.Op, ID: q.ID, Flags: flagMore, Body: &replyBody{Tree: chunk}})
				chunk = chunk[:0]
			}
		}
	}
	r.reply(t, q, &replyBody{Tree: chunk})
	r.treeLoaded(t)
	return count
}

func TestMountTreeBytesPerEntry(t *testing.T) {
	root := filepath.Clean("../..")
	_, installed := os.Stat(filepath.Join(root, "node_modules", ".package-lock.json"))
	if os.Getenv("ORBIT_MEASURE_INSTALLED_TREE") != "" && installed != nil {
		t.Fatal("Install the locked node_modules before measuring the worktree.")
	}
	r, q := newTreeRig(t, testOpen())
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	count := streamMeasuredTree(t, r, q, root)
	runtime.GC()
	runtime.ReadMemStats(&after)
	held := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	var children func(*mountNode) int
	children = func(n *mountNode) int {
		total := len(n.children)
		for _, child := range n.children {
			total += children(child)
		}
		return total
	}
	r.d.mu.Lock()
	cached, charged := children(r.d.cache.root), r.d.cache.treeBytes
	r.d.mu.Unlock()
	t.Logf("Installed node_modules: %t; %d entries, %d live heap bytes, %.1f bytes/entry (target 512), %d charged bytes.", installed == nil, count, held, float64(held)/float64(count), charged)
	if count == 0 || cached != count || held <= 0 || held > int64(count)*512 {
		t.Fatalf("Tree heap measurement outside target: %d bytes for %d of %d entries", held, cached, count)
	}
}
