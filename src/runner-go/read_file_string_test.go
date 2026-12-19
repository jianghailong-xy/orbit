package main

import (
	"bytes"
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

// readGoSource is os.ReadFile for a test that matches a .go file's text: it gives LF line endings whatever the
// checkout has, since Git for Windows writes CRLF by default and a string spanning lines would never match.
func readGoSource(path string) ([]byte, error) {
	data, err := os.ReadFile(path)
	return bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n")), err
}
