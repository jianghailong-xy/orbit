//go:build linux

package mountfs

import (
	"bytes"
	"encoding/binary"
	"os"
	"strconv"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

// The watcher on Linux (plan §6.7.9): inotify, one watch per directory the mount shows.
//
// The plan adds each watch by path with IN_DONT_FOLLOW. This watcher adds it through the handle
// the walk already checked ("/proc/self/fd/N"), so no path is resolved a second time and the
// watch is on exactly the directory the listing reads; IN_DONT_FOLLOW would then name the magic
// link itself, and is left out for that reason only.

const (
	watchMask = unix.IN_CREATE | unix.IN_DELETE | unix.IN_MOVED_FROM | unix.IN_MOVED_TO | unix.IN_MODIFY |
		unix.IN_ATTRIB | unix.IN_CLOSE_WRITE | unix.IN_ONLYDIR | unix.IN_EXCL_UNLINK

	// Bound the scratch buffer even when the host has raised max_queued_events.
	maxDrainBytes = 4 << 20

	inotifyHeader = 16 // wd, mask, cookie, len
)

type watcher struct {
	fd   int
	file *os.File
	rc   syscall.RawConn
}

func newWatcher() (*watcher, error) {
	fd, err := unix.InotifyInit1(unix.IN_CLOEXEC | unix.IN_NONBLOCK)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), "inotify")
	rc, err := file.SyscallConn()
	if err != nil {
		file.Close()
		return nil, err
	}
	return &watcher{fd: fd, file: file, rc: rc}, nil
}

func (w *watcher) close() { w.file.Close() }

// add watches the directory behind a handle the walk opened.
func (w *watcher) add(d *dir) (int32, error) {
	wd, err := unix.InotifyAddWatch(w.fd, "/proc/self/fd/"+strconv.Itoa(d.fd), watchMask)
	return int32(wd), err
}

func (w *watcher) remove(wd int32) { _, _ = unix.InotifyRmWatch(w.fd, uint32(wd)) }

// wait blocks until the queue holds an event, or the watcher is closed.
func (w *watcher) wait() error {
	var ioctlErr error
	err := w.rc.Read(func(fd uintptr) bool {
		n, err := unix.IoctlGetInt(int(fd), unix.TIOCINQ) // FIONREAD
		if err != nil {
			ioctlErr = err
			return true
		}
		return n > 0
	})
	if err != nil {
		return err
	}
	return ioctlErr
}

// drain takes the events that are queued now, by a size read at this moment, and no more (§6.3.8):
// a tool that keeps writing cannot hold a drain open.
func (w *watcher) drain() []fsEvent {
	n, err := unix.IoctlGetInt(w.fd, unix.TIOCINQ)
	if err != nil {
		return []fsEvent{{flags: evOverflow}}
	}
	if n <= 0 {
		return nil
	}
	buf := make([]byte, min(n, maxDrainBytes))
	var out []fsEvent
	overflow := false
	for n > 0 {
		got, err := unix.Read(w.fd, buf[:min(n, len(buf))])
		if err != nil || got <= 0 {
			return []fsEvent{{flags: evOverflow}}
		}
		n -= got
		if !overflow {
			out = inotifyEvents(out, buf[:got])
			if len(out) > dirtyCap {
				overflow, out = true, []fsEvent{{flags: evOverflow}}
			}
		}
	}
	return out
}

func inotifyEvents(out []fsEvent, buf []byte) []fsEvent {
	for len(buf) >= inotifyHeader {
		wd := int32(binary.NativeEndian.Uint32(buf[0:4]))
		mask := binary.NativeEndian.Uint32(buf[4:8])
		nameLen := int(binary.NativeEndian.Uint32(buf[12:16]))
		if len(buf) < inotifyHeader+nameLen {
			break
		}
		name := buf[inotifyHeader : inotifyHeader+nameLen]
		if i := bytes.IndexByte(name, 0); i >= 0 {
			name = name[:i]
		}
		buf = buf[inotifyHeader+nameLen:]
		ev := fsEvent{wd: wd, name: string(name)}
		switch {
		case mask&unix.IN_Q_OVERFLOW != 0:
			ev.flags = evOverflow
		case mask&(unix.IN_IGNORED|unix.IN_UNMOUNT) != 0:
			ev.flags = evGone
		default:
			if mask&(unix.IN_MODIFY|unix.IN_CLOSE_WRITE|unix.IN_CREATE|unix.IN_MOVED_TO) != 0 {
				ev.flags |= evContents
			}
			if mask&(unix.IN_CREATE|unix.IN_DELETE|unix.IN_MOVED_FROM|unix.IN_MOVED_TO) != 0 {
				ev.flags |= evEntries
			}
		}
		out = append(out, ev)
	}
	return out
}

// systemWatchLimit is the user's fs.inotify.max_user_watches, which every session on the machine
// and the user's own tools share (§4).
func systemWatchLimit() int {
	raw, err := os.ReadFile("/proc/sys/fs/inotify/max_user_watches")
	if err != nil {
		return 8192 // the kernel's historic default
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(raw)))
	if err != nil || n <= 0 {
		return 8192
	}
	return n
}

// fence is a no-op: inotify queues an event before the call that made the change returns.
func (w *watcher) fence() {}
