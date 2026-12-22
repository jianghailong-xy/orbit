//go:build !darwin && !windows

package macvm

import (
	"context"
	"errors"
	"os"
)

// The Linux build runs the tests only.

func ConsoleIsLocked(context.Context) (bool, error) { return false, errors.ErrUnsupported }

func cloneFile(src, dst string) error {
	b, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	return os.WriteFile(dst, b, 0o600)
}
