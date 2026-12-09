//go:build !windows

package main

// enableGitLongPaths has nothing to do off Windows: no path limit applies to git there.
func enableGitLongPaths() {}
