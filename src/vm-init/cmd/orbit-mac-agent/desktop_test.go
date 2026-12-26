//go:build !windows

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// What watchWindows printed in a restored guest: whole, and as the Dock drew its icons for WindowServer's own display.
const (
	wholeDesktop = `{"w":1024,"h":768,"dock":[{"layer":-2147483624,"w":1024,"h":768},{"layer":20,"w":1024,"h":768}]}`
	blackDesktop = `{"w":1024,"h":768,"dock":[{"layer":-2147483624,"w":1920,"h":1080},{"layer":20,"w":1024,"h":768}]}`
	noWallpaper  = `{"w":1024,"h":768,"dock":[{"layer":20,"w":1024,"h":768}]}`
	noDockItself = `{"w":1024,"h":768,"dock":[{"layer":-2147483624,"w":1024,"h":768}]}`
	dockGone     = `{"w":1024,"h":768,"dock":[]}`
)

func TestDesktopWhole(t *testing.T) {
	for line, want := range map[string]bool{wholeDesktop: true, blackDesktop: false, noWallpaper: false, noDockItself: false, dockGone: false} {
		var d desktop
		if err := json.Unmarshal([]byte(line), &d); err != nil {
			t.Fatal(err)
		}
		if d.whole() != want {
			t.Errorf("whole is %v for %s", !want, line)
		}
	}
}

func fakeTool(t *testing.T, path *string, script string) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "tool")
	if err := os.WriteFile(file, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	old := *path
	*path = file
	t.Cleanup(func() { *path = old })
}

// restoredAgo is the file that serve writes, as of a restore that long ago.
func restoredAgo(t *testing.T, ago time.Duration) string {
	t.Helper()
	file := filepath.Join(t.TempDir(), "redrawing")
	if err := os.WriteFile(file, []byte(time.Now().Add(-ago).UTC().Format(time.RFC3339Nano)), 0o600); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestWatchDesktop(t *testing.T) {
	fakeTool(t, &osascriptPath, "echo '"+blackDesktop+"'; sleep 0.3; echo '"+wholeDesktop+"'; exec sleep 60\n")
	file, start := restoredAgo(t, 0), time.Now()
	if err := watchDesktop(file); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); err == nil || time.Since(start) < 300*time.Millisecond || time.Since(start) > 10*time.Second {
		t.Errorf("the desktop counted as whole after %s, %v", time.Since(start), err)
	}

	fakeTool(t, &osascriptPath, "echo '"+blackDesktop+"'; echo 'no window server' >&2; exit 1\n")
	file = restoredAgo(t, 0)
	if err := watchDesktop(file); err == nil {
		t.Error("a watch that failed gave no error")
	}
	if _, err := os.Stat(file); err != nil {
		t.Errorf("a watch that failed counted the desktop as whole: %v", err)
	}
}

func TestScreenshotWaitsForTheDesktop(t *testing.T) {
	fakeTool(t, &screenCapturePath, `for file; do :; done; echo picture > "$file"`+"\n")
	for _, c := range []struct {
		name     string
		ago      time.Duration // since the restore; 0 is none
		drawn    time.Duration // when the desktop becomes whole, if it does
		min, max time.Duration
		note     bool
	}{
		{name: "never restored", max: time.Second},
		{name: "drawn", ago: time.Millisecond, drawn: 400 * time.Millisecond, min: 400 * time.Millisecond, max: 5 * time.Second},
		{name: "not drawn within the limit", ago: redrawLimit - 500*time.Millisecond, min: 300 * time.Millisecond, max: 5 * time.Second, note: true},
		{name: "not drawn, later", ago: redrawLimit, max: time.Second},
		{name: "a clock set back", ago: -time.Hour, max: time.Second},
	} {
		t.Run(c.name, func(t *testing.T) {
			file := filepath.Join(t.TempDir(), "redrawing")
			if c.ago != 0 {
				file = restoredAgo(t, c.ago)
			}
			if c.drawn > 0 {
				time.AfterFunc(c.drawn, func() { _ = os.Remove(file) })
			}
			var out, errw bytes.Buffer
			start := time.Now()
			code := screenshot(file, &out, &errw)
			if took := time.Since(start); took < c.min || took > c.max {
				t.Errorf("it took %s", took)
			}
			if code != 0 || out.String() != "picture\n" {
				t.Errorf("code %d, %q", code, out.String())
			}
			if strings.Contains(errw.String(), "may be incomplete") != c.note {
				t.Errorf("stderr %q", errw.String())
			}
		})
	}
}
