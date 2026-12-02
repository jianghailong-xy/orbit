package main

import (
	"archive/zip"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Each engine's Windows install is the one its vendor documents for Windows, run under PowerShell: no sh, curl or
// bash in any of them, and npm asks for the platform binary of a package that has one.
func TestWindowsEngineInstallCommands(t *testing.T) {
	specs := map[string]engineSpec{}
	for _, s := range engineSpecsFor("windows") {
		specs[s.bin] = s
	}
	want := map[string]string{
		providerClaude:      "irm https://claude.ai/install.ps1 | iex",
		providerCodex:       "npm install -g @openai/codex@latest --include=optional",
		providerKimi:        "irm https://code.kimi.com/kimi-code/install.ps1 | iex",
		providerOpenCode:    "npm install -g opencode-ai@latest --include=optional",
		providerAntigravity: "irm https://antigravity.google/cli/install.ps1 | iex",
		providerDsh:         dshInstallDescription,
		providerCursor:      cursorInstallDescription,
	}
	for bin, cmd := range want {
		if got := specs[bin].installCmd; got != cmd {
			t.Errorf("%s Windows install = %q, want %q", bin, got, cmd)
		}
	}
	for _, s := range specs {
		for _, cmd := range []string{s.installCmd, s.updateCmd} {
			if strings.Contains(cmd, "| bash") || strings.Contains(cmd, "curl ") {
				t.Errorf("%s Windows command %q is a POSIX shell line", s.name, cmd)
			}
		}
	}
	if got := specs[providerCodex].installAlt; got != "irm https://chatgpt.com/codex/install.ps1 | iex" {
		t.Errorf("Codex Windows fallback = %q", got)
	}
	// The other systems keep the commands they had.
	others := map[string]engineSpec{}
	for _, s := range engineSpecsFor("linux") {
		others[s.bin] = s
	}
	if got := others[providerClaude].installCmd; got != "curl -fsSL https://claude.ai/install.sh | bash" {
		t.Errorf("Linux Claude install = %q", got)
	}
	if got := others[providerCodex].installCmd; got != "npm install -g @openai/codex" {
		t.Errorf("Linux Codex install = %q", got)
	}
	if got := others[providerOpenCode].installCmd; got != "curl -fsSL https://opencode.ai/install | bash" {
		t.Errorf("Linux OpenCode install = %q", got)
	}
}

// agy's updater directory is quoted for PowerShell on Windows, where a POSIX '"'"' would be four characters of a
// path.
func TestAgyUpdateCommandQuotesForItsShell(t *testing.T) {
	home := filepath.Join(t.TempDir(), "it's")
	t.Setenv("ORBIT_HOME", home)
	dir := filepath.Join(machineHome(), "antigravity", "updater")
	if got, want := agyUpdateCmd("windows"), "agy '--gemini_dir="+strings.ReplaceAll(dir, "'", "''")+"' update"; got != want {
		t.Errorf("Windows: %q, want %q", got, want)
	}
	if got, want := agyUpdateCmd("linux"), "agy --gemini_dir="+shellQuote(dir)+" update"; got != want {
		t.Errorf("Linux: %q, want %q", got, want)
	}
}

// An engine npm installed is updated with npm on Windows, asking for its platform binary; anything else keeps its
// own updater.
func TestWindowsNpmUpdate(t *testing.T) {
	specs := map[string]engineSpec{}
	for _, s := range engineSpecsFor("windows") {
		specs[s.bin] = s
	}
	cases := []struct {
		bin, path, want string
	}{
		{providerCodex, `C:\Users\u\AppData\Roaming\npm\codex.cmd`, "npm install -g @openai/codex@latest --include=optional"},
		{providerOpenCode, `C:\Users\u\AppData\Roaming\npm\opencode.CMD`, "npm install -g opencode-ai@latest --include=optional"},
		{providerCodex, `C:\Users\u\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`, ""},
		{providerClaude, `C:\Users\u\AppData\Roaming\npm\claude.cmd`, ""},
		{providerKimi, `C:\Users\u\.kimi-code\bin\kimi.exe`, ""},
	}
	for _, c := range cases {
		got, ok := windowsNpmUpdate(specs[c.bin], c.path)
		if got != c.want || ok != (c.want != "") {
			t.Errorf("%s at %s: %q %v, want %q", c.bin, c.path, got, ok, c.want)
		}
	}
}

// writeNpmShim writes a shim the way npm's cmd-shim does, for a package bin at rel under dir.
func writeNpmShim(t *testing.T, dir, name, line string) string {
	t.Helper()
	shim := filepath.Join(dir, name+".cmd")
	body := "@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n" + line + "\r\n"
	if err := os.WriteFile(shim, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return shim
}

func touch(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, nil, 0o755); err != nil {
		t.Fatal(err)
	}
}

// A shim is read for what it runs, on any system: node and the script, or the package's own .exe. A shim that
// passes anything else, or names a file that is not there, is not read.
func TestEngineShimTarget(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("shim paths are Windows paths: the shim directory expands with a backslash")
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "node_modules", "@openai", "codex", "bin", "codex.js")
	touch(t, script)
	node := filepath.Join(dir, "node.exe")

	modern := `IF EXIST "%dp0%\node.exe" (` + "\r\n" + `  SET "_prog=%dp0%\node.exe"` + "\r\n" + `) ELSE (` + "\r\n" +
		`  SET "_prog=node"` + "\r\n" + `  SET PATHEXT=%PATHEXT:;.JS;=;%` + "\r\n" + `)` + "\r\n\r\n" +
		`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*`
	shim := writeNpmShim(t, dir, "codex", modern)
	touch(t, node)
	if argv, ok := engineShimTarget(shim); !ok || len(argv) != 2 || argv[0] != node || argv[1] != script {
		t.Errorf("modern shim: %q %v", argv, ok)
	}

	// The older cmd-shim, with node on PATH and none beside the shim.
	if err := os.Remove(node); err != nil {
		t.Fatal(err)
	}
	pathNode := filepath.Join(t.TempDir(), "node.exe")
	touch(t, pathNode)
	t.Setenv("PATH", filepath.Dir(pathNode))
	legacy := writeNpmShim(t, dir, "legacy", `@IF EXIST "%~dp0\node.exe" (`+"\r\n"+`  "%~dp0\node.exe"  "%~dp0\node_modules\@openai\codex\bin\codex.js" %*`+"\r\n"+
		`) ELSE (`+"\r\n"+`  @SETLOCAL`+"\r\n"+`  node  "%~dp0\node_modules\@openai\codex\bin\codex.js" %*`+"\r\n"+`)`)
	if argv, ok := engineShimTarget(legacy); !ok || len(argv) != 2 || !strings.EqualFold(argv[0], pathNode) || argv[1] != script {
		t.Errorf("legacy shim: %q %v", argv, ok)
	}

	exe := filepath.Join(dir, "node_modules", "opencode-ai", "bin", "opencode.exe")
	touch(t, exe)
	direct := writeNpmShim(t, dir, "opencode", `"%dp0%\node_modules\opencode-ai\bin\opencode.exe"   %*`)
	if argv, ok := engineShimTarget(direct); !ok || len(argv) != 1 || argv[0] != exe {
		t.Errorf("exe shim: %q %v", argv, ok)
	}

	for name, line := range map[string]string{
		"withflag": `"%_prog%" --no-warnings "%dp0%\node_modules\@openai\codex\bin\codex.js" %*`,
		"missing":  `"%_prog%"  "%dp0%\node_modules\gone\cli.js" %*`,
		"notashim": `"C:\elsewhere\tool.exe" %*`,
		"nothing":  `echo hello`,
	} {
		if argv, ok := engineShimTarget(writeNpmShim(t, dir, name, line)); ok {
			t.Errorf("%s: read as %q", name, argv)
		}
	}
	if _, ok := engineShimTarget(script); ok {
		t.Error("a .js file was read as a shim")
	}
}

// engineCommand starts what the shim runs with the caller's arguments after it, a multi-line one whole: the
// argument a .cmd would have cut at its first line break.
func TestEngineCommandSkipsTheShim(t *testing.T) {
	if runtime.GOOS != "windows" {
		cmd := engineCommand("go", "a\nb")
		if len(cmd.Args) != 2 || cmd.Args[1] != "a\nb" {
			t.Fatalf("off Windows the command is left alone: %q", cmd.Args)
		}
		return
	}
	dir := t.TempDir()
	script := filepath.Join(dir, "node_modules", "fake", "cli.js")
	touch(t, script)
	node := filepath.Join(dir, "node.exe")
	touch(t, node)
	writeNpmShim(t, dir, "fakeengine", `"%_prog%"  "%dp0%\node_modules\fake\cli.js" %*`)
	t.Setenv("PATH", dir)
	cmd := engineCommand("fakeengine", "--append-system-prompt", "line one\nline two")
	if cmd.Path != node || len(cmd.Args) != 4 || cmd.Args[1] != script || cmd.Args[3] != "line one\nline two" {
		t.Fatalf("command = %q %q", cmd.Path, cmd.Args)
	}
}

// Cursor CLI's Windows launcher goes through PowerShell to the node.exe and index.js beside it; the runner runs
// those two itself.
func TestCursorLauncherTarget(t *testing.T) {
	dir := t.TempDir()
	launcher := filepath.Join(dir, "cursor-agent.cmd")
	touch(t, launcher)
	if _, ok := cursorLauncherTarget(launcher); ok {
		t.Fatal("read without node.exe and index.js beside it")
	}
	node, script := filepath.Join(dir, "node.exe"), filepath.Join(dir, "index.js")
	touch(t, node)
	touch(t, script)
	if argv, ok := cursorLauncherTarget(launcher); !ok || len(argv) != 2 || argv[0] != node || argv[1] != script {
		t.Fatalf("launcher: %q %v", argv, ok)
	}
	if _, ok := cursorLauncherTarget(filepath.Join(dir, "other.cmd")); ok {
		t.Fatal("another .cmd was read as Cursor's launcher")
	}
}

func writeTestZip(t *testing.T, path string, files map[string]string) {
	t.Helper()
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

// Cursor CLI's Windows zip unpacks under its one root directory, and an entry outside it refuses the whole package.
func TestUnpackCursorZip(t *testing.T) {
	dir := t.TempDir()
	good := filepath.Join(dir, "good.zip")
	writeTestZip(t, good, map[string]string{"dist-package/index.js": "js", "dist-package/node_modules/a/b.js": "b"})
	out := filepath.Join(dir, "out")
	if err := unpackCursorZip(good, out); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(out, "node_modules", "a", "b.js")); err != nil || string(data) != "b" {
		t.Fatalf("unpacked %q, %v", data, err)
	}
	for name, entry := range map[string]string{"escape": "dist-package/../evil", "outside": "other/x", "drive": "dist-package/C:/x"} {
		bad := filepath.Join(dir, name+".zip")
		writeTestZip(t, bad, map[string]string{entry: "x"})
		if err := unpackCursorZip(bad, filepath.Join(dir, name)); err == nil || !strings.HasPrefix(err.Error(), "CURSOR_INSTALL_FAILED") {
			t.Errorf("%s: %v", entry, err)
		}
	}
}

// DeepSeek Harness's Node on Windows is the official x64 zip, pinned beside Linux's tarball, and it unpacks under
// its one top directory with node.exe at the top.
func TestDshNodeWindowsBuild(t *testing.T) {
	build := dshNodeBuilds["windows"]
	if build.name != "node-v26.10.0-win-x64" || build.size != 41688989 ||
		build.sha256 != "9fef7eca6743a6b910989cd8e78712376b394fcb9b6e1e9c44a0799a287f90c5" {
		t.Fatalf("Windows Node build = %+v", build)
	}
	prior := dshNodeBuild
	t.Cleanup(func() { dshNodeBuild = prior })
	dshNodeBuild = build
	dir := t.TempDir()
	archive := filepath.Join(dir, "node.zip")
	writeTestZip(t, archive, map[string]string{build.name + "/node.exe": "exe", build.name + "/node_modules/npm/bin/npm-cli.js": "js"})
	out := filepath.Join(dir, "out")
	if err := unpackDshNodeZip(archive, out); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(filepath.Join(out, "node.exe")); err != nil || string(data) != "exe" {
		t.Fatalf("node.exe: %q %v", data, err)
	}
	bad := filepath.Join(dir, "bad.zip")
	writeTestZip(t, bad, map[string]string{build.name + "/../escape": "x"})
	if err := unpackDshNodeZip(bad, filepath.Join(dir, "bad")); err == nil {
		t.Fatal("an entry outside the build was unpacked")
	}
}

// DeepSeek Harness's install runs package install scripts, and on Windows those keep their caches under APPDATA and
// LOCALAPPDATA: koffi's refuses to run without them, which failed the install on the Windows VM.
func TestDshProbeEnvKeepsWindowsAppData(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("APPDATA and LOCALAPPDATA are Windows's")
	}
	t.Setenv("APPDATA", `C:\Users\u\AppData\Roaming`)
	t.Setenv("LOCALAPPDATA", `C:\Users\u\AppData\Local`)
	env := strings.Join(dshProbeEnv(`C:\Windows`, t.TempDir()), "\n")
	for _, want := range []string{`APPDATA=C:\Users\u\AppData\Roaming`, `LOCALAPPDATA=C:\Users\u\AppData\Local`} {
		if !strings.Contains(env, want) {
			t.Errorf("the install environment has no %s:\n%s", want, env)
		}
	}
}

// npm.cmd beside the Node DeepSeek Harness runs on is run as npm's own script on that node, on Windows only.
func TestDshNpmCLI(t *testing.T) {
	dir := t.TempDir()
	node, npm := filepath.Join(dir, "node.exe"), filepath.Join(dir, "npm.cmd")
	cli := filepath.Join(dir, "node_modules", "npm", "bin", "npm-cli.js")
	touch(t, cli)
	got := dshNpmCLI(node, npm)
	if runtime.GOOS != "windows" {
		if got != "" {
			t.Fatalf("off Windows npm is run as it is, got %q", got)
		}
		return
	}
	if got != cli {
		t.Fatalf("npm-cli.js = %q, want %q", got, cli)
	}
	if got := dshNpmCLI(node, filepath.Join(t.TempDir(), "npm.cmd")); got != "" {
		t.Fatalf("an npm elsewhere was run on this node: %q", got)
	}
}

// Orbit's ripgrep on Windows is the MSVC build's zip, pinned per architecture, and unpacks rg.exe and its licence
// from the zip's one top directory, nothing else.
func TestManagedRgWindowsBuild(t *testing.T) {
	prior := managedRgOS
	t.Cleanup(func() { managedRgOS = prior })
	managedRgOS = "windows"
	build := managedRgBuilds["windows/amd64"]
	if build.target != "x86_64-pc-windows-msvc" || build.size != 1789611 ||
		build.sha256 != "71b2fef860abe467217a538ff31de02f5258807c0129f771846f87bd029aafc5" {
		t.Fatalf("Windows x64 ripgrep = %+v", build)
	}
	if got := build.url(); !strings.HasSuffix(got, "/15.2.0/ripgrep-15.2.0-x86_64-pc-windows-msvc.zip") {
		t.Fatalf("url = %s", got)
	}
	if _, ok := managedRgBuilds["windows/arm64"]; !ok {
		t.Fatal("no Windows arm64 ripgrep")
	}
	dir := t.TempDir()
	archive := filepath.Join(dir, "rg.zip")
	root := build.name() + "/"
	writeTestZip(t, archive, map[string]string{root + "rg.exe": "exe", root + "COPYING": "c", root + "README.md": "r"})
	out := filepath.Join(dir, "out")
	if err := unpackManagedRg(archive, build, out); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(out)
	if len(entries) != 2 {
		t.Fatalf("unpacked %d files, want rg.exe and COPYING", len(entries))
	}
	empty := filepath.Join(dir, "empty.zip")
	writeTestZip(t, empty, map[string]string{root + "COPYING": "c"})
	if err := unpackManagedRg(empty, build, filepath.Join(dir, "none")); err == nil {
		t.Fatal("a zip without rg.exe was accepted")
	}
}

// An engine's login is looked for under the home the engine itself reads: on Windows USERPROFILE, which wins over
// a HOME Git Bash may have set, and HOME everywhere else.
func TestEnvHome(t *testing.T) {
	env := []string{"HOME=/git/bash/home", `USERPROFILE=C:\Users\u`}
	want := "/git/bash/home"
	if runtime.GOOS == "windows" {
		want = `C:\Users\u`
	}
	if got := envHome(env); got != want {
		t.Fatalf("envHome = %q, want %q", got, want)
	}
	if got := envHome([]string{"HOME=/h"}); got != "/h" {
		t.Fatalf("with HOME alone: %q", got)
	}
	if codex, err := effectiveCodexHome(env, ""); err != nil || codex != filepath.Join(want, ".codex") {
		t.Fatalf("Codex home = %q, %v", codex, err)
	}
}
