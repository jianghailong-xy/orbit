//go:build !windows

package main

import (
	"os"
	"path/filepath"
	"strings"
)

// procDir is Linux's process table. A variable only so a test can stand on a machine without one.
var procDir = "/proc"

// occupiedCheckouts names the directories under root that something else is in: a process, by its working
// directory, its executable or a file it holds open, or a mount, which os.RemoveAll would go straight
// through and empty whatever it shows. An error means this machine cannot say, as on any platform without
// Linux's /proc, and the caller keeps every checkout. Another user's process is not readable to a runner
// that is not root, and is not looked for: their processes have no business in a checkout this runner
// owns (procHolder).
func occupiedCheckouts(root string) (map[string]bool, error) {
	if _, err := os.Readlink(filepath.Join(procDir, "self", "cwd")); err != nil {
		return nil, err
	}
	procs, err := os.ReadDir(procDir)
	if err != nil {
		return nil, err
	}
	mounts, err := os.ReadFile(filepath.Join(procDir, "self", "mountinfo"))
	if err != nil {
		return nil, err
	}
	roots := []string{root}
	if resolved, err := filepath.EvalSymlinks(root); err == nil && resolved != root {
		roots = append(roots, resolved)
	}
	occupied := map[string]bool{}
	mark := func(target string) {
		for _, r := range roots {
			if rest, ok := strings.CutPrefix(target, r+string(filepath.Separator)); ok {
				name, _, _ := strings.Cut(rest, string(filepath.Separator))
				occupied[name] = true
			}
		}
	}
	unescape := strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)
	for _, line := range strings.Split(string(mounts), "\n") {
		if fields := strings.Fields(line); len(fields) > 4 {
			mark(unescape.Replace(fields[4]))
		}
	}
	note := func(link string) {
		if target, err := os.Readlink(link); err == nil {
			mark(strings.TrimSuffix(target, " (deleted)"))
		}
	}
	for _, p := range procs {
		if p.Name()[0] < '0' || p.Name()[0] > '9' {
			continue
		}
		proc := filepath.Join(procDir, p.Name())
		note(filepath.Join(proc, "cwd"))
		note(filepath.Join(proc, "exe"))
		fds, err := os.ReadDir(filepath.Join(proc, "fd"))
		if err != nil {
			continue // exited since the listing, or another user's
		}
		for _, fd := range fds {
			note(filepath.Join(proc, "fd", fd.Name()))
		}
	}
	return occupied, nil
}

// moveCheckoutAside renames a checkout out of its path, before it is removed under the other name.
func moveCheckoutAside(path, aside string) error {
	return os.Rename(path, aside)
}
