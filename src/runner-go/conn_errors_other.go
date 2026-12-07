//go:build !windows

package main

// platformConnDropErrors adds nothing on Unix: syscall.ECONNREFUSED and its kin are what a socket returns.
var platformConnDropErrors []error
