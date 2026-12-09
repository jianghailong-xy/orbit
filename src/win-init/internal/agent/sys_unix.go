//go:build !windows

package agent

import (
	"context"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"orbit/win-init/internal/wire"
)

// The Linux build: a drive-absolute path C:\x names Root/c/x, and the guest checks that only Windows can answer say
// so.

// fsPath maps a path that passed winpath.Check.
func (a *Agent) fsPath(p string) string {
	drive := strings.ToLower(p[:1])
	rest := strings.ReplaceAll(p[3:], `\`, "/")
	return filepath.Join(a.Root, drive, rest)
}

func setSystemTime(t time.Time) error {
	tv := unix.NsecToTimeval(t.UnixNano())
	return unix.Settimeofday(&tv)
}

func diskFree(path string) (wire.Df, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(path, &st); err != nil {
		return wire.Df{}, err
	}
	bs := uint64(st.Bsize)
	return wire.Df{TotalBytes: st.Blocks * bs, UsedBytes: (st.Blocks - st.Bfree) * bs, FreeBytes: st.Bavail * bs}, nil
}

func postRestore(context.Context) string { return "nothing to renew on a Linux guest" }

func secureBoot(context.Context) wire.Check {
	return wire.Check{OK: false, Detail: "Secure Boot and TPM are checked only in a Windows guest."}
}

func evaluation(context.Context) wire.Check {
	return wire.Check{OK: false, Detail: "The evaluation clock exists only in a Windows guest."}
}

func isReparsePoint(fi fs.FileInfo) bool { return fi.Mode()&fs.ModeSymlink != 0 }

// OpenPort opens the virtio-serial port. A read of nothing (no host on the other side) ends the connection, and the
// caller opens the port again.
func OpenPort(path string) (io.ReadWriteCloser, error) {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return nil, err
	}
	return f, nil
}

// DefaultPort is where the Linux guest finds the agent's port.
const DefaultPort = "/dev/virtio-ports/org.orbit.agent.0"
