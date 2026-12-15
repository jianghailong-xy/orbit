// Package winpath is the Windows path rule of docs/windows-sandbox-design.md §7, shared by PID 1, which checks a
// path before it opens a call, and the agent, which checks it again before it acts on it.
package winpath

import (
	"errors"
	"strings"
)

// ErrPath is the one refusal for every path the rule turns away.
var ErrPath = errors.New("A Windows sandbox path is drive-absolute, as in C:/work/out.txt.")

const MaxBytes = 4096

// Check accepts a drive-absolute path, `C:\…` or `C:/…` for any drive letter, and refuses UNC paths and the `\\?\`
// and `\\.\` prefixes, any `..` segment, a second colon (an alternate data stream), a reserved device name in any
// segment, a NUL byte and more than 4,096 bytes.
func Check(p string) error {
	if len(p) > MaxBytes || len(p) < 3 || strings.IndexByte(p, 0) >= 0 {
		return ErrPath
	}
	letter := p[0] | 0x20
	if letter < 'a' || letter > 'z' || p[1] != ':' || (p[2] != '\\' && p[2] != '/') {
		return ErrPath
	}
	if strings.IndexByte(p[2:], ':') >= 0 {
		return ErrPath
	}
	for _, seg := range strings.FieldsFunc(p[3:], isSep) {
		if seg == ".." || Reserved(seg) {
			return ErrPath
		}
	}
	return nil
}

// CheckName accepts one relative name inside an archive: the same segment rules, no drive, no root.
func CheckName(name string) error {
	if name == "" || len(name) > MaxBytes || strings.IndexByte(name, 0) >= 0 || strings.IndexByte(name, ':') >= 0 ||
		isSep(rune(name[0])) {
		return ErrPath
	}
	for _, seg := range strings.FieldsFunc(name, isSep) {
		if seg == ".." || Reserved(seg) {
			return ErrPath
		}
	}
	return nil
}

// Normalize turns every / into \.
func Normalize(p string) string { return strings.ReplaceAll(p, "/", `\`) }

func isSep(r rune) bool { return r == '/' || r == '\\' }

// Reserved reports whether a path segment names a DOS device: CON, PRN, AUX, NUL, COM1–COM9 or LPT1–LPT9 (and the
// superscript digits Windows also accepts), with or without an extension, in any case, with trailing spaces or dots.
func Reserved(seg string) bool {
	base := seg
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	base = strings.ToUpper(strings.TrimRight(base, " ."))
	switch base {
	case "CON", "PRN", "AUX", "NUL":
		return true
	}
	if len(base) < 4 || (base[:3] != "COM" && base[:3] != "LPT") {
		return false
	}
	switch base[3:] {
	case "1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³":
		return true
	}
	return false
}
