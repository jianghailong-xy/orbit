//go:build !linux && !windows

package mountfs

import (
	"errors"
	"os"
	"runtime"
	"time"
)

// The walk and the watcher exist on Linux and Windows. On any other system this file gives
// the package its shape, and every mount is refused before anything of it runs (§6.2.3).

// Supported reports whether this machine can serve a mount.
func Supported() error {
	if runtime.GOOS == "darwin" {
		return errors.New("Mounts from a Mac are not supported yet.")
	}
	return errors.New("Mounts from this machine wait for its runner's release: a mount is served from a Linux machine.")
}

func canServe() error { return Supported() }

func pathLen(s string) int { return len(s) }

const (
	explorerRules  = false
	symlinksServed = true
)

const (
	renameNoReplace = 1
	renameExchange  = 2
)

type objStat struct {
	id                  FileID
	typ                 int
	mode                uint32
	nlink               uint32
	size                uint64
	mtime, atime, ctime int64
	foreign             bool
	reparse             bool
}

type root struct {
	final string
	dev   uint64
}

type dir struct {
	comps Path
	st    objStat
}

func openRoot(string, func() time.Time) (*root, error) { return nil, Supported() }

func errnoOf(err error) Errno {
	if err == nil {
		return OK
	}
	return EIO
}

func syncFile(*os.File, bool) Errno { return ENOSYS }

func (r *root) close()                                                    {}
func (r *root) maxFullPath() int                                          { return 0 }
func (r *root) walk(Path) (*dir, Errno)                                   { return nil, ENOSYS }
func (r *root) throughRepo(Path) bool                                     { return false }
func (r *root) fsSpace() (uint64, uint64, error)                          { return 0, 0, Supported() }
func (d *dir) close()                                                     {}
func (d *dir) stat(string) (objStat, Errno)                               { return objStat{}, ENOSYS }
func (d *dir) readlink(string) (string, Errno)                            { return "", ENOSYS }
func (d *dir) names(int) ([]string, Errno)                                { return nil, ENOSYS }
func (d *dir) subdirs(int) []string                                       { return nil }
func (d *dir) childVerdict(string, objStat) (bool, bool)                  { return false, false }
func (d *dir) openFile(string, objStat, bool, bool) (*os.File, Errno)     { return nil, ENOSYS }
func (d *dir) openDir(string, objStat) (*dir, Errno)                      { return nil, ENOSYS }
func (d *dir) fstat(*os.File) (objStat, Errno)                            { return objStat{}, ENOSYS }
func (d *dir) create(string, uint32) (objStat, Errno)                     { return objStat{}, ENOSYS }
func (d *dir) mkdir(string, uint32) (objStat, Errno)                      { return objStat{}, ENOSYS }
func (d *dir) symlink(string, string) (objStat, Errno)                    { return objStat{}, ENOSYS }
func (d *dir) unlink(string) Errno                                        { return ENOSYS }
func (d *dir) rmdir(string) Errno                                         { return ENOSYS }
func (d *dir) rename(string, *dir, string, uint32) Errno                  { return ENOSYS }
func (d *dir) setMode(string, objStat, uint32) Errno                      { return ENOSYS }
func (d *dir) setTimes(string, objStat, uint8, int64, uint8, int64) Errno { return ENOSYS }
func (d *dir) sync() Errno                                                { return ENOSYS }
