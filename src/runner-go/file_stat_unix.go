//go:build unix

package main

import (
	"os"
	"syscall"
)

// unixStat is what a Unix stat says of a file beyond os.FileInfo: who owns it, which device and
// inode it is, and how many hard links it has.
type unixStat struct {
	uid, gid        uint32
	dev, ino, nlink uint64
}

// unixStatOf reads fi's unixStat; ok is false where fi carries none.
func unixStatOf(fi os.FileInfo) (unixStat, bool) {
	st, ok := fi.Sys().(*syscall.Stat_t)
	if !ok {
		return unixStat{}, false
	}
	return unixStat{
		uid: uint32(st.Uid), gid: uint32(st.Gid),
		dev: uint64(st.Dev), ino: uint64(st.Ino), nlink: uint64(st.Nlink),
	}, true
}

// oNoFollow is the open flag that fails on a symlink at the last element of the path.
const oNoFollow = syscall.O_NOFOLLOW

// openReadNoFollow opens path to read without following a link at its last element, and without waiting on a named
// pipe for a writer.
func openReadNoFollow(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|oNoFollow|syscall.O_NONBLOCK, 0)
}

// canReadAndSearch reports whether this process may list and enter the directory at path: access(2)
// with R_OK|X_OK, which looks at the permission bits without reading inside.
func canReadAndSearch(path string) bool {
	const readAndSearch = 0o4 | 0o1 // R_OK | X_OK
	return syscall.Access(path, readAndSearch) == nil
}

// fileLinksOf is the device, inode and link count of the file at path, read from its fi.
func fileLinksOf(_ string, fi os.FileInfo) (unixStat, bool) {
	return unixStatOf(fi)
}

// fileApparentSize is the size stat gives the file at path, a symbolic link's being the length of its target.
func fileApparentSize(_ string, fi os.FileInfo) int64 {
	return fi.Size()
}
