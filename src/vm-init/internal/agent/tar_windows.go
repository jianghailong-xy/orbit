package agent

import (
	"errors"
	"io"
)

// A Windows guest's agent is never Posix.

func writePosixTar(io.Writer, diag, string) error { return errors.ErrUnsupported }

func extractPosixTar(io.Reader, diag, string) error { return errors.ErrUnsupported }
