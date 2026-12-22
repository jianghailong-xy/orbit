package macvm

import (
	"context"
	"fmt"
	"os"
	"os/exec"

	"golang.org/x/sys/unix"
)

// ConsoleIsLocked reports whether the Mac's console session is locked: the keychain key that encrypts a VM's state then
// cannot be used, so nothing restores.
func ConsoleIsLocked(ctx context.Context) (bool, error) {
	out, err := exec.CommandContext(ctx, "/usr/sbin/ioreg", "-n", "Root", "-d1", "-a").Output()
	if err != nil {
		return false, fmt.Errorf("ioreg: %w", err)
	}
	return parseConsoleLocked(out)
}

func cloneFile(src, dst string) error {
	if err := unix.Clonefile(src, dst, unix.CLONE_NOFOLLOW); err != nil {
		return &os.LinkError{Op: "clonefile", Old: src, New: dst, Err: err}
	}
	return nil
}
