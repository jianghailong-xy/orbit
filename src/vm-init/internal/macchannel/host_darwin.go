package macchannel

import "golang.org/x/sys/unix"

func hostFacts() (f HostFacts) {
	f.Model, _ = unix.Sysctl("hw.model")
	f.MacOS, _ = unix.Sysctl("kern.osproductversion")
	cpus, _ := unix.SysctlUint32("hw.ncpu")
	f.CPUs = int(cpus)
	f.MemoryBytes, _ = unix.SysctlUint64("hw.memsize")
	return f
}
