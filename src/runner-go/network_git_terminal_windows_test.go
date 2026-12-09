//go:build windows

package main

import "testing"

// runInTestTerminal has no pseudo-terminal to hand a process on Windows, so a path that needs one fails here.
func runInTestTerminal(t *testing.T, name string) {
	t.Helper()
	t.Fatalf("%s: Windows has no pseudo-terminal to run the path under", name)
}
