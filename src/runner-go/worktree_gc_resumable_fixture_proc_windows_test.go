//go:build windows

package main

import "testing"

func (f *resumableFixture) installFocusedProcessTable(t *testing.T) {}

func (f *resumableFixture) trackProcTablePID(t *testing.T, pid int) {}

func (f *resumableFixture) useWholeHostProcessTable(t *testing.T) {}
