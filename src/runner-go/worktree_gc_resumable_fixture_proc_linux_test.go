//go:build linux

package main

import "testing"

func (f *resumableFixture) installFocusedProcessTable(t *testing.T) {
	f.procTable = standOnFocusedProcessTable(t)
}

func (f *resumableFixture) trackProcTablePID(t *testing.T, pid int) {
	if f.procTable != nil {
		f.procTable.trackPID(t, pid)
	}
}

func (f *resumableFixture) useWholeHostProcessTable(t *testing.T) {
	if f.procTable != nil {
		f.procTable.useWholeHost(t)
		return
	}
	standOnWholeHostProcessTable(t)
}
