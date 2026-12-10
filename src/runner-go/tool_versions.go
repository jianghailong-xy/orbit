package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

var toolVersionsManifestPath = "/usr/local/share/orbit/tool-versions.json"

type toolVersionsManifest struct {
	SchemaVersion  int               `json:"schemaVersion"`
	SourceSha      string            `json:"sourceSha"`
	OrbitVersion   string            `json:"orbitVersion"`
	ActualVersions map[string]string `json:"actualVersions"`
}

func isManagedStartup() bool {
	return strings.TrimSpace(os.Getenv("ORBIT_NO_ENGINE_UPDATE")) == "1"
}

func isManagedLinuxImage() bool {
	return runtime.GOOS == "linux" && isManagedStartup()
}

func isExecutableFile(path string) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}
	return info.Mode().IsRegular() && info.Mode()&0o111 != 0
}

func (m toolVersionsManifest) matchesBuild(runningVersion, runningSHA string) bool {
	if m.SchemaVersion != 0 && m.SchemaVersion != 1 {
		return false
	}
	if runningSHA != "" && runningSHA != "dev-local" && m.SourceSha != "" {
		return m.SourceSha == runningSHA
	}
	if runningVersion != "" && runningVersion != "dev" && m.OrbitVersion != "" {
		return m.OrbitVersion == runningVersion
	}
	return false
}

func readToolVersionsManifest() (toolVersionsManifest, bool) {
	if !isManagedStartup() {
		return toolVersionsManifest{}, false
	}
	data, err := os.ReadFile(toolVersionsManifestPath)
	if err != nil {
		return toolVersionsManifest{}, false
	}
	var m toolVersionsManifest
	if json.Unmarshal(data, &m) != nil {
		return toolVersionsManifest{}, false
	}
	if !m.matchesBuild(version, sourceSHA) {
		return toolVersionsManifest{}, false
	}
	return m, true
}

func manifestToolKey(bin string) string {
	if bin == providerAntigravity {
		return "agy"
	}
	return bin
}

// manifestEngineVersion returns the verified version of bin from tool-versions.json
// when ORBIT_NO_ENGINE_UPDATE=1, the manifest matches the running Orbit build, and
// binPath exists as an executable regular file.
func manifestEngineVersion(bin, binPath string) (string, bool) {
	if !isExecutableFile(binPath) {
		return "", false
	}
	m, ok := readToolVersionsManifest()
	if !ok {
		return "", false
	}
	ver := strings.TrimSpace(m.ActualVersions[manifestToolKey(bin)])
	if ver == "" {
		return "", false
	}
	return ver, true
}

func regularFileExists(path string) (exists bool, uncertain bool) {
	info, err := os.Stat(path)
	if err == nil {
		return !info.IsDir(), false
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, false
	}
	return false, true
}

func claudeHasLocalCredentialOrEnv(env []string) bool {
	if env == nil {
		env = os.Environ()
	}
	if strings.TrimSpace(envValue(env, "ANTHROPIC_API_KEY")) != "" ||
		strings.TrimSpace(envValue(env, "CLAUDE_CODE_OAUTH_TOKEN")) != "" {
		return true
	}
	dir, err := effectiveClaudeConfigDir(env, "")
	if err != nil {
		return true
	}
	exists, uncertain := regularFileExists(filepath.Join(dir, ".credentials.json"))
	return exists || uncertain
}

func codexHasLocalCredentialOrEnv(env []string) bool {
	if env == nil {
		env = os.Environ()
	}
	if strings.TrimSpace(envValue(env, "OPENAI_API_KEY")) != "" {
		return true
	}
	home, err := effectiveCodexHome(env, "")
	if err != nil {
		return true
	}
	exists, uncertain := regularFileExists(filepath.Join(home, "auth.json"))
	return exists || uncertain
}

func kimiHasLocalCredentials(env []string) bool {
	if env == nil {
		env = os.Environ()
	}
	home, err := effectiveKimiHome(env, "")
	if err != nil {
		return true
	}
	entries, err := os.ReadDir(filepath.Join(home, "credentials"))
	if err != nil {
		return !errors.Is(err, os.ErrNotExist)
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			return true
		}
	}
	return false
}

func effectiveXDGDataHome(env []string) string {
	if dir := strings.TrimSpace(envValue(env, "XDG_DATA_HOME")); dir != "" {
		return dir
	}
	home := strings.TrimSpace(envValue(env, "HOME"))
	if home == "" {
		home = userHome()
	}
	if home == "" {
		home = "."
	}
	return filepath.Join(home, ".local", "share")
}

func openCodeHasLocalCredentialOrEnv(env []string) bool {
	if env == nil {
		env = os.Environ()
	}
	for _, entry := range env {
		key, val, ok := strings.Cut(entry, "=")
		if !ok || strings.TrimSpace(val) == "" {
			continue
		}
		if (strings.HasSuffix(key, "_API_KEY") && !strings.HasPrefix(key, "ORBIT_") && key != "CURSOR_API_KEY") ||
			key == "AWS_BEARER_TOKEN_BEDROCK" ||
			key == "CLAUDE_CODE_OAUTH_TOKEN" {
			return true
		}
	}
	exists, uncertain := regularFileExists(filepath.Join(effectiveXDGDataHome(env), "opencode", "auth.json"))
	return exists || uncertain
}
