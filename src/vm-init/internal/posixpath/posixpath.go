// Package posixpath is the path rule of a macOS sandbox, the Linux sandbox's: absolute, no NUL byte, at most 4,096
// bytes.
package posixpath

import (
	"errors"
	"strings"
)

// ErrPath is the one refusal for every path the rule turns away.
var ErrPath = errors.New("A macOS sandbox path is absolute, as in /Users/orbit/work/out.txt.")

const maxBytes = 4096

func Check(p string) error {
	if len(p) > maxBytes || !strings.HasPrefix(p, "/") || strings.IndexByte(p, 0) >= 0 {
		return ErrPath
	}
	return nil
}
