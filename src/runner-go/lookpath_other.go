//go:build !windows

package main

import (
	"os"
	"path/filepath"
)

// executableIn is dir's file named bin, when it is a file someone may execute.
func executableIn(dir, bin string) (string, bool) {
	full := filepath.Join(dir, bin)
	if fi, err := os.Stat(full); err == nil && !fi.IsDir() && fi.Mode()&0o111 != 0 {
		return full, true
	}
	return "", false
}
