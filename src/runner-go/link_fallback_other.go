//go:build !windows

package main

import (
	"errors"
	"os"
)

// symlinkRefused is false on Unix: a symbolic link needs no privilege there.
func symlinkRefused(error) bool { return false }

func createJunction(string, string) error { return errors.ErrUnsupported }

// isLinkMode is whether a Lstat mode is a symbolic link.
func isLinkMode(mode os.FileMode) bool { return mode&os.ModeSymlink != 0 }
