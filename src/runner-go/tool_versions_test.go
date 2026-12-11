package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func setupTestManifest(t *testing.T, ver, sha string, actual map[string]string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "tool-versions.json")
	payload := map[string]any{
		"schemaVersion":  1,
		"orbitVersion":   ver,
		"sourceSha":      sha,
		"actualVersions": actual,
	}
	data, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	prevPath := toolVersionsManifestPath
	prevVer := version
	prevSHA := sourceSHA
	toolVersionsManifestPath = path
	t.Cleanup(func() {
		toolVersionsManifestPath = prevPath
		version = prevVer
		sourceSHA = prevSHA
	})
	return path
}

func writeProbeRecordingBin(t *testing.T, dir, name, logPath, scriptBody string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	script := "#!/bin/sh\nprintf '%s %s\\n' " + name + " \"$*\" >> \"" + logPath + "\"\n" + scriptBody + "\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func resetOpenCodeVersionCache(t *testing.T) {
	t.Helper()
	openCodeVersionCache.Lock()
	prevKey, prevMajor := openCodeVersionCache.key, openCodeVersionCache.major
	openCodeVersionCache.key, openCodeVersionCache.major = "", 0
	openCodeVersionCache.Unlock()
	t.Cleanup(func() {
		openCodeVersionCache.Lock()
		openCodeVersionCache.key, openCodeVersionCache.major = prevKey, prevMajor
		openCodeVersionCache.Unlock()
	})
}

func clearManagedEnvKeys(t *testing.T) {
	t.Helper()
	for _, key := range []string{
		"ANTHROPIC_API_KEY",
		"CLAUDE_CODE_OAUTH_TOKEN",
		"OPENAI_API_KEY",
		"GEMINI_API_KEY",
		"OPENROUTER_API_KEY",
		"OPENCODE_API_KEY",
		"DEEPSEEK_API_KEY",
		"CURSOR_API_KEY",
		"AWS_BEARER_TOKEN_BEDROCK",
		"CLAUDE_CONFIG_DIR",
		"CODEX_HOME",
		"KIMI_CODE_HOME",
		"XDG_DATA_HOME",
	} {
		t.Setenv(key, "")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, ".local", "share"))
	t.Setenv("ORBIT_HOME", filepath.Join(home, ".orbit"))
}

func TestToolVersionsManifestHitMismatchMissing(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "calls.log")
	bin := writeProbeRecordingBin(t, dir, providerCodex, logPath, `
if [ "$1" = "--version" ]; then
  echo "codex-cli 0.999.0-live"
  exit 0
fi
exit 1
`)
	clearManagedEnvKeys(t)
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	// 1. Hit via sourceSha: reads manifest without spawning --version.
	setupTestManifest(t, "managed-abc", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", map[string]string{
		providerCodex: "codex-cli 0.174.0",
	})
	version = "managed-abc"
	sourceSHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

	spec, ok := specFor(providerCodex)
	if !ok {
		t.Fatal("specFor(codex) not found")
	}
	h := checkEngine(spec, dir)
	if !h.installed || h.version != "codex-cli 0.174.0" {
		t.Fatalf("manifest hit: installed=%v version=%q, want codex-cli 0.174.0", h.installed, h.version)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("manifest hit spawned CLI: %s", calls)
	}

	// 2. Hit via orbitVersion when sourceSHA is dev-local.
	sourceSHA = "dev-local"
	version = "managed-abc"
	h = checkEngine(spec, dir)
	if h.version != "codex-cli 0.174.0" {
		t.Fatalf("orbitVersion hit: version=%q, want codex-cli 0.174.0", h.version)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("orbitVersion hit spawned CLI: %s", calls)
	}

	// 3. Mismatch: falls back to live --version.
	sourceSHA = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	h = checkEngine(spec, dir)
	if h.version != "codex-cli 0.999.0-live" {
		t.Fatalf("manifest mismatch: version=%q, want codex-cli 0.999.0-live", h.version)
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), "codex --version") {
		t.Fatalf("manifest mismatch did not fall back to --version: %s", calls)
	}

	// 4. Missing manifest: falls back to live --version.
	_ = os.Remove(logPath)
	toolVersionsManifestPath = filepath.Join(dir, "missing-tool-versions.json")
	sourceSHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	h = checkEngine(spec, dir)
	if h.version != "codex-cli 0.999.0-live" {
		t.Fatalf("manifest missing: version=%q, want codex-cli 0.999.0-live", h.version)
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), "codex --version") {
		t.Fatalf("manifest missing did not fall back to --version: %s", calls)
	}

	// 5. Non-executable binary: manifestEngineVersion rejects it.
	if err := os.Chmod(bin, 0o644); err != nil {
		t.Fatal(err)
	}
	setupTestManifest(t, "managed-abc", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", map[string]string{
		providerCodex: "codex-cli 0.174.0",
	})
	sourceSHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	if ver, ok := manifestEngineVersion(providerCodex, bin); ok {
		t.Fatalf("non-executable binary returned manifest version %q", ver)
	}
}

func TestOpenCodeVersionCacheSeededFromManifest(t *testing.T) {
	resetOpenCodeVersionCache(t)
	clearManagedEnvKeys(t)
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	dir := t.TempDir()
	logPath := filepath.Join(dir, "opencode.log")
	bin := writeProbeRecordingBin(t, dir, providerOpenCode, logPath, `
echo "must not be spawned" >&2
exit 42
`)
	setupTestManifest(t, "managed-oc", "cccccccccccccccccccccccccccccccccccccccc", map[string]string{
		providerOpenCode: "opencode v2.4.6",
	})
	version = "managed-oc"
	sourceSHA = "cccccccccccccccccccccccccccccccccccccccc"

	spec, ok := specFor(providerOpenCode)
	if !ok {
		t.Fatal("specFor(opencode) not found")
	}
	h := checkEngine(spec, dir)
	if !h.installed || h.version != "opencode v2.4.6" {
		t.Fatalf("checkEngine(opencode): installed=%v version=%q", h.installed, h.version)
	}
	if h.auth != authUnknown || !h.openCodeNoKey {
		t.Fatalf("checkEngine(opencode) signed-out: auth=%v noKey=%v, want authUnknown+true", h.auth, h.openCodeNoKey)
	}

	major := openCodeMajorVersion(context.Background(), bin)
	if major != 2 {
		t.Fatalf("openCodeMajorVersion = %d, want 2", major)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("opencode binary was spawned despite manifest cache seed: %s", calls)
	}

	// Also verify cold cache direct call still reads manifest without spawning.
	resetOpenCodeVersionCache(t)
	if major := openCodeMajorVersion(context.Background(), bin); major != 2 {
		t.Fatalf("cold openCodeMajorVersion = %d, want 2", major)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("opencode binary was spawned on cold cache with valid manifest: %s", calls)
	}
}

func TestManagedLinuxDiskFirstAuthFastPathAndLiveProbe(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux managed image disk-first auth fast-path test")
	}
	clearManagedEnvKeys(t)
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	dir := t.TempDir()
	logPath := filepath.Join(dir, "cli-calls.log")

	// Write fake binaries for claude, codex, kimi, opencode, and cursor.
	writeProbeRecordingBin(t, dir, providerClaude, logPath, `
if [ "$1" = "auth" ] && [ "$2" = "status" ]; then
  echo '{"loggedIn":true}'
  exit 0
fi
exit 1
`)
	writeProbeRecordingBin(t, dir, providerCodex, logPath, `
if [ "$1" = "login" ] && [ "$2" = "status" ]; then
  exit 0
fi
exit 1
`)
	writeProbeRecordingBin(t, dir, providerKimi, logPath, `
if [ "$1" = "acp" ]; then
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
      *'"method":"authenticate"'*) echo '{"jsonrpc":"2.0","id":2,"result":{}}' ; exit 0 ;;
    esac
  done
  exit 0
fi
if [ "$1" = "provider" ] && [ "$2" = "list" ]; then
  echo '{"providers":{"managed:kimi-code":{"type":"kimi","baseUrl":"https://api.kimi.ai/coding/v1","oauth":{"key":"oauth/kimi-code-env-1","oauthHost":"https://auth.kimi.ai"}}}}'
  exit 0
fi
exit 1
`)
	writeProbeRecordingBin(t, dir, providerOpenCode, logPath, `
if [ "$1" = "auth" ] && [ "$2" = "list" ]; then
  echo '1 credential'
  exit 0
fi
exit 1
`)

	// Cursor pinned binary under ORBIT_ENGINE_STORE.
	engineStore := filepath.Join(dir, "engine-store")
	t.Setenv("ORBIT_ENGINE_STORE", engineStore)
	cursorDir := filepath.Join(engineStore, "cursor", "versions", cursorSupportedVersion)
	if err := os.MkdirAll(cursorDir, 0o755); err != nil {
		t.Fatal(err)
	}
	cursorBin := writeProbeRecordingBin(t, cursorDir, cursorEntryPoint, logPath, `
if [ "$1" = "models" ]; then
  echo "gpt-5"
  exit 0
fi
exit 1
`)

	setupTestManifest(t, "managed-fast", "dddddddddddddddddddddddddddddddddddddddd", map[string]string{
		providerClaude:   "2.1.337 (Claude Code)",
		providerCodex:    "codex-cli 0.174.0",
		providerKimi:     "2.9.1",
		providerOpenCode: "opencode v2.4.6",
		providerCursor:   cursorSupportedVersion,
	})
	version = "managed-fast"
	sourceSHA = "dddddddddddddddddddddddddddddddddddddddd"

	// Part A: Signed-out fast-path — zero CLI invocations across all 5 engines.
	for _, bin := range []string{providerClaude, providerCodex, providerKimi, providerOpenCode, providerCursor} {
		spec, ok := specFor(bin)
		if !ok {
			t.Fatalf("specFor(%s) not found", bin)
		}
		h := checkEngine(spec, dir)
		switch bin {
		case providerOpenCode:
			if h.auth != authUnknown || !h.openCodeNoKey {
				t.Fatalf("signed-out opencode: auth=%v noKey=%v, want authUnknown+true", h.auth, h.openCodeNoKey)
			}
		case providerKimi:
			if h.auth != authNo || h.kimiRegion != "" {
				t.Fatalf("signed-out kimi: auth=%v region=%q, want authNo+\"\"", h.auth, h.kimiRegion)
			}
		default:
			if h.auth != authNo {
				t.Fatalf("signed-out %s: auth=%v, want authNo", bin, h.auth)
			}
		}
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("signed-out managed fast-path spawned CLIs:\n%s", calls)
	}

	// Part B: Signed-in live probe — when credential file or env key is present, real CLI probe runs.
	// 1. Claude with ANTHROPIC_API_KEY
	t.Setenv("ANTHROPIC_API_KEY", "sk-ant-test")
	claudeSpec, _ := specFor(providerClaude)
	if h := checkEngine(claudeSpec, dir); h.auth != authYes {
		t.Fatalf("claude with env key: auth=%v, want authYes", h.auth)
	}
	t.Setenv("ANTHROPIC_API_KEY", "")

	// 2. Codex with $CODEX_HOME/auth.json
	codexHome := filepath.Join(dir, "codex-home")
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(codexHome, "auth.json"), []byte(`{"token":"x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CODEX_HOME", codexHome)
	codexSpec, _ := specFor(providerCodex)
	if h := checkEngine(codexSpec, dir); h.auth != authYes {
		t.Fatalf("codex with auth.json: auth=%v, want authYes", h.auth)
	}
	t.Setenv("CODEX_HOME", "")

	// 3. Kimi with $KIMI_CODE_HOME/credentials/kimi-code.json -> runs acp AND probeKimiLoginRegion
	kimiHome := filepath.Join(dir, "kimi-home")
	if err := os.MkdirAll(filepath.Join(kimiHome, "credentials"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(kimiHome, "credentials", "kimi-code.json"), []byte(`{"access_token":"x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMI_CODE_HOME", kimiHome)
	kimiSpec, _ := specFor(providerKimi)
	if h := checkEngine(kimiSpec, dir); h.auth != authYes || h.kimiRegion != kimiRegionGlobal {
		t.Fatalf("kimi with credentials: auth=%v region=%q, want authYes+global", h.auth, h.kimiRegion)
	}
	t.Setenv("KIMI_CODE_HOME", "")

	// 4. OpenCode with $XDG_DATA_HOME/opencode/auth.json
	ocData := filepath.Join(os.Getenv("XDG_DATA_HOME"), "opencode")
	if err := os.MkdirAll(ocData, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ocData, "auth.json"), []byte(`{"openai":{"key":"x"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	ocSpec, _ := specFor(providerOpenCode)
	if h := checkEngine(ocSpec, dir); h.auth != authYes || h.openCodeNoKey {
		t.Fatalf("opencode with auth.json: auth=%v noKey=%v, want authYes+false", h.auth, h.openCodeNoKey)
	}

	// 5. Cursor with auth.json in default slot
	cursorAuthPath := cursorStoredLoginPath(cursorDefaultAccountDir())
	if err := os.MkdirAll(filepath.Dir(cursorAuthPath), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cursorAuthPath, []byte(`{"accessToken":"cur-tok"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	cursorSpec, _ := specFor(providerCursor)
	if h := checkEngine(cursorSpec, dir); h.auth != authYes {
		t.Fatalf("cursor with auth.json: auth=%v, want authYes", h.auth)
	}
	_ = cursorBin

	callsBytes, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	calls := string(callsBytes)
	for _, want := range []string{
		"claude auth status",
		"codex login status",
		"kimi acp",
		"kimi provider list --json",
		"opencode auth list --standalone",
		cursorEntryPoint + " models",
	} {
		if !strings.Contains(calls, want) {
			t.Fatalf("expected live CLI probe %q in log:\n%s", want, calls)
		}
	}
}

func TestKimiSkipsRegionProbeWhenSignedOutWithCredentials(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux managed image test")
	}
	clearManagedEnvKeys(t)
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	dir := t.TempDir()
	logPath := filepath.Join(dir, "kimi.log")
	writeProbeRecordingBin(t, dir, providerKimi, logPath, `
if [ "$1" = "acp" ]; then
  while IFS= read -r line; do
    case "$line" in
      *'"method":"initialize"'*) echo '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}' ;;
      *'"method":"authenticate"'*) echo '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"login required"}}' ; exit 0 ;;
    esac
  done
  exit 0
fi
if [ "$1" = "provider" ] && [ "$2" = "list" ]; then
  echo "should-not-run" >&2
  exit 99
fi
exit 1
`)
	kimiHome := filepath.Join(dir, "kimi-home")
	if err := os.MkdirAll(filepath.Join(kimiHome, "credentials"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(kimiHome, "credentials", "kimi-code.json"), []byte(`{}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("KIMI_CODE_HOME", kimiHome)
	setupTestManifest(t, "managed-kimi", "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", map[string]string{
		providerKimi: "2.9.1",
	})
	version = "managed-kimi"
	sourceSHA = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"

	spec, _ := specFor(providerKimi)
	h := checkEngine(spec, dir)
	if h.auth != authNo || h.kimiRegion != "" {
		t.Fatalf("kimi signed-out with stale credential: auth=%v region=%q, want authNo+\"\"", h.auth, h.kimiRegion)
	}
	calls, _ := os.ReadFile(logPath)
	if strings.Contains(string(calls), "provider list") {
		t.Fatalf("probeKimiLoginRegion ran when auth != authYes:\n%s", calls)
	}
}

func TestManagedStartupEngineProbeTimingUnder500ms(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux managed image startup probe timing test")
	}
	prevCursorReady := cursorInstallReady.Load()
	t.Cleanup(func() { noteCursorInstallReady(prevCursorReady) })
	clearManagedEnvKeys(t)
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	dir := t.TempDir()
	logPath := filepath.Join(dir, "timing.log")
	for _, bin := range []string{providerClaude, providerCodex, providerKimi, providerOpenCode, agyExecutable, "node"} {
		writeProbeRecordingBin(t, dir, bin, logPath, `exit 42`)
	}
	t.Setenv("PATH", dir)
	engineStore := filepath.Join(dir, "engine-store")
	t.Setenv("ORBIT_ENGINE_STORE", engineStore)
	cursorDir := filepath.Join(engineStore, "cursor", "versions", cursorSupportedVersion)
	if err := os.MkdirAll(cursorDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeProbeRecordingBin(t, cursorDir, cursorEntryPoint, logPath, `exit 42`)
	dshDir := filepath.Join(engineStore, "engines", "dsh", dshSupportedVersion, "node_modules", ".bin")
	if err := os.MkdirAll(dshDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeProbeRecordingBin(t, dshDir, "dsh", logPath, `exit 42`)

	setupTestManifest(t, "managed-timing", "ffffffffffffffffffffffffffffffffffffffff", map[string]string{
		providerClaude:   "2.1.337 (Claude Code)",
		providerCodex:    "codex-cli 0.174.0",
		providerKimi:     "2.9.1",
		providerOpenCode: "opencode v2.4.6",
		"agy":            "1.5.26",
		providerCursor:   cursorSupportedVersion,
		providerDsh:      dshSupportedVersion,
		"node":           "v26.10.0",
	})
	version = "managed-timing"
	sourceSHA = "ffffffffffffffffffffffffffffffffffffffff"

	specs := []engineSpec{}
	for _, bin := range []string{providerClaude, providerCodex, providerKimi, providerOpenCode, providerAntigravity, providerCursor, providerDsh} {
		s, ok := specFor(bin)
		if !ok {
			t.Fatalf("specFor(%s) not found", bin)
		}
		specs = append(specs, s)
	}

	started := time.Now()
	reports, timings := probeEnginesTimed(specs, dir)
	elapsed := time.Since(started)
	line := engineProbeTimingLine(elapsed, specs, timings)
	t.Log(line)

	if elapsed >= 500*time.Millisecond {
		t.Fatalf("managed startup engine probe took %s, want < 500ms (%s)", elapsed, line)
	}
	if !strings.HasPrefix(line, "engine probe: first answer in ") {
		t.Fatalf("unexpected timing line: %q", line)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("signed-out managed startup probe spawned CLIs:\n%s", calls)
	}
	wantVersions := map[string]string{
		providerClaude:      "2.1.337 (Claude Code)",
		providerCodex:       "codex-cli 0.174.0",
		providerKimi:        "2.9.1",
		providerOpenCode:    "opencode v2.4.6",
		providerAntigravity: "1.5.26",
		providerCursor:      cursorSupportedVersion,
		providerDsh:         dshSupportedVersion,
	}
	for _, r := range reports {
		if !r.Installed || r.Version != wantVersions[r.Engine] {
			t.Fatalf("report %s: installed=%v version=%q, want %q", r.Engine, r.Installed, r.Version, wantVersions[r.Engine])
		}
	}
}

func TestManagedLinuxEngineRunnableFastPathAndLiveProbeFallbacks(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("Linux managed image engineRunnable fast-path test")
	}
	resetOpenCodeVersionCache(t)
	clearManagedEnvKeys(t)

	dir := t.TempDir()
	logPath := filepath.Join(dir, "runnable.log")
	ocExe := "orbit-test-opencode"
	claudeExe := "orbit-test-claude"
	codexExe := "orbit-test-codex"
	ocBin := writeProbeRecordingBin(t, dir, ocExe, logPath, `
if [ "$1" = "--version" ]; then
  echo "opencode v2.5.1"
  exit 0
fi
exit 1
`)
	claudeBin := writeProbeRecordingBin(t, dir, claudeExe, logPath, `
if [ "$1" = "--version" ]; then
  echo "2.1.337 (Claude Code)"
  exit 0
fi
exit 1
`)
	deadBin := writeProbeRecordingBin(t, dir, codexExe, logPath, `
exit 1
`)
	savedSpecs := engineSpecs
	engineSpecs = []engineSpec{
		{name: "OpenCode", bin: providerOpenCode, exe: ocExe, installCmd: "true", installAlt: "-"},
		{name: "Claude Code", bin: providerClaude, exe: claudeExe, installCmd: "true", installAlt: "-"},
		{name: "Codex", bin: providerCodex, exe: codexExe, installCmd: "true", installAlt: "-"},
	}
	t.Cleanup(func() { engineSpecs = savedSpecs })
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))

	setupTestManifest(t, "managed-runnable", "1111111111111111111111111111111111111111", map[string]string{
		providerOpenCode: "opencode v2.5.1",
		providerClaude:   "2.1.337 (Claude Code)",
	})
	version = "managed-runnable"
	sourceSHA = "1111111111111111111111111111111111111111"
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "1")

	// 1. Managed Linux manifest hit: ensureEngine / engineRunnable skips --version
	// for baked engines and seeds openCodeVersionCache for OpenCode.
	if msg := ensureEngine(context.Background(), providerOpenCode, func(string) { t.Error("unexpected notify") }); msg != "" {
		t.Fatalf("managed ensureEngine(opencode) = %q, want empty", msg)
	}
	if !engineRunnable(providerClaude) {
		t.Fatal("managed engineRunnable(claude) = false, want true")
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("managed engineRunnable/ensureEngine spawned CLI:\n%s", calls)
	}
	// Verify openCodeVersionCache was seeded by engineRunnable: even if the manifest
	// disappears now, openCodeMajorVersion hits the in-memory cache without spawning.
	prevManifest := toolVersionsManifestPath
	toolVersionsManifestPath = filepath.Join(dir, "gone.json")
	if major := openCodeMajorVersion(context.Background(), ocBin); major != 2 {
		t.Fatalf("openCodeMajorVersion after engineRunnable seed = %d, want 2", major)
	}
	if calls, _ := os.ReadFile(logPath); len(calls) != 0 {
		t.Fatalf("openCodeMajorVersion spawned CLI despite engineRunnable cache seed:\n%s", calls)
	}
	toolVersionsManifestPath = prevManifest

	// 2. Engine not listed in manifest (codex) falls back to live probe and detects failure.
	if engineRunnable(providerCodex) {
		t.Fatal("unlisted broken codex returned true from engineRunnable")
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), codexExe+" --version") {
		t.Fatalf("unlisted engine did not run live probe:\n%s", calls)
	}

	// 3. engineRunnableAt ALWAYS runs the live probe even on managed Linux with matching manifest.
	_ = os.Remove(logPath)
	if !engineRunnableAt(claudeBin) {
		t.Fatal("engineRunnableAt(claude) = false, want true")
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), claudeExe+" --version") {
		t.Fatalf("engineRunnableAt bypassed live probe on managed Linux:\n%s", calls)
	}
	if engineRunnableAt(deadBin) {
		t.Fatal("engineRunnableAt(dead codex) = true, want false")
	}

	// 4. installEngineNow repair verification still uses the live engineRunnableAt probe.
	_ = os.Remove(logPath)
	if err := os.WriteFile(ocBin, []byte("#!/bin/sh\nprintf '%s %s\\n' "+ocExe+" \"$*\" >> \""+logPath+"\"\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	ocSpec, _ := specFor(providerOpenCode)
	res := installEngineNow(ocSpec)
	if res.Status != installFailed {
		t.Fatalf("installEngineNow on broken opencode = %+v, want installFailed via live probe", res)
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), ocExe+" --version") {
		t.Fatalf("installEngineNow did not run live probe:\n%s", calls)
	}
	// Restore healthy opencode binary for fallback checks below.
	writeProbeRecordingBin(t, dir, ocExe, logPath, `
if [ "$1" = "--version" ]; then
  echo "opencode v2.5.1"
  exit 0
fi
exit 1
`)

	// 5. Manifest SHA mismatch falls back to live probe.
	_ = os.Remove(logPath)
	sourceSHA = "2222222222222222222222222222222222222222"
	if !engineRunnable(providerOpenCode) {
		t.Fatal("engineRunnable(opencode) with manifest mismatch = false, want true via live probe")
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), ocExe+" --version") {
		t.Fatalf("manifest mismatch did not fall back to live probe:\n%s", calls)
	}

	// 6. Non-managed runner (ORBIT_NO_ENGINE_UPDATE unset) always runs live probe.
	_ = os.Remove(logPath)
	sourceSHA = "1111111111111111111111111111111111111111"
	t.Setenv("ORBIT_NO_ENGINE_UPDATE", "")
	if !engineRunnable(providerOpenCode) {
		t.Fatal("non-managed engineRunnable(opencode) = false, want true via live probe")
	}
	if calls, _ := os.ReadFile(logPath); !strings.Contains(string(calls), ocExe+" --version") {
		t.Fatalf("non-managed runner did not run live probe:\n%s", calls)
	}
}
