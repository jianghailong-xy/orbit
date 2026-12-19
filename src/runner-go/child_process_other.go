//go:build !linux

package main

// hasChildProcess answers no: only a Linux managed runner empties its /tmp at start (sweepTmpAtStart), and elsewhere
// the pool says whether a job was handed on, adopted before the sweep.
var hasChildProcess = func() bool { return false }
