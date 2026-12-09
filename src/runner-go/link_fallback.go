package main

import "os"

// linkPath makes link point at target. A symbolic link where the system allows one; where Windows refuses it to this
// account (no Developer Mode and no SeCreateSymbolicLinkPrivilege, the default for a standard user), a junction for a
// directory and a hard link for a file, which need no privilege. Both are removed with os.Remove without touching
// what they point at, as a symbolic link is.
func linkPath(target, link string) error {
	err := os.Symlink(target, link)
	if err == nil || !symlinkRefused(err) {
		return err
	}
	info, serr := os.Stat(target)
	if serr != nil {
		return err
	}
	if info.IsDir() {
		return createJunction(target, link)
	}
	return os.Link(target, link)
}
