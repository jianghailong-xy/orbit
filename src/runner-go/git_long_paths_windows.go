//go:build windows

package main

import (
	"os"
	"strconv"
	"strings"
)

// enableGitLongPaths sets core.longpaths=true for every git the runner, and every session it starts, runs. Git for
// Windows stops at MAX_PATH (260 characters) without it, and a session checkout sits deep below the workspace: a
// node_modules tree, or a long branch name in the worktree's path, is past that limit, and the checkout or the
// worktree removal fails on it. It is handed down as GIT_CONFIG_COUNT/KEY/VALUE, git's own environment spelling of
// `-c`, after whatever pairs are already there; a core.longpaths the environment already sets is kept.
func enableGitLongPaths() {
	addGitConfigEnv("core.longpaths", "true")
}

func addGitConfigEnv(key, value string) {
	count, err := strconv.Atoi(os.Getenv("GIT_CONFIG_COUNT"))
	if err != nil || count < 0 {
		count = 0
	}
	for i := 0; i < count; i++ {
		if strings.EqualFold(os.Getenv("GIT_CONFIG_KEY_"+strconv.Itoa(i)), key) {
			return
		}
	}
	_ = os.Setenv("GIT_CONFIG_KEY_"+strconv.Itoa(count), key)
	_ = os.Setenv("GIT_CONFIG_VALUE_"+strconv.Itoa(count), value)
	_ = os.Setenv("GIT_CONFIG_COUNT", strconv.Itoa(count+1))
}
