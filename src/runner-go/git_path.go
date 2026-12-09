package main

import "path/filepath"

// gitPathOut is a path git printed, in this system's spelling. Git for Windows prints C:/Users/x with forward
// slashes, and a root kept in that spelling is not the C:\Users\x the runner builds its own paths from: the merge
// scratch named by hashing the root, a checkout matched against `git worktree list`, a prefix comparison, all miss.
// Elsewhere git already prints the cleaned path, and this changes nothing.
func gitPathOut(out string, err error) (string, error) {
	if err != nil || out == "" {
		return out, err
	}
	return filepath.Clean(filepath.FromSlash(out)), nil
}
