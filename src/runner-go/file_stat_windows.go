//go:build windows

package main

import (
	"errors"
	"io"
	"os"
)

// unixStat is what a Unix stat says of a file beyond os.FileInfo. Windows has no uid, gid or inode
// in os.FileInfo, so unixStatOf never has one, and every caller treats that as "not known".
type unixStat struct {
	uid, gid        uint32
	dev, ino, nlink uint64
}

func unixStatOf(os.FileInfo) (unixStat, bool) {
	return unixStat{}, false
}

// oNoFollow is 0: Windows has no O_NOFOLLOW for os.OpenFile. Refusing a reparse point at the last
// element is left to the Windows files/ACL work.
const oNoFollow = 0

// canReadAndSearch has no access(2) to ask on Windows, so it asks whether the directory can be
// opened and listed.
func canReadAndSearch(path string) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	_, err = f.Readdirnames(1)
	return err == nil || errors.Is(err, io.EOF)
}
