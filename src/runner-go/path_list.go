package main

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// pathListSeparator separates the entries of PATH: ":" on Linux and macOS, ";" on Windows, where a ":" is
// part of every drive-letter entry (C:\Windows).
const pathListSeparator = string(os.PathListSeparator)

// splitPathList is a PATH value's entries, empty ones included, in order. Not filepath.SplitList, which
// unquotes on Windows: a PATH taken apart here is joined back, and must come back as it was.
func splitPathList(path string) []string {
	return strings.Split(path, pathListSeparator)
}

// joinPathList is entries as one PATH value.
func joinPathList(entries []string) string {
	return strings.Join(entries, pathListSeparator)
}

// pathEntryKey is what two PATH entries share when they name the same directory: the entry itself, and on
// Windows, whose file names ignore case, the entry in lower case.
func pathEntryKey(dir string) string {
	if runtime.GOOS == "windows" {
		return strings.ToLower(dir)
	}
	return dir
}

// windowsAppData is the user's roaming application data directory (%APPDATA%).
func windowsAppData(home string) string {
	if dir := os.Getenv("APPDATA"); dir != "" {
		return dir
	}
	return filepath.Join(home, "AppData", "Roaming")
}

// windowsLocalAppData is the user's local application data directory (%LOCALAPPDATA%).
func windowsLocalAppData(home string) string {
	if dir := os.Getenv("LOCALAPPDATA"); dir != "" {
		return dir
	}
	return filepath.Join(home, "AppData", "Local")
}

// envHome is the user's home as an engine CLI started with env reads it: HOME, and on Windows USERPROFILE first,
// which is what Node's os.homedir and Python's Path.home read there (a HOME on Windows, which Git Bash sets, is not
// where the engines keep their logins). "" when env names none.
func envHome(env []string) string {
	if runtime.GOOS == "windows" {
		if home := strings.TrimSpace(envValue(env, "USERPROFILE")); home != "" {
			return home
		}
	}
	return strings.TrimSpace(envValue(env, "HOME"))
}
