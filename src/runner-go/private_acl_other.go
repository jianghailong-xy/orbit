//go:build !windows

package main

import "os"

// modeBitsMeanAccess: a file's mode bits are who may open it.
const modeBitsMeanAccess = true

// chmodPrivate sets path's mode: on Unix the mode is the whole of who may open it.
func chmodPrivate(path string, perm os.FileMode) error { return os.Chmod(path, perm) }

// fchmodPrivate is chmodPrivate for an open file.
func fchmodPrivate(f *os.File, perm os.FileMode) error { return f.Chmod(perm) }

// privateACLProblem has nothing to add on Unix, where the mode bits the caller checks are the access list.
func privateACLProblem(string) error { return nil }

// protectPrivateRoot has nothing to do on Unix: a directory's mode is not inherited.
func protectPrivateRoot(string) error { return nil }
