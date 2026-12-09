package main

import "testing"

// A Windows path is one word both PowerShell and Git Bash run only with a drive, forward slashes and nothing
// either shell reads specially; an 8.3 name's "~" is such a word, a space or a quote is not.
func TestWindowsWordSafeTakesOnlyAPathBothShellsRunAsItStands(t *testing.T) {
	for word, want := range map[string]bool{
		"C:/Users/walker/.orbit/bin/orbit.exe":     true,
		"c:/Users/JOHNSM~1/.orbit/bin/orbit.exe":   true,
		`C:\Users\walker\.orbit\bin\orbit.exe`:     false,
		"C:/Users/John Smith/.orbit/bin/orbit.exe": false,
		"C:/Users/o'brien/.orbit/bin/orbit.exe":    false,
		"C:/Users/a$b/.orbit/bin/orbit.exe":        false,
		"C:/Users/a(b)/.orbit/bin/orbit.exe":       false,
		"/usr/local/bin/orbit":                     false,
		"C:orbit.exe":                              false,
		"1:/orbit.exe":                             false,
		"C:/":                                      false,
		"//server/share/orbit.exe":                 false,
	} {
		if got := windowsWordSafe(word); got != want {
			t.Errorf("windowsWordSafe(%q) = %v, want %v", word, got, want)
		}
	}
}
