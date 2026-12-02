package main

import (
	"os"
	"testing"
)

// readFileString is path's content, or the test's end.
func readFileString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
