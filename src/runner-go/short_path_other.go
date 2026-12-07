//go:build !windows

package main

// windowsShortPath is called on Windows only (windowsCommandWord); see short_path_windows.go.
func windowsShortPath(string) string { return "" }
