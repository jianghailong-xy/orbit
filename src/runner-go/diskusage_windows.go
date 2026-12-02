//go:build windows

package main

import "golang.org/x/sys/windows"

// diskUsage reports the free and total bytes of the volume holding `path`. Free is what GetDiskFreeSpaceEx gives
// this account, which honours a disk quota: like Bavail on Unix, it is what an agent process can actually write.
func diskUsage(path string) (free uint64, total uint64, ok bool) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, 0, false
	}
	var available, totalBytes, totalFree uint64
	if err := windows.GetDiskFreeSpaceEx(p, &available, &totalBytes, &totalFree); err != nil || totalBytes == 0 {
		return 0, 0, false
	}
	return available, totalBytes, true
}
