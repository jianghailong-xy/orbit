//go:build !darwin && !windows

package macchannel

import "runtime"

// The Linux build runs the tests only.

func hostFacts() HostFacts { return HostFacts{Model: runtime.GOARCH, CPUs: runtime.NumCPU()} }
