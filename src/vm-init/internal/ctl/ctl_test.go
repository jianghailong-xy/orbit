//go:build !windows

package ctl

import (
	"testing"

	"orbit/vm-init/internal/wire"
)

func TestExitCodes(t *testing.T) {
	code := func(c int) *int { return &c }
	for _, c := range []struct {
		e    wire.Ended
		want int
	}{
		{wire.Ended{Code: code(0)}, 0},
		{wire.Ended{Code: code(3)}, 3},
		{wire.Ended{Code: code(-1073741819)}, 1},
		{wire.Ended{Code: code(259)}, 1},
		{wire.Ended{Code: code(137), Killed: wire.KilledByCtl}, 137},
		{wire.Ended{Killed: wire.KilledUnattached, Code: code(137)}, ExitLost},
		{wire.Ended{Killed: wire.KilledReset}, ExitLost},
		{wire.Ended{Killed: wire.KilledSandboxStop}, ExitLost},
	} {
		if got := exitCode(&c.e); got != c.want {
			t.Errorf("%+v: %d, want %d", c.e, got, c.want)
		}
	}
}
