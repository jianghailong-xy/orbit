package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func TestMountTreeBytesPerEntry(t *testing.T) {
	root := filepath.Clean("../..")
	_, installed := os.Stat(filepath.Join(root, "node_modules", ".package-lock.json"))
	if os.Getenv("ORBIT_MEASURE_INSTALLED_TREE") != "" && installed != nil {
		t.Fatal("Install the locked node_modules before measuring the worktree.")
	}
	runtime.GC()
	var before, after runtime.MemStats
	runtime.ReadMemStats(&before)
	c := newMountCache(4 << 30)
	count := 0
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.Name() == ".git" {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if path == root {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		a := mountAttrs{Mode: unix.S_IFREG | uint32(info.Mode().Perm()), Nlink: 1, Size: uint64(info.Size()), Mtime: info.ModTime().UnixNano()}
		e := mountProtoEntry{Kind: entryServed, Type: objTypeFile, Attrs: a, Gen: mountGeneration{ID: mountFileID{Ino: uint64(count + 2)}, Size: a.Size, Mtime: a.Mtime, Settled: true}}
		if d.IsDir() {
			e.Type = objTypeDir
			e.Attrs.Mode = unix.S_IFDIR | 0755
		}
		if d.Type()&fs.ModeSymlink != 0 {
			e.Type = objTypeLink
			e.Attrs.Mode = unix.S_IFLNK | 0777
			e.Target, err = os.Readlink(path)
			if err != nil {
				return err
			}
		}
		// The decoder supplies independent component strings (not slices retaining the full path).
		p := strings.Split(rel, "/")
		p[len(p)-1] = strings.Clone(p[len(p)-1])
		if c.put(p, e, false, false) == nil {
			t.Fatalf("The tree budget did not hold %s", rel)
		}
		count++
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	runtime.GC()
	runtime.ReadMemStats(&after)
	held := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	t.Logf("Installed node_modules: %t; %d entries, %d live heap bytes, %.1f bytes/entry (target 512), %d charged bytes.", installed == nil, count, held, float64(held)/float64(count), c.treeBytes)
	if count == 0 || held <= 0 || held > int64(count)*512 {
		t.Fatalf("Tree heap measurement outside target: %d bytes for %d entries", held, count)
	}
	runtime.KeepAlive(c)
}
