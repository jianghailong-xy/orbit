package main

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows/registry"
)

// windowsLoginPath is the PATH this Windows user gets when they sign in. Windows has no login shell to ask:
// a new sign-in builds PATH from the machine's environment and then the user's, both in the registry, so
// read them there. It is also what a PATH the runner inherited from a long-running parent lacks: a tool
// installed since that parent started (Git, Node, an engine) is in the registry and not yet in it.
//
// The directories Windows tools are known to need on top follow (windowsToolDirs), the way the Unix
// service PATH gets the engine installers' directories (runnerEnginePath).
func windowsLoginPath() string {
	machine := registryPath(registry.LOCAL_MACHINE, `SYSTEM\CurrentControlSet\Control\Session Manager\Environment`)
	user := registryPath(registry.CURRENT_USER, `Environment`)
	return composeWindowsLoginPath(machine, user, os.Getenv("PATH"), windowsToolDirs())
}

// registryPath is the Path value under key, its %VARIABLES% expanded. Empty when it cannot be read.
func registryPath(root registry.Key, key string) string {
	k, err := registry.OpenKey(root, key, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	value, kind, err := k.GetStringValue("Path")
	if err != nil {
		return ""
	}
	if kind == registry.EXPAND_SZ {
		if expanded, err := registry.ExpandString(value); err == nil {
			value = expanded
		}
	}
	return value
}

// windowsToolDirs lists the directories a Windows runner's PATH needs whether or not an installer put them
// on the user's: npm's global bin, where `npm install -g` puts an engine's .cmd shim (it may not exist until
// the first such install), and Git for Windows' cmd (git) and usr\bin (bash and the Unix tools agents run),
// when Git is installed.
func windowsToolDirs() []string {
	home := userHome()
	dirs := []string{filepath.Join(windowsAppData(home), "npm")}
	if git := gitForWindowsDir(home); git != "" {
		dirs = append(dirs, filepath.Join(git, "cmd"), filepath.Join(git, "usr", "bin"))
	}
	return dirs
}

// gitForWindowsDir is where Git for Windows is installed, "" if it is not: the InstallPath its installer
// records for a machine-wide or a per-user install, else its default directories. A directory counts only
// with cmd\git.exe in it.
func gitForWindowsDir(home string) string {
	var candidates []string
	for _, root := range []registry.Key{registry.LOCAL_MACHINE, registry.CURRENT_USER} {
		if k, err := registry.OpenKey(root, `SOFTWARE\GitForWindows`, registry.QUERY_VALUE); err == nil {
			if dir, _, err := k.GetStringValue("InstallPath"); err == nil && dir != "" {
				candidates = append(candidates, dir)
			}
			k.Close()
		}
	}
	if programFiles := os.Getenv("ProgramFiles"); programFiles != "" {
		candidates = append(candidates, filepath.Join(programFiles, "Git"))
	}
	candidates = append(candidates, filepath.Join(windowsLocalAppData(home), "Programs", "Git"))
	for _, dir := range candidates {
		if fi, err := os.Stat(filepath.Join(dir, "cmd", "git.exe")); err == nil && !fi.IsDir() {
			return dir
		}
	}
	return ""
}

// composeWindowsLoginPath is a Windows sign-in's PATH: the machine's entries, then the user's, as Windows
// composes them, then toolDirs where they are missing. When the registry gave nothing, the inherited PATH
// stands in for both, and failing that the system directories every Windows has.
func composeWindowsLoginPath(machine, user, inherited string, toolDirs []string) string {
	path := unionPath(machine, user)
	if path == "" {
		path = inherited
	}
	if path == "" {
		root := os.Getenv("SystemRoot")
		if root == "" {
			root = `C:\Windows`
		}
		path = joinPathList([]string{filepath.Join(root, "System32"), root, filepath.Join(root, "System32", "Wbem")})
	}
	return unionPath(path, joinPathList(toolDirs))
}
