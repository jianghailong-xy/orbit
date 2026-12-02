package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// defaultPathExt is what Windows runs by extension when PATHEXT is not set.
const defaultPathExt = ".COM;.EXE;.BAT;.CMD"

// executableIn is dir's file Windows would run for bin, read the way exec.LookPath reads it there: Windows
// has no execute bit, an executable is known by its extension. A bin that already ends in a PATHEXT
// extension is looked for as it is; any other is looked for with each extension in PATHEXT's order, so
// "claude" finds claude.exe and "codex" finds npm's codex.cmd.
func executableIn(dir, bin string) (string, bool) {
	exts := pathExts()
	candidates := []string{}
	if ext := strings.ToLower(filepath.Ext(bin)); ext != "" && slices.Contains(exts, ext) {
		candidates = append(candidates, bin)
	} else {
		for _, ext := range exts {
			candidates = append(candidates, bin+ext)
		}
	}
	for _, name := range candidates {
		full := filepath.Join(dir, name)
		if fi, err := os.Stat(full); err == nil && !fi.IsDir() {
			return full, true
		}
	}
	return "", false
}

// pathExts is PATHEXT's extensions in lower case, in its order, or the Windows default's.
func pathExts() []string {
	value := os.Getenv("PATHEXT")
	if value == "" {
		value = defaultPathExt
	}
	var exts []string
	for _, ext := range strings.Split(value, ";") {
		if ext = strings.TrimSpace(ext); ext == "" {
			continue
		}
		if !strings.HasPrefix(ext, ".") {
			ext = "." + ext
		}
		exts = append(exts, strings.ToLower(ext))
	}
	return exts
}
