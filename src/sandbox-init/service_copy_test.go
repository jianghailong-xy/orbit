package main

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestServiceCopyArchiveSkipsLiveMounts(t *testing.T) {
	src := t.TempDir()
	mount := filepath.Join(src, "proc")
	if err := os.Mkdir(mount, 0o755); err != nil {
		t.Fatal(err)
	}
	bind := filepath.Join(src, "resolv.conf")
	for path, value := range map[string]string{
		filepath.Join(mount, "self"): "live data",
		bind:                         "live resolver",
		filepath.Join(src, "server"): "app data",
	} {
		if err := os.WriteFile(path, []byte(value), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	var archive bytes.Buffer
	if err := tarOutTree(&archive, src, map[string]bool{mount: true, bind: true}); err != nil {
		t.Fatal(err)
	}
	dst := t.TempDir()
	if err := tarInTree(&archive, dst, true); err != nil {
		t.Fatal(err)
	}
	copied := filepath.Join(dst, filepath.Base(src))
	got, err := os.ReadFile(filepath.Join(copied, "server"))
	if err != nil || string(got) != "app data" {
		t.Fatalf("ordinary file after an excluded mount: got %q, error %v", got, err)
	}
	for _, entry := range []string{"proc", "resolv.conf"} {
		if _, err := os.Lstat(filepath.Join(copied, entry)); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("excluded mount %s: got %v", entry, err)
		}
	}
}
