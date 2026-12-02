//go:build windows

package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// secretFilesSupported: on Windows a FILE secret is held by its DACL, which admits only this account, SYSTEM and
// Administrators (private_acl_windows.go), as 0600 does on Unix.
const secretFilesSupported = true

// secretDirHandle opens the directory at path for as long as the write takes, without following a link at it. It is
// shared for reading and writing but not for deletion, so while it is open nobody can rename or remove the directory
// or swap a link in at its name: the path the write goes down stays the one checked. followLink is for the home,
// which may itself be reached through a link.
func secretDirHandle(path string, followLink bool) (windows.Handle, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return windows.InvalidHandle, err
	}
	flags := uint32(windows.FILE_FLAG_BACKUP_SEMANTICS)
	if !followLink {
		flags |= windows.FILE_FLAG_OPEN_REPARSE_POINT
	}
	h, err := windows.CreateFile(p, windows.FILE_LIST_DIRECTORY|windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING, flags, 0)
	if err != nil {
		return windows.InvalidHandle, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		windows.CloseHandle(h)
		return windows.InvalidHandle, err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		windows.CloseHandle(h)
		return windows.InvalidHandle, errSecretNotADirectory
	}
	return h, nil
}

var errSecretNotADirectory = errors.New("a link or a non-directory")

func secretNotFound(err error) bool {
	return errors.Is(err, windows.ERROR_FILE_NOT_FOUND) || errors.Is(err, windows.ERROR_PATH_NOT_FOUND)
}

// writeSecretFile writes value to target as a new file only this account can open. It goes down from the home one
// directory at a time, holding each one open so that none can be renamed or replaced by a link until the write is
// done, and refuses a link (a symbolic link or a junction) anywhere below the home; a missing directory is created
// owner-only, and recordParent is called before each one is. The file is created CREATE_NEW without following a link
// at its name, with its owner-only DACL from the start. recordFile is called with the volume serial and file index
// BEFORE the value is written, so a crash leaves at worst an empty file the ledger can tell is its own.
func writeSecretFile(target *secretFileTarget, value []byte, recordParent func(dir string) error,
	recordFile func(dev, ino uint64) error) (dev, ino uint64, err error) {
	home, err := secretDirHandle(target.home, true)
	if err != nil {
		return 0, 0, fmt.Errorf("open the home directory: %w", err)
	}
	held := []windows.Handle{home}
	defer func() {
		for _, h := range held {
			windows.CloseHandle(h)
		}
	}()
	dirSA, err := privateSecurityAttributes(true)
	if err != nil {
		return 0, 0, err
	}
	at := target.home
	for _, part := range target.rel[:len(target.rel)-1] {
		at = filepath.Join(at, part)
		h, err := secretDirHandle(at, false)
		if secretNotFound(err) {
			if err := recordParent(at); err != nil {
				return 0, 0, err
			}
			p, perr := windows.UTF16PtrFromString(at)
			if perr != nil {
				return 0, 0, perr
			}
			if err := windows.CreateDirectory(p, dirSA); err != nil && !errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
				return 0, 0, fmt.Errorf("create %s: %w", at, err)
			}
			h, err = secretDirHandle(at, false)
		}
		if errors.Is(err, errSecretNotADirectory) {
			return 0, 0, secretPathRefusal(secretPathCodeLink, "goes through a symbolic link or a non-directory at %s", at)
		}
		if err != nil {
			return 0, 0, fmt.Errorf("open %s: %w", at, err)
		}
		held = append(held, h)
	}
	fileSA, err := privateSecurityAttributes(false)
	if err != nil {
		return 0, 0, err
	}
	p, err := windows.UTF16PtrFromString(target.path)
	if err != nil {
		return 0, 0, err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_WRITE|windows.DELETE|windows.FILE_READ_ATTRIBUTES, 0, fileSA,
		windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if errors.Is(err, windows.ERROR_FILE_EXISTS) || errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		return 0, 0, secretPathRefusal(secretPathCodeExists, "%q already exists", target.path)
	}
	if err != nil {
		return 0, 0, fmt.Errorf("create %s: %w", target.path, err)
	}
	file := os.NewFile(uintptr(h), target.path)
	fail := func(err error) (uint64, uint64, error) {
		_ = deleteByHandle(h)
		file.Close()
		return 0, 0, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return fail(fmt.Errorf("stat %s: %w", target.path, err))
	}
	dev, ino = secretFileID(&info)
	if err := recordFile(dev, ino); err != nil {
		return fail(err)
	}
	if _, err := file.Write(value); err != nil {
		return fail(fmt.Errorf("write %s: %w", target.path, err))
	}
	if err := file.Sync(); err != nil {
		return fail(fmt.Errorf("sync %s: %w", target.path, err))
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(target.path)
		return 0, 0, fmt.Errorf("close %s: %w", target.path, err)
	}
	return dev, ino, nil
}

// secretFileID is the file's volume serial number and file index: what a device and inode are on Unix.
func secretFileID(info *windows.ByHandleFileInformation) (dev, ino uint64) {
	return uint64(info.VolumeSerialNumber), uint64(info.FileIndexHigh)<<32 | uint64(info.FileIndexLow)
}

// deleteByHandle marks the open file for deletion: it goes when its last handle closes, and it is the file this handle
// is open on, whatever stands at its name by then.
func deleteByHandle(h windows.Handle) error {
	disposition := struct{ DeleteFile bool }{DeleteFile: true}
	return windows.SetFileInformationByHandle(h, windows.FileDispositionInfo,
		(*byte)(unsafe.Pointer(&disposition)), uint32(unsafe.Sizeof(disposition)))
}

// secretFileState is what stands at a ledger entry's path.
type secretFileState int

const (
	secretFileGone secretFileState = iota
	// The regular file at the recorded volume and file index: the one the runner wrote.
	secretFileOurs
	// Something else: another file, a link, a directory.
	secretFileReplaced
)

// openSecretLeaf opens what stands at path without following a link at it.
func openSecretLeaf(path string, access uint32) (windows.Handle, *windows.ByHandleFileInformation, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return windows.InvalidHandle, nil, err
	}
	h, err := windows.CreateFile(p, access|windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return windows.InvalidHandle, nil, err
	}
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		windows.CloseHandle(h)
		return windows.InvalidHandle, nil, err
	}
	return h, &info, nil
}

func secretLeafIsOurs(info *windows.ByHandleFileInformation, dev, ino uint64) bool {
	if info.FileAttributes&(windows.FILE_ATTRIBUTE_DIRECTORY|windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return false
	}
	d, i := secretFileID(info)
	return d == dev && i == ino
}

// inspectSecretFile says what stands at path, against the volume and file index the ledger recorded, and its size.
func inspectSecretFile(path string, dev, ino uint64) (secretFileState, int64) {
	h, info, err := openSecretLeaf(path, 0)
	if secretNotFound(err) {
		return secretFileGone, 0
	}
	if err != nil {
		return secretFileReplaced, 0
	}
	windows.CloseHandle(h)
	size := int64(info.FileSizeHigh)<<32 | int64(info.FileSizeLow)
	if !secretLeafIsOurs(info, dev, ino) {
		return secretFileReplaced, size
	}
	return secretFileOurs, size
}

// unlinkSecretFile removes path only when it is still the regular file at dev and ino. The test and the deletion go
// through one handle on the file itself, so what is deleted is what was tested. It reports what it found; a file some
// other program holds open without sharing deletion is reported as ours with the error.
func unlinkSecretFile(path string, dev, ino uint64) (secretFileState, error) {
	h, info, err := openSecretLeaf(path, windows.DELETE)
	if secretNotFound(err) {
		return secretFileGone, nil
	}
	if errors.Is(err, windows.ERROR_SHARING_VIOLATION) {
		return secretFileOurs, fmt.Errorf("delete %s: %w", path, err)
	}
	if err != nil {
		return secretFileReplaced, nil
	}
	defer windows.CloseHandle(h)
	if !secretLeafIsOurs(info, dev, ino) {
		return secretFileReplaced, nil
	}
	if err := deleteByHandle(h); err != nil {
		return secretFileOurs, fmt.Errorf("delete %s: %w", path, err)
	}
	return secretFileOurs, nil
}

// removeEmptySecretParents removes the directories the runner created for a file, deepest first, each only if it is
// still an empty directory and not a link: RemoveDirectory on a junction would remove the junction.
func removeEmptySecretParents(parents []string) {
	for i := len(parents) - 1; i >= 0; i-- {
		info, err := os.Lstat(parents[i])
		if err != nil || !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			continue
		}
		p, err := windows.UTF16PtrFromString(parents[i])
		if err != nil {
			continue
		}
		_ = windows.RemoveDirectory(p)
	}
}
