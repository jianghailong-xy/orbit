//go:build !linux

package main

import "testing"

// Only Linux's process table is read through a directory (procDir), so only there is it the suite's own.
func isolateProcessTable(string) {}

func showProcess(*testing.T, int) {}
