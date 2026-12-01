//go:build !windows

package main

// protectOwnerOnlyDir has nothing to add where file modes hold: the socket and token in dir are made 0600.
func protectOwnerOnlyDir(string) error { return nil }
