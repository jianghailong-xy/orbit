//go:build windows

package main

import "testing"

type focusedProcessTable struct{}

func standOnFocusedProcessTable(t *testing.T) *focusedProcessTable { return nil }

func (f *focusedProcessTable) trackPID(t *testing.T, pid int) {}

func (f *focusedProcessTable) useWholeHost(t *testing.T) {}
