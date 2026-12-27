package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"time"
)

// A restore unplugs the guest's display and plugs it in again some 6 ms later. When WindowServer sees the first, it puts up a
// display of its own instead, and the Dock takes the wallpaper away, draws its icons for that one, and only then answers for the
// real display again: seconds of black desktop (docs/macos-sandbox-research.md). It moves its windows to a display last of
// all, so once they have the display's size the desktop is whole.
//
// The host sets the clock right after a restore and at no other time. From then on serve watches the windows, and a file
// says that the desktop is not known to be whole. A screenshot waits for that file to go, and for redrawLimit at most.

// redrawLimit is counted from the restore, so no later screenshot waits, whatever became of the Dock. The longest redraw
// measured was over 12 s after the agent's first answer, on a Mac under load.
const redrawLimit = 20 * time.Second

var osascriptPath = "/usr/bin/osascript"

// watchWindows prints a desktop as JSON ten times a second. The first active display is the main one if there is one: after
// some restores macOS has none, while the one display is active and drawn.
const watchWindows = `
ObjC.import('CoreGraphics'); ObjC.import('Foundation')
const out = $.NSFileHandle.fileHandleWithStandardOutput
for (;;) {
  const ids = Ref(), n = Ref()
  const active = $.CGGetActiveDisplayList(1, ids, n) == 0 && n[0] > 0
  const size = $.CGDisplayBounds(active ? ids[0] : 0).size
  const windows = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0)))
  const dock = windows.filter(w => w.kCGWindowOwnerName == 'Dock').map(w => ({layer: w.kCGWindowLayer, w: w.kCGWindowBounds.Width, h: w.kCGWindowBounds.Height}))
  out.writeData($(JSON.stringify({w: size.width, h: size.height, dock}) + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
  delay(0.1)
}`

type desktop struct {
	W, H float64 // the active display's size
	Dock []struct {
		Layer int
		W, H  float64
	}
}

// whole says whether the wallpaper and the Dock itself, which are the Dock's windows below all others and above them, are
// there and drawn for the active display.
func (d desktop) whole() bool {
	below, above := false, false
	for _, w := range d.Dock {
		if w.W != d.W || w.H != d.H {
			return false
		}
		below, above = below || w.Layer < 0, above || w.Layer > 0
	}
	return below && above
}

// watchDesktop removes file once the desktop is whole. If it cannot tell, the file stays.
func watchDesktop(file string) error {
	ctx, cancel := context.WithTimeout(context.Background(), redrawLimit)
	defer cancel()
	cmd := exec.CommandContext(ctx, osascriptPath, "-l", "JavaScript", "-e", watchWindows)
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	for lines := bufio.NewScanner(out); lines.Scan(); {
		var d desktop
		if json.Unmarshal(lines.Bytes(), &d) == nil && d.whole() {
			cancel()
			_ = cmd.Wait()
			return os.Remove(file)
		}
	}
	return cmd.Wait()
}

// awaitDesktop returns once file is gone, or false when redrawLimit has passed since the restore that it records.
func awaitDesktop(file string) (whole bool) {
	b, err := os.ReadFile(file)
	if err != nil {
		return true
	}
	restored, err := time.Parse(time.RFC3339Nano, string(b))
	left := time.Until(restored.Add(redrawLimit))
	if err != nil || left <= 0 || left > redrawLimit {
		return true // that restore is long past
	}
	for end := time.Now().Add(left); time.Now().Before(end); time.Sleep(50 * time.Millisecond) {
		if _, err := os.Stat(file); errors.Is(err, os.ErrNotExist) {
			return true
		}
	}
	return false
}
