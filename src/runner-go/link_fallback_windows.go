//go:build windows

package main

import (
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

// symlinkRefused is whether os.Symlink failed for want of the privilege to make one.
func symlinkRefused(err error) bool { return errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD) }

// createJunction makes link a junction (a mount point reparse point) to the directory target: an empty directory
// given the reparse data FSCTL_SET_REPARSE_POINT takes, as `mklink /J` does.
func createJunction(target, link string) error {
	abs, err := filepath.Abs(target)
	if err != nil {
		return err
	}
	substitute := utf16.Encode([]rune(`\??\` + abs))
	print := utf16.Encode([]rune(abs))
	// MOUNT_POINT_REPARSE_BUFFER: four offsets/lengths, then both names, each NUL-terminated.
	pathBytes := (len(substitute) + 1 + len(print) + 1) * 2
	buf := make([]byte, 8+8+pathBytes)
	binary.LittleEndian.PutUint32(buf[0:], windows.IO_REPARSE_TAG_MOUNT_POINT)
	binary.LittleEndian.PutUint16(buf[4:], uint16(8+pathBytes))
	binary.LittleEndian.PutUint16(buf[8:], 0)
	binary.LittleEndian.PutUint16(buf[10:], uint16(len(substitute)*2))
	binary.LittleEndian.PutUint16(buf[12:], uint16((len(substitute)+1)*2))
	binary.LittleEndian.PutUint16(buf[14:], uint16(len(print)*2))
	at := 16
	for _, c := range substitute {
		binary.LittleEndian.PutUint16(buf[at:], c)
		at += 2
	}
	at += 2
	for _, c := range print {
		binary.LittleEndian.PutUint16(buf[at:], c)
		at += 2
	}

	if err := os.Mkdir(link, 0o755); err != nil {
		return err
	}
	p, err := windows.UTF16PtrFromString(link)
	if err != nil {
		_ = os.Remove(link)
		return err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_WRITE, 0, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		_ = os.Remove(link)
		return err
	}
	var returned uint32
	err = windows.DeviceIoControl(h, windows.FSCTL_SET_REPARSE_POINT, &buf[0], uint32(len(buf)), nil, 0, &returned, nil)
	windows.CloseHandle(h)
	if err != nil {
		_ = os.Remove(link)
		return &os.LinkError{Op: "junction", Old: target, New: link, Err: err}
	}
	return nil
}

// isLinkMode is whether a Lstat mode is a link: a symbolic link, or a junction, which Lstat reports as irregular.
func isLinkMode(mode os.FileMode) bool { return mode&(os.ModeSymlink|os.ModeIrregular) != 0 }
