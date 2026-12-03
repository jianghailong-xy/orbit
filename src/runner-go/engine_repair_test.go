package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha1"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
)

// npmEngineRegistry is an npm registry with one engine, published the way Codex is: a launcher
// package whose binary is a per-platform optional dependency, aliased to a prerelease of the same
// package (@openai/codex-linux-x64 → npm:@openai/codex@0.173.0-linux-x64). Version 2.0.0 is
// `latest`; its platform package 2.0.0-plat is missing until the registry publishes it, which is
// the window `codex update` hit on 2026-12-02.
type npmEngineRegistry struct {
	srv *httptest.Server
	mu  sync.Mutex
	// What happens when npm fetches 2.0.0's launcher tarball, which it does only after it has
	// resolved the tree, so the update has already decided to leave the platform package out:
	// "publish" puts 2.0.0-plat up (it landed seconds later); "withdraw" takes every platform
	// package down (nothing can repair it); "" leaves 2.0.0-plat missing (only a rollback can).
	onUpdate  string
	published bool
	withdrawn bool
	tarballs  map[string][]byte
}

const npmTestPkg = "@orbit-test/eng"

func newNpmEngineRegistry(t *testing.T, onUpdate string) *npmEngineRegistry {
	r := &npmEngineRegistry{onUpdate: onUpdate, tarballs: map[string][]byte{}}
	launcher := "#!/usr/bin/env node\n" +
		"let ok = false;\n" +
		"try { require.resolve('" + npmTestPkg + "-plat/package.json'); ok = true; } catch (e) {}\n" +
		"if (!ok) { console.error('Missing optional dependency " + npmTestPkg + "-plat. Reinstall eng'); process.exit(1); }\n" +
		"console.log('eng ' + require('../package.json').version);\n"
	for _, v := range []string{"1.0.0", "2.0.0"} {
		r.tarballs[v] = npmTarball(t, map[string]string{
			"package.json": `{"name":"` + npmTestPkg + `","version":"` + v + `","bin":{"eng":"bin/eng.js"},` +
				`"optionalDependencies":{"` + npmTestPkg + `-plat":"npm:` + npmTestPkg + `@` + v + `-plat"}}`,
			"bin/eng.js": launcher,
		})
		r.tarballs[v+"-plat"] = npmTarball(t, map[string]string{
			"package.json": `{"name":"` + npmTestPkg + `","version":"` + v + `-plat"}`,
		})
	}
	r.srv = httptest.NewServer(http.HandlerFunc(r.serve))
	t.Cleanup(r.srv.Close)
	return r
}

func (r *npmEngineRegistry) serve(w http.ResponseWriter, req *http.Request) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if v, ok := strings.CutPrefix(req.URL.Path, "/tarballs/"); ok {
		v = strings.TrimSuffix(v, ".tgz")
		if !r.available(v) {
			http.NotFound(w, req)
			return
		}
		if v == "2.0.0" {
			switch r.onUpdate {
			case "publish":
				r.published = true
			case "withdraw":
				r.withdrawn = true
			}
		}
		_, _ = w.Write(r.tarballs[v])
		return
	}
	if p := strings.ToLower(req.URL.EscapedPath()); p != "/@orbit-test%2feng" && p != "/@orbit-test/eng" {
		http.NotFound(w, req)
		return
	}
	versions := map[string]any{}
	for v, tgz := range r.tarballs {
		if !r.available(v) {
			continue
		}
		sha := sha512.Sum512(tgz)
		sum := sha1.Sum(tgz)
		m := map[string]any{}
		if err := json.Unmarshal(npmTarballManifest(tgz), &m); err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		m["dist"] = map[string]string{
			"tarball":   r.srv.URL + "/tarballs/" + v + ".tgz",
			"integrity": "sha512-" + base64.StdEncoding.EncodeToString(sha[:]),
			"shasum":    hex.EncodeToString(sum[:]),
		}
		versions[v] = m
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "max-age=300") // what registry.npmjs.org says of a packument
	_ = json.NewEncoder(w).Encode(map[string]any{
		"name": npmTestPkg, "dist-tags": map[string]string{"latest": "2.0.0"}, "versions": versions,
	})
}

func (r *npmEngineRegistry) available(v string) bool {
	if !strings.HasSuffix(v, "-plat") {
		return true
	}
	if r.withdrawn {
		return false
	}
	return v != "2.0.0-plat" || r.published
}

var npmTarballManifests sync.Map // tarball bytes → its package.json

func npmTarballManifest(tgz []byte) []byte {
	m, _ := npmTarballManifests.Load(string(tgz))
	return m.([]byte)
}

func npmTarball(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: "package/" + name, Mode: 0o755, Size: int64(len(body)), Typeflag: tar.TypeReg}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	npmTarballManifests.Store(buf.String(), []byte(files["package.json"]))
	return buf.Bytes()
}

// npmEngineMachine installs eng 1.0.0 from reg into an npm prefix of its own and returns the spec
// that updates it the way `codex update` updates Codex (`npm install -g <package>`, to latest), the
// service PATH that finds it first, and the npm environment both commands run with.
func npmEngineMachine(t *testing.T, reg *npmEngineRegistry) (engineSpec, string, string, []envVar) {
	t.Helper()
	npm, err := exec.LookPath("npm")
	if err != nil {
		t.Skip("needs npm")
	}
	t.Setenv("ORBIT_HOME", t.TempDir())
	prefix := t.TempDir()
	npmEnv := []envVar{
		{"npm_config_registry", reg.srv.URL + "/"},
		{"npm_config_prefix", prefix},
		{"npm_config_cache", filepath.Join(t.TempDir(), "cache")},
		{"npm_config_userconfig", filepath.Join(t.TempDir(), "npmrc")},
		{"npm_config_update_notifier", "false"},
		{"npm_config_fund", "false"},
		{"npm_config_audit", "false"},
	}
	env := os.Environ()
	for _, v := range npmEnv {
		env = append(env, v.K+"="+v.V)
	}
	install := exec.Command(npm, "install", "-g", npmTestPkg+"@1.0.0")
	install.Env = env
	if out, err := install.CombinedOutput(); err != nil {
		t.Fatalf("installing eng 1.0.0: %v\n%s", err, out)
	}
	binDir := filepath.Join(prefix, "bin")
	if runtime.GOOS == "windows" {
		binDir = prefix
	}
	servicePath := binDir + string(os.PathListSeparator) + filepath.Dir(npm) + string(os.PathListSeparator) + os.Getenv("PATH")
	bin, ok := lookPathIn("eng", servicePath)
	if !ok {
		t.Fatalf("eng is not in %s after installing it", binDir)
	}
	if v := engineVersion(bin); v != "eng 1.0.0" {
		t.Fatalf("eng --version = %q before the update, want eng 1.0.0", v)
	}
	spec := engineSpec{name: "Eng", bin: "eng", updateCmd: "npm install -g " + npmTestPkg, installCmd: "npm install -g " + npmTestPkg}
	return spec, bin, servicePath, npmEnv
}

// The 2026-12-02 break, reproduced with real npm: the update installs the new launcher without its
// platform package, npm exits 0, and the engine stops starting. The platform package lands moments
// later, so the repair's reinstall of the new version (with --include=optional, revalidating the
// registry's cached answer) brings the engine up on the version the update was for.
func TestNpmEngineUpdateMissingPlatformPackageIsReinstalled(t *testing.T) {
	reg := newNpmEngineRegistry(t, "publish")
	spec, bin, servicePath, npmEnv := npmEngineMachine(t, reg)

	rec, line := updateEngine(context.Background(), spec, servicePath, npmEnv)
	t.Logf("record: %+v\nline: %s", rec, line)

	if v := engineVersion(bin); v != "eng 2.0.0" {
		t.Fatalf("eng --version = %q after the update, want eng 2.0.0 repaired in place", v)
	}
	if rec.Status != updateUpdated || rec.Broken {
		t.Fatalf("record = %+v, want updated and not broken", rec)
	}
	if !strings.Contains(rec.Message, "exited 0 but") || !strings.Contains(rec.Message, "--include=optional") ||
		!strings.Contains(rec.Message, npmTestPkg+"@2.0.0") {
		t.Fatalf("message = %q, want what the update broke and the pinned reinstall that repaired it", rec.Message)
	}
	if !strings.Contains(line, "updated 1.0.0 → 2.0.0") {
		t.Fatalf("line = %q, want the version move", line)
	}
}

// The platform package is still missing when the repair runs — the case on ws01, where it landed
// 30 seconds after the update. Reinstalling the new version cannot help, so the version that was
// working goes back, and the update is a failure the next pass retries — not a broken engine.
func TestNpmEngineUpdateMissingPlatformPackageRollsBack(t *testing.T) {
	reg := newNpmEngineRegistry(t, "")
	spec, bin, servicePath, npmEnv := npmEngineMachine(t, reg)

	rec, line := updateEngine(context.Background(), spec, servicePath, npmEnv)
	t.Logf("record: %+v\nline: %s", rec, line)

	if v := engineVersion(bin); v != "eng 1.0.0" {
		t.Fatalf("eng --version = %q after the update, want eng 1.0.0 put back", v)
	}
	if rec.Status != updateFailed || rec.Broken {
		t.Fatalf("record = %+v, want a failed update that left the engine working", rec)
	}
	if !strings.Contains(rec.Message, "put 1.0.0 back") || !strings.Contains(rec.Message, npmTestPkg+"@1.0.0") {
		t.Fatalf("message = %q, want the rollback named", rec.Message)
	}
	if !strings.Contains(line, "rolled back to 1.0.0") || !updateRunFailed([]string{line}) {
		t.Fatalf("line = %q, want a failure that says it rolled back", line)
	}
}

// Neither version can be put back: the engine is reported broken, which is what the machine page
// reads off the engine's health — until the engine starts again.
func TestNpmEngineUpdateThatCannotBeRepairedIsReportedBroken(t *testing.T) {
	reg := newNpmEngineRegistry(t, "withdraw")
	spec, bin, servicePath, npmEnv := npmEngineMachine(t, reg)

	rec, line := updateEngine(context.Background(), spec, servicePath, npmEnv)
	t.Logf("record: %+v\nline: %s", rec, line)

	if engineVersion(bin) != "" {
		t.Fatal("eng answers --version, want this registry to leave nothing that can repair it")
	}
	if rec.Status != updateFailed || !rec.Broken {
		t.Fatalf("record = %+v, want a failed update with a broken engine", rec)
	}
	for _, want := range []string{npmTestPkg + "@2.0.0", npmTestPkg + "@1.0.0", "reinstall it with `npm install -g --prefix"} {
		if !strings.Contains(rec.Message, want) {
			t.Fatalf("message = %q, want %q", rec.Message, want)
		}
	}
	if !strings.Contains(line, "does not run") || !updateRunFailed([]string{line}) {
		t.Fatalf("line = %q, want a failure that says the engine does not run", line)
	}

	health, _ := probeEngine(spec, servicePath, loadEngineUpdateLog())
	if health.Update == nil || !health.Update.Broken {
		t.Fatalf("engine health = %+v, want its update record to say it is broken", health)
	}
	b, _ := json.Marshal(health)
	if !strings.Contains(string(b), `"broken":true`) {
		t.Fatalf("heartbeat engine = %s, want broken on the wire", b)
	}
}

// A broken record about an engine that starts again — somebody reinstalled it — is not repeated.
func TestEngineHealthDropsBrokenOnceTheEngineStarts(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	dir := t.TempDir()
	writeVersionStub(t, dir, "eng", "eng 1.0.0")
	recordEngineUpdate("eng", updateFailed, "left it broken", engineUpdateFacts{broken: true})
	health, _ := probeEngine(engineSpec{name: "Eng", bin: "eng"}, dir, loadEngineUpdateLog())
	if health.Update == nil || health.Update.Broken {
		t.Fatalf("engine health = %+v, want the update record without broken", health)
	}
}

// writeVersionStub writes an executable named bin into dir that prints version for --version.
func writeVersionStub(t *testing.T, dir, bin, version string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		p := filepath.Join(dir, bin+".cmd")
		if err := os.WriteFile(p, []byte("@echo "+version+"\r\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		return p
	}
	p := filepath.Join(dir, bin)
	if err := os.WriteFile(p, []byte("#!/bin/sh\necho '"+version+"'\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

// Where the repair reinstalls: the prefix the command the runner execs lives in, read off npm's
// own layout — a link into <prefix>/lib/node_modules, or on Windows a launcher in the prefix naming
// %dp0%\node_modules\<package>. Anything else is not npm's to repair.
func TestNpmGlobalInstallOf(t *testing.T) {
	prefix := t.TempDir()
	modules := filepath.Join(prefix, "lib", "node_modules")
	if runtime.GOOS == "windows" {
		modules = filepath.Join(prefix, "node_modules")
	}
	pkgDir := filepath.Join(modules, "@openai", "codex")
	if err := os.MkdirAll(filepath.Join(pkgDir, "bin"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(pkgDir, "package.json"), []byte(`{"name":"@openai/codex","version":"0.173.0"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	script := filepath.Join(pkgDir, "bin", "codex.js")
	if err := os.WriteFile(script, []byte("#!/usr/bin/env node\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	var bin string
	if runtime.GOOS == "windows" {
		bin = filepath.Join(prefix, "codex.cmd")
		shim := "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n" +
			"endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & \"%_prog%\"  \"%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js\" %*\r\n"
		if err := os.WriteFile(bin, []byte(shim), 0o755); err != nil {
			t.Fatal(err)
		}
	} else {
		if err := os.MkdirAll(filepath.Join(prefix, "bin"), 0o755); err != nil {
			t.Fatal(err)
		}
		bin = filepath.Join(prefix, "bin", "codex")
		if err := os.Symlink("../lib/node_modules/@openai/codex/bin/codex.js", bin); err != nil {
			t.Fatal(err)
		}
	}

	inst, ok := npmGlobalInstallOf(bin)
	if !ok {
		t.Fatalf("npmGlobalInstallOf(%s) = not npm, want the install in %s", bin, prefix)
	}
	if got, _ := filepath.EvalSymlinks(inst.prefix); got != mustEvalSymlinks(t, prefix) || inst.pkg != "@openai/codex" || inst.version() != "0.173.0" {
		t.Fatalf("install = %+v (version %q), want @openai/codex 0.173.0 in %s", inst, inst.version(), prefix)
	}
	if got := inst.installLine("0.173.0"); got != "npm install -g --prefix "+inst.prefix+" --include=optional --prefer-online @openai/codex@0.173.0" {
		t.Fatalf("install line = %q", got)
	}

	// A binary of its own — a standalone Codex, a native installer — is not an npm install.
	other := writeVersionStub(t, t.TempDir(), "codex", "codex-cli 0.173.0")
	if _, ok := npmGlobalInstallOf(other); ok {
		t.Fatalf("npmGlobalInstallOf(%s) = npm, want a standalone binary left to its own installer", other)
	}
}

func mustEvalSymlinks(t *testing.T, p string) string {
	t.Helper()
	r, err := filepath.EvalSymlinks(p)
	if err != nil {
		t.Fatal(err)
	}
	return r
}
