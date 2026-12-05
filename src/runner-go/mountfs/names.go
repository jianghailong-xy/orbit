package mountfs

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

// The name rules of plan §3.3 and the canonical form of §3.4. They are the same on every runner
// OS: a name a Linux runner accepts must also be valid on a Mac or Windows checkout of the branch.

const (
	// MaxNameBytes is the cap on one component (§4, E37).
	MaxNameBytes = 255
	// MaxDepth is the cap on a path's components (§4, E38).
	MaxDepth = 64
)

// validName is §3.3's lexical rule for one component: the decoder already refuses an empty name,
// ".", "..", a "/" and a NUL (MALFORMED_PATH); this adds valid UTF-8. A request that breaks it
// proves a hostile or broken daemon, and the mount ends (E35).
func validName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, "/\x00") {
		return false
	}
	return utf8.ValidString(name)
}

// checkCaps applies §4's caps to a path whose full form on the runner would be rootLen units of
// root, a separator and the components joined (E37–E39). A component is capped in bytes; the
// full path in the OS's own unit (pathLen): bytes, or UTF-16 units on Windows.
func checkCaps(rootLen, maxFullPath int, comps Path) Errno {
	if len(comps) > MaxDepth {
		return ENAMETOOLONG
	}
	full := rootLen
	for _, c := range comps {
		if len(c) > MaxNameBytes {
			return ENAMETOOLONG
		}
		full += 1 + pathLen(c)
	}
	if full > maxFullPath {
		return ENAMETOOLONG
	}
	return OK
}

// hfsIgnorable reports a code point HFS+ ignores when it compares names (§3.3).
func hfsIgnorable(r rune) bool {
	return (r >= 0x200C && r <= 0x200F) || (r >= 0x202A && r <= 0x202E) || (r >= 0x206A && r <= 0x206F) || r == 0xFEFF
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return false
		}
	}
	return true
}

// canonical is §3.4's canonical form of one component, used only to decide whether a name is
// `.git`, a hidden name or a denied name: NFC, Unicode default case folding, HFS+ ignorable code
// points removed, then everything from the first ":" removed and trailing dots and spaces removed.
// The cut at the colon comes before the trim, so `.git .:stream` is `.git` too.
func canonical(name string) string {
	s := foldOnly(name)
	if i := strings.IndexByte(s, ':'); i >= 0 {
		s = s[:i]
	}
	return strings.TrimRight(s, ". ")
}

// foldOnly is the canonical form's first three steps: NFC, case folding, ignorables removed.
func foldOnly(s string) string {
	if isASCII(s) {
		return strings.ToLower(s)
	}
	s = cases.Fold().String(norm.NFC.String(s))
	return strings.Map(func(r rune) rune {
		if hfsIgnorable(r) {
			return -1
		}
		return r
	}, s)
}

// isDotGit reports whether a canonical name is `.git` or one of the 8.3 forms §3.4 names: `git~1`,
// and `gi7eba~` followed by a digit.
func isDotGit(canon string) bool {
	if canon == ".git" || canon == "git~1" {
		return true
	}
	const short = "gi7eba~"
	return len(canon) > len(short) && strings.HasPrefix(canon, short) && canon[len(short)] >= '0' && canon[len(short)] <= '9'
}

// hiddenName reports a name the mount never shows, whatever holds it: `.git` in any alias (E1–E3,
// E8–E13) and `..namedfork` (E15).
func hiddenName(canon string) bool {
	return isDotGit(canon) || canon == "..namedfork"
}

// explorerActive is E34: on a Windows runner, the files that make Explorer fetch icons from a
// UNC path the owner never chose are not made, written or renamed to by the mount.
func explorerActive(name string) bool {
	if !explorerRules {
		return false
	}
	c := canonical(name)
	if c == "desktop.ini" {
		return true
	}
	for _, ext := range []string{".lnk", ".url", ".scf", ".library-ms", ".searchconnector-ms"} {
		if strings.HasSuffix(c, ext) {
			return true
		}
	}
	return false
}

var (
	dosDevice  = regexp.MustCompile(`^(?:CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]|CONIN\$|CONOUT\$|CLOCK\$)$`)
	shortAlias = regexp.MustCompile(`^[^.~]{1,6}~[1-9][0-9]*(?:\.[^.]{1,3})?$`)
)

// portableName is §3.3's filter on every name the sandbox creates (create, mkdir, symlink, rename
// target); a name that fails it is EINVAL (E40).
func portableName(name string) bool {
	for _, r := range name {
		if r < 0x20 || r == 0x7F || strings.ContainsRune(`\:*?"<>|`, r) || hfsIgnorable(r) {
			return false
		}
	}
	if strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return false
	}
	// A DOS device name, with or without an extension or trailing spaces, in any case.
	base := name
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	if dosDevice.MatchString(strings.ToUpper(strings.TrimRight(base, " "))) {
		return false
	}
	if shortAlias.MatchString(name) {
		return false
	}
	if !norm.NFC.IsNormalString(name) {
		return false
	}
	return !strings.EqualFold(name, "..namedfork")
}
