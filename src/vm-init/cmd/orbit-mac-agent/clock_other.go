//go:build !darwin && !windows

package main

func setClock(string, []string) bool { return false }
