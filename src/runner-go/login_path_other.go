//go:build !windows

package main

// windowsLoginPath is called on Windows only (loginPath, userLoginPath); see login_path_windows.go.
func windowsLoginPath() string { return "" }
