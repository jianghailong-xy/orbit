//go:build !linux && !darwin

package main

// installerProcessTree is not read on this platform: a timeout is still logged, without the list.
func installerProcessTree(int) []installerProcess { return nil }

func installerProcessAlive(int) bool { return false }
