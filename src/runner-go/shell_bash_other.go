//go:build !windows

package main

// agentBash is the bash the runner hands a command line to with `bash -lc`: the one on PATH.
func agentBash() string { return "bash" }
