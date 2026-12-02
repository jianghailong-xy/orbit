//go:build !windows

package main

import (
	"os"
	"testing"
)

// loosenForEveryone lets every account read path.
func loosenForEveryone(t *testing.T, path string) {
	t.Helper()
	if err := os.Chmod(path, 0o644); err != nil {
		t.Fatal(err)
	}
}
