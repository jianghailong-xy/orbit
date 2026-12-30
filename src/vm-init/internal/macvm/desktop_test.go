//go:build !windows

package macvm

import (
	"bytes"
	_ "embed" // the lab's Mac has the test's binary and not testdata
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// The desktop's 2048x1536 pixels are compared in cells of 16x16, by their mean colour. testdata/desktop holds four of the
// image's own screenshots reduced to that: the complete desktop that others are held to, and three that are not complete.
var cells = image.Rect(0, 0, 128, 96)

//go:embed testdata/desktop/complete.png
var completeDesktop []byte

const cellTolerance = 24 // of 255. Two complete desktops differ by 1; a black wallpaper or a dialog, by 150 and more.

// What differs between two complete desktops: the clock, the Calendar, Weather and Photos widgets, and the Dock's calendar.
var changing = []image.Rectangle{image.Rect(98, 0, 128, 4), image.Rect(1, 5, 46, 50), image.Rect(54, 88, 61, 96)}

func reduce(im image.Image) *image.RGBA {
	b, out := im.Bounds(), image.NewRGBA(cells)
	w, h := b.Dx()/cells.Dx(), b.Dy()/cells.Dy()
	for y := range cells.Dy() {
		for x := range cells.Dx() {
			var sum [3]int
			for j := range h {
				for i := range w {
					r, g, b, _ := im.At(b.Min.X+x*w+i, b.Min.Y+y*h+j).RGBA()
					sum[0], sum[1], sum[2] = sum[0]+int(r>>8), sum[1]+int(g>>8), sum[2]+int(b>>8)
				}
			}
			n := w * h
			out.SetRGBA(x, y, color.RGBA{uint8(sum[0] / n), uint8(sum[1] / n), uint8(sum[2] / n), 255})
		}
	}
	return out
}

func readPNG(t *testing.T, path string) image.Image {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	im, err := png.Decode(f)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return im
}

// desktopFault says what keeps a screenshot from being the image's whole desktop, its wallpaper, menu bar and Dock with
// nothing over them, or "" if it is.
func desktopFault(t *testing.T, im image.Image) string {
	t.Helper()
	if b := im.Bounds(); b.Dx() < cells.Dx() || b.Dx()%cells.Dx() != 0 || b.Dx()*3 != b.Dy()*4 {
		return fmt.Sprintf("the screenshot is %dx%d", b.Dx(), b.Dy())
	}
	complete, err := png.Decode(bytes.NewReader(completeDesktop))
	if err != nil {
		t.Fatal(err)
	}
	want, got := reduce(complete), reduce(im)
	off, all, worst, where := map[string]int{}, map[string]int{}, 0, image.Point{}
	for y := range cells.Dy() {
	next:
		for x := range cells.Dx() {
			p := image.Pt(x, y)
			for _, r := range changing {
				if p.In(r) {
					continue next
				}
			}
			part := "wallpaper"
			switch {
			case y < 4:
				part = "menu bar"
			case y >= 88:
				part = "Dock"
			}
			all[part]++
			a, b, d := want.RGBAAt(x, y), got.RGBAAt(x, y), 0
			for _, v := range []int{int(a.R) - int(b.R), int(a.G) - int(b.G), int(a.B) - int(b.B)} {
				d = max(d, v, -v)
			}
			if d > cellTolerance {
				off[part]++
			}
			if d > worst {
				worst, where = d, p
			}
		}
	}
	if len(off) == 0 {
		return ""
	}
	return fmt.Sprintf("the desktop is not complete: of its cells, %d of %d in the wallpaper, %d of %d in the menu bar and %d of %d in the Dock differ, by %d at most, at cell %v",
		off["wallpaper"], all["wallpaper"], off["menu bar"], all["menu bar"], off["Dock"], all["Dock"], worst, where)
}

func TestDesktopFault(t *testing.T) {
	for _, c := range []struct {
		name     string
		complete bool
	}{{"complete", true}, {"no-wallpaper", false}, {"no-dock", false}, {"dialog", false}} {
		fault := desktopFault(t, readPNG(t, filepath.Join("testdata/desktop", c.name+".png")))
		t.Logf("%s: %q", c.name, fault)
		if (fault == "") != c.complete {
			t.Errorf("%s: %q", c.name, fault)
		}
	}
}

// TestDesktopFiles holds the screenshots that ORBIT_MACVM_DESKTOPS matches, a glob, to the complete desktop.
func TestDesktopFiles(t *testing.T) {
	glob := os.Getenv("ORBIT_MACVM_DESKTOPS")
	if glob == "" {
		t.Skip("ORBIT_MACVM_DESKTOPS names no screenshots")
	}
	paths, err := filepath.Glob(glob)
	if err != nil || len(paths) == 0 {
		t.Fatalf("%s matches %d files: %v", glob, len(paths), err)
	}
	for _, path := range paths {
		if fault := desktopFault(t, readPNG(t, path)); fault != "" {
			t.Errorf("%s: %s", filepath.Base(path), fault)
		} else {
			t.Logf("%s: complete", filepath.Base(path))
		}
	}
}
