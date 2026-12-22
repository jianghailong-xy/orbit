package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestParseOpenCodeModelCatalog(t *testing.T) {
	raw := []byte(`opencode/big-pickle
{
  "id": "big-pickle",
  "providerID": "opencode",
  "name": "Big Pickle",
  "limit": {"context": 200000, "output": 32000},
  "variants": {"high": {}, "low": {}, "medium": {}, "max": {"disabled": true}}
}
anthropic/claude-sonnet-4-5
{
  "id": "claude-sonnet-4-5",
  "providerID": "anthropic",
  "name": "Claude Sonnet 4.5",
  "limit": {"context": 1000000},
  "variants": {}
}
`)
	models, err := parseOpenCodeModelCatalog(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 2 {
		t.Fatalf("models = %#v, want 2", models)
	}
	if got := models[0]; got.Value != "opencode/big-pickle" || got.Label != "opencode · Big Pickle" || got.ContextWindow != 200000 {
		t.Fatalf("first model = %#v", got)
	}
	if got, want := models[0].ReasoningLevels, []string{"low", "medium", "high"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("variants = %#v, want %#v", got, want)
	}
	if models[1].Value != "anthropic/claude-sonnet-4-5" || models[1].Label != "anthropic · Claude Sonnet 4.5" {
		t.Fatalf("second model = %#v", models[1])
	}
}

func TestParseOpenCodeModelCatalogRejectsEmptyOutput(t *testing.T) {
	if _, err := parseOpenCodeModelCatalog([]byte("warning: no providers\n")); err == nil {
		t.Fatal("expected an error")
	}
}

func TestFetchGlobalOpenCodeModelCatalogUsesPrivateMachineDirectory(t *testing.T) {
	binDir := t.TempDir()
	machineDir := t.TempDir()
	if err := os.Chmod(machineDir, 0o700); err != nil {
		t.Fatal(err)
	}
	pwdPath := filepath.Join(binDir, "pwd")
	argsPath := filepath.Join(binDir, "args")
	flagPath := filepath.Join(binDir, "project-config-disabled")
	xdgPath := filepath.Join(binDir, "xdg")
	writeFakeBin(t, binDir, providerOpenCode, `printf '%s\n' "$@" > "$CAPTURE_ARGS"
pwd > "$CAPTURE_PWD"
printf '%s' "$OPENCODE_DISABLE_PROJECT_CONFIG" > "$CAPTURE_PROJECT_CONFIG"
printf '%s\n' "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" > "$CAPTURE_XDG"
printf '%s\n' 'provider/model' '{"id":"model","providerID":"provider","name":"Model","limit":{"context":123},"variants":{}}'`)
	t.Setenv("PATH", binDir+":"+os.Getenv("PATH"))
	t.Setenv("CAPTURE_PWD", pwdPath)
	t.Setenv("CAPTURE_ARGS", argsPath)
	t.Setenv("CAPTURE_PROJECT_CONFIG", flagPath)
	t.Setenv("CAPTURE_XDG", xdgPath)
	t.Setenv("ORBIT_HOME", machineDir)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(machineDir, "global-config"))
	dataHome := filepath.Join(machineDir, "data")
	t.Setenv("XDG_DATA_HOME", dataHome)

	models, err := fetchGlobalOpenCodeModelCatalog(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || models[0].Value != "provider/model" {
		t.Fatalf("models = %#v", models)
	}
	args, err := os.ReadFile(argsPath)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := strings.TrimSpace(string(args)), "--pure\nmodels\n--verbose"; got != want {
		t.Fatalf("OpenCode model args = %q, want %q", got, want)
	}
	pwd, err := os.ReadFile(pwdPath)
	if err != nil {
		t.Fatal(err)
	}
	neutralDir := strings.TrimSpace(string(pwd))
	if want := filepath.Join(machineDir, "opencode-model-catalog"); neutralDir != want {
		t.Fatalf("catalog directory = %q, want %q", neutralDir, want)
	}
	if info, err := os.Stat(neutralDir); err != nil {
		t.Fatal(err)
	} else if info.Mode().Perm() != 0o700 {
		t.Fatalf("catalog directory mode = %04o, want 0700", info.Mode().Perm())
	}
	flag, err := os.ReadFile(flagPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(flag) != "1" {
		t.Fatalf("OPENCODE_DISABLE_PROJECT_CONFIG = %q, want 1", flag)
	}
	xdg, err := os.ReadFile(xdgPath)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(xdg), neutralDir+"\n"+dataHome+"\n"; got != want {
		t.Fatalf("OpenCode XDG_CONFIG_HOME and XDG_DATA_HOME = %q, want %q", got, want)
	}
}

// GET /api/model as OpenCode 2.4.4 answers it, trimmed.
func TestOpenCode2ModelsReadsNamesContextAndVariants(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if user, pass, ok := r.BasicAuth(); !ok || user != "opencode" || pass != "pw" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte(`{"location":{"directory":"/w"},"data":[
			{"id":"big-pickle","modelID":"big-pickle","providerID":"opencode","name":"Big Pickle","enabled":true,"variants":[],"limit":{"context":200000,"output":32000}},
			{"id":"flash","providerID":"opencode","name":"DeepSeek V4.1 Flash Free","enabled":true,"variants":[{"id":"max"},{"id":"low"},{"id":"high"}],"limit":{"context":200000,"output":1}},
			{"id":"off","providerID":"opencode","name":"Off","enabled":false,"variants":[],"limit":{"context":1,"output":1}}]}`))
	}))
	defer srv.Close()
	if _, err := openCode2Models(context.Background(), srv.Client(), srv.URL+"/api/model", "wrong"); err == nil {
		t.Fatal("a refused password read as an empty catalog")
	}
	models, err := openCode2Models(context.Background(), srv.Client(), srv.URL+"/api/model", "pw")
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 2 {
		t.Fatalf("models = %#v, want the two enabled ones", models)
	}
	if m := models[0]; m.Value != "opencode/big-pickle" || m.Label != "opencode · Big Pickle" || m.ContextWindow != 200000 || m.ReasoningLevels != nil {
		t.Fatalf("first model = %#v", m)
	}
	if m := models[1]; m.Value != "opencode/flash" || !reflect.DeepEqual(m.ReasoningLevels, []string{"low", "high", "max"}) || *m.Priority != 1 {
		t.Fatalf("second model = %#v", m)
	}
}

// The catalog from the opencode on PATH, whichever generation it is; on OpenCode 2 it must come
// with metadata and leave no server behind.
func TestInstalledOpenCodeModelCatalog(t *testing.T) {
	bin, err := exec.LookPath(providerOpenCode)
	if err != nil {
		t.Skip("OpenCode is not installed")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_DATA_HOME", filepath.Join(home, "data"))
	t.Setenv("XDG_CACHE_HOME", filepath.Join(home, "cache"))
	t.Setenv("XDG_STATE_HOME", filepath.Join(home, "state"))
	dir := filepath.Join(home, "probe")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	// The host may already run `opencode serve`, and another session may start a probe of the same
	// shape meanwhile: only a new server that carries this test's HOME counts as leaked. Without
	// /proc to read that from, any new server of the probe's shape does.
	probeServers := func() []string {
		out, _ := exec.Command("pgrep", "-f", bin+" serve --hostname 127.0.0.1 --port 0").Output()
		var pids []string
		for _, pid := range strings.Fields(string(out)) {
			if runtime.GOOS == "linux" {
				environ, err := os.ReadFile(filepath.Join("/proc", pid, "environ"))
				if err != nil || !slices.Contains(strings.Split(string(environ), "\x00"), "HOME="+home) {
					continue
				}
			}
			pids = append(pids, pid)
		}
		return pids
	}
	before := map[string]bool{}
	for _, pid := range probeServers() {
		before[pid] = true
	}
	models, err := fetchOpenCodeModelCatalog(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(models) == 0 || models[0].ContextWindow == 0 {
		t.Fatalf("models = %#v", models)
	}
	if openCodeMajorVersion(context.Background(), bin) >= 2 {
		t.Cleanup(func() { rememberOpenCode2Catalog(nil, "") })
		openCode2Catalog.Lock()
		defaultModel := openCode2Catalog.defaultModel
		openCode2Catalog.Unlock()
		if defaultModel == "" {
			t.Fatal("the probe did not record OpenCode's default model")
		}
		var leaked []string
		for _, pid := range probeServers() {
			if !before[pid] {
				leaked = append(leaked, pid)
			}
		}
		if len(leaked) > 0 {
			t.Fatalf("opencode serve left running: %s", strings.Join(leaked, ", "))
		}
	}
}

func TestOpenCode2ModelCatalogOverridesAmbientPassword(t *testing.T) {
	dir := t.TempDir()
	passwordPath := filepath.Join(dir, "password")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		password, err := os.ReadFile(passwordPath)
		user, pass, ok := r.BasicAuth()
		if err != nil || !ok || user != "opencode" || pass != string(password) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if r.URL.Path == "/api/model/default" {
			_, _ = w.Write([]byte(`{"data":{"id":"model","providerID":"provider"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"data":[{"id":"model","providerID":"provider","name":"Model","enabled":true,"limit":{"context":123}}]}`))
	}))
	defer srv.Close()
	// OpenCode 2.5+ prefers OPENCODE_PASSWORD when both variables are present.
	bin := writeFakeBin(t, dir, providerOpenCode, `printf '%s' "${OPENCODE_PASSWORD:-$OPENCODE_SERVER_PASSWORD}" > "$PASSWORD_PATH"
printf 'server listening on %s\n' "$SERVER_URL"
exec sleep 30`)
	t.Setenv("OPENCODE_PASSWORD", "ambient-password")
	t.Setenv("PASSWORD_PATH", passwordPath)
	t.Setenv("SERVER_URL", srv.URL)
	t.Cleanup(func() { rememberOpenCode2Catalog(nil, "") })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	models, err := fetchOpenCode2ModelCatalog(ctx, bin, dir, os.Environ())
	if err != nil {
		t.Fatal(err)
	}
	if len(models) != 1 || models[0].Value != "provider/model" {
		t.Fatalf("models = %#v", models)
	}
}
