//go:build !linux

package main

import (
	"fmt"
	"os"
)

const (
	containerCommand       = "container"
	containerCompatCommand = "orbit-container"
)

func runContainerBootstrap(_ []string) int {
	fmt.Fprintln(os.Stderr, "orbit-container: container bootstrap is only supported on Linux")
	return 1
}
