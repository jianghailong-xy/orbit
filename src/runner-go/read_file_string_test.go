package main

import (
	"os"
	"testing"
)

// readFileString is built on every platform: tests in files with and without a build constraint use it.
func readFileString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
