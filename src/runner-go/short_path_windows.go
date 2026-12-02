package main

import "golang.org/x/sys/windows"

// windowsShortPath is path's short 8.3 form (C:\Users\JOHNSM~1\...), "" when Windows has none for it: a volume
// can be set to make no short names.
func windowsShortPath(path string) string {
	long, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return ""
	}
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetShortPathName(long, &buf[0], uint32(len(buf)))
	if err != nil || n == 0 || int(n) > len(buf) {
		return ""
	}
	return windows.UTF16ToString(buf[:n])
}
