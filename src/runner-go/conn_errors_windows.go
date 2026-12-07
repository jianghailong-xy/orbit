//go:build windows

package main

import "golang.org/x/sys/windows"

// platformConnDropErrors are the Winsock errors a refused, reset or aborted connection carries on Windows. The
// syscall package's ECONNREFUSED and its kin are numbers it invents there, which no socket ever returns.
var platformConnDropErrors = []error{windows.WSAECONNREFUSED, windows.WSAECONNRESET, windows.WSAECONNABORTED}
