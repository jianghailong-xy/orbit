//go:build windows

package main

// The tests compare the bytes git writes with the bytes they committed, as on Linux and macOS. Git for Windows ships
// core.autocrlf=true in its system config (so do GitHub's Windows runners), which writes every checkout with CRLF; the
// runner itself leaves line endings to git, so pinning them here changes no behaviour under test, only what a byte
// comparison sees. Every git a test starts, directly or through the runner, inherits it.
func init() {
	addGitConfigEnv("core.autocrlf", "false")
}
