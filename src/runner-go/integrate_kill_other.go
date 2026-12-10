//go:build !linux && !darwin

package main

import "os/exec"

func isSigkillExit(*exec.ExitError) bool { return false }
