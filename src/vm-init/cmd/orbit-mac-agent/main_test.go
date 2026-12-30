//go:build !windows

package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"orbit/vm-init/internal/ctl"
)

func TestScreenshotReportsCaptureError(t *testing.T) {
	path := filepath.Join(t.TempDir(), "screencapture")
	script := "#!/bin/sh\necho 'screencapture: could not create image from display' >&2\nexit 1\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	old := screenCapturePath
	screenCapturePath = path
	t.Cleanup(func() { screenCapturePath = old })

	var out, errw bytes.Buffer
	code := screenshot(filepath.Join(t.TempDir(), "redrawing"), &out, &errw)
	if code != ctl.ExitRefused || !strings.Contains(errw.String(), "could not create image from display") ||
		!strings.Contains(errw.String(), "exit status 1") {
		t.Fatalf("code %d, stdout %q, stderr %q", code, out.String(), errw.String())
	}
}

func TestScreenshotNamesTheDisplay(t *testing.T) {
	fakeTool(t, &screenCapturePath, `for file; do :; done; echo "$@" > "$file"`+"\n")
	var out, errw bytes.Buffer
	code := screenshot(filepath.Join(t.TempDir(), "redrawing"), &out, &errw)
	if code != 0 || !strings.HasPrefix(out.String(), "-x -t png -D 1 /") {
		t.Errorf("code %d, stdout %q, stderr %q", code, out.String(), errw.String())
	}
}
