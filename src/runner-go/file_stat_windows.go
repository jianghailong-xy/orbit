//go:build windows

package main

import (
	"errors"
	"io"
	"os"

	"golang.org/x/sys/windows"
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

// openReadNoFollow opens path to read without following a link at its last element: a reparse point there is opened
// as itself, which its Stat says is no regular file. Others may go on writing the file, and rename or remove it.
func openReadNoFollow(path string) (*os.File, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	h, err := windows.CreateFile(name, windows.GENERIC_READ,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return nil, &os.PathError{Op: "open", Path: path, Err: err}
	}
	return os.NewFile(uintptr(h), path), nil
}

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

// fileLinksOf is the volume, file index and link count of the file at path, which Windows gives only for an open
// handle: os.FileInfo carries none of them. The file is opened for no access, its links as they are.
func fileLinksOf(path string, _ os.FileInfo) (unixStat, bool) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return unixStat{}, false
	}
	h, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return unixStat{}, false
	}
	defer windows.CloseHandle(h)
	var d windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &d); err != nil {
		return unixStat{}, false
	}
	return unixStat{
		dev:   uint64(d.VolumeSerialNumber),
		ino:   uint64(d.FileIndexHigh)<<32 | uint64(d.FileIndexLow),
		nlink: uint64(d.NumberOfLinks),
	}, true
}

// fileApparentSize is the size of the file at path as a Unix stat gives it. Windows gives a symbolic link none, where
// Unix gives it the length of its target, which is also what git stores for it.
func fileApparentSize(path string, fi os.FileInfo) int64 {
	if fi.Mode()&os.ModeSymlink != 0 {
		if target, err := os.Readlink(path); err == nil {
			return int64(len(target))
		}
	}
	return fi.Size()
}
