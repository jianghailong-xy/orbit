package main

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/coder/websocket"

	"orbit/mountfs"
)

// macOS sandboxes on the runner (docs/macos-sandbox-plan.md §1, W§8): the bash -lc job argv and its script, cp's
// POSIX paths, the seed's placement, create's flags and the local refusals. No build tag: these run on Linux, macOS
// and Windows alike.

const macosRows = `[{"id":"sbx-m","kind":"MACOS","state":"RUNNING"},{"id":"sbx-l","kind":"LINUX","state":"RUNNING"},{"id":"sbx-w","kind":"WINDOWS","state":"RUNNING"},{"id":"sbx-a","kind":"ANDROID","state":"RUNNING"}]`

// A macOS job is `orbit sandbox exec <id> -- bash -lc <script>`, the command on lines of its own inside the one
// script word, and no mount; a Linux job is as it was.
func TestMacosSandboxJobArgvIsBash(t *testing.T) {
	command := "swift build\necho done"
	got := sandboxJobArgv("sbx-m", sandboxKindMacos, command, mountRW)
	want := []string{"sandbox", "exec", "sbx-m", "--", "bash", "-lc"}
	if len(got) != len(want)+1 || strings.Join(got[:len(want)], "\x01") != strings.Join(want, "\x01") {
		t.Fatalf("argv = %q, want %q and the script", got, want)
	}
	lines := strings.Split(got[len(want)], "\n")
	if len(lines) != 3 || lines[1]+"\n"+lines[2] != command {
		t.Fatalf("the script does not hold the command on lines of its own: %q", got[len(want)])
	}
	if lines[0] != "if [ -d '/Users/orbit/work' ]; then cd '/Users/orbit/work' || exit; fi" {
		t.Errorf("the script's first line = %q", lines[0])
	}
	linux := sandboxJobArgv("sbx-l", sandboxKindLinux, "make test", mountRO)
	if strings.Join(linux, "\x01") != strings.Join([]string{"sandbox", "exec", "sbx-l", "--mount=" + mountRO, "--", "sh", "-c", sandboxJobScript, "orbit-bg-run", "make test"}, "\x01") {
		t.Errorf("the Linux argv changed: %q", linux)
	}
}

func lookBash(t *testing.T) string {
	t.Helper()
	p, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash is not installed here")
	}
	return p
}

// The job script, run by bash itself with the argv the job sends: output as the command writes it, `exit N` is N,
// and a failed last command is its exit code. The work directory is this test's own.
func TestMacosSandboxJobScriptRunsInBash(t *testing.T) {
	bash := lookBash(t)
	work := t.TempDir()
	// The working directory is told by a file in it, not by `pwd`: Git Bash spells a Windows directory its own way.
	if err := os.WriteFile(filepath.Join(work, "marker"), []byte("in the work directory\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	scriptAt := func(command string) string {
		return strings.ReplaceAll(macosJobScript(command), macosWorkDir, work)
	}
	for _, tc := range []struct {
		name, command, out string
		code               int
	}{
		{"output", `printf '%s\n' "it's quoted"`, "it's quoted", 0},
		{"work directory", "cat ./marker", "in the work directory", 0},
		{"exit", "echo before; exit 7", "before", 7},
		{"failed", "false", "", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cmd := exec.Command(bash, "-lc", scriptAt(tc.command))
			var stdout, stderr bytes.Buffer
			cmd.Stdout, cmd.Stderr = &stdout, &stderr
			err := cmd.Run()
			code := 0
			var exitErr *exec.ExitError
			if errors.As(err, &exitErr) {
				code = exitErr.ExitCode()
			} else if err != nil {
				t.Fatal(err)
			}
			if code != tc.code || strings.TrimSpace(stdout.String()) != tc.out {
				t.Errorf("exit %d, stdout %q (stderr %q); want %d and %q", code, stdout.String(), stderr.String(), tc.code, tc.out)
			}
		})
	}
}

func macosSeedScriptAt(t *testing.T, staging, work string) string {
	t.Helper()
	old := "s=" + sandboxSeedStaging + "\nw=" + macosWorkDir
	if !strings.Contains(macosSeedPlace, old) {
		t.Fatalf("the placement script no longer names its directories in two lines: %s", macosSeedPlace)
	}
	return strings.Replace(macosSeedPlace, old, "s="+staging+"\nw="+work, 1)
}

// The seed's placement, run by sh with git: the bundle cloned into the work directory on its branch with no remote,
// the deletions applied, the staging directory gone, and with the overlay over it, `git status` reads as the
// checkout's. A work directory that is not empty is left alone with exit 4.
func TestMacosSandboxSeedPlacement(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed here")
	}
	root := t.TempDir()
	checkout := filepath.Join(root, "checkout")
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	write := func(name, body string) {
		t.Helper()
		p := filepath.Join(checkout, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.MkdirAll(checkout, 0o755); err != nil {
		t.Fatal(err)
	}
	git(checkout, "init", "-q", "-b", "feature/mac")
	write("a.txt", "one\n")
	write("dir/b.txt", "b\n")
	write("gone.txt", "gone\n")
	git(checkout, "add", "-A")
	git(checkout, "commit", "-q", "-m", "first")
	head := git(checkout, "rev-parse", "HEAD")
	write("a.txt", "one\ntwo\n")
	write("u.txt", "untracked\n")
	git(checkout, "rm", "-q", "dir/b.txt")
	if err := os.Remove(filepath.Join(checkout, "gone.txt")); err != nil {
		t.Fatal(err)
	}
	material, err := buildSandboxSeed(context.Background(), checkout, filepath.Join(root, "scratch"))
	if err != nil {
		t.Fatal(err)
	}
	staging, work := filepath.Join(root, "orbit-seed"), filepath.Join(root, "work")
	untarForTest(t, material.writeStaging, staging)
	place := func() (int, string) {
		out, err := exec.Command("sh", "-c", macosSeedScriptAt(t, filepath.ToSlash(staging), filepath.ToSlash(work))).CombinedOutput()
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), string(out)
		} else if err != nil {
			t.Fatal(err)
		}
		return 0, string(out)
	}
	// macos26-dev's work directory, which holds the image's Spotlight marker.
	if err := os.Mkdir(work, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, ".metadata_never_index"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if code, out := place(); code != 0 {
		t.Fatalf("placement exited %d: %s", code, out)
	}
	untarForTest(t, material.writeOverlay, work)
	status := git(work, "status", "--porcelain", "--untracked-files=all")
	want := []string{"M a.txt", "D dir/b.txt", "D gone.txt", "?? u.txt"}
	got := strings.Split(status, "\n")
	for i := range got {
		got[i] = strings.TrimSpace(got[i])
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("git status in the work directory =\n%s\nwant\n%s", status, strings.Join(want, "\n"))
	}
	if msg := git(work, "log", "-1", "--format=%s"); msg != "Orbit seed of feature/mac at "+head {
		t.Errorf("the commit = %q", msg)
	}
	if branch := git(work, "rev-parse", "--abbrev-ref", "HEAD"); branch != "feature/mac" {
		t.Errorf("the branch = %q", branch)
	}
	if remotes := git(work, "remote"); remotes != "" {
		t.Errorf("remotes %q point at a bundle that is gone", remotes)
	}
	if _, err := os.Stat(staging); !os.IsNotExist(err) {
		t.Errorf("the staging directory is still there: %v", err)
	}
	untarForTest(t, material.writeStaging, staging)
	if code, out := place(); code != 4 || !strings.Contains(out, "is not empty") {
		t.Errorf("a second placement exited %d (%s), want 4: the work directory is not overwritten", code, out)
	}
}

// create --kind macos takes --profile macos26-dev only, and seed; a size, an image, a mount or any other profile is
// refused before anything is sent. The descriptors offer macos, macos26-dev and MACOS.
func TestMacosSandboxCreateFlags(t *testing.T) {
	ok := func(args map[string]any) map[string]any {
		t.Helper()
		_, _, body, err := sandboxRequest("sandbox_create", args)
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		return body
	}
	body := ok(map[string]any{"kind": "macos", "profile": macosProfile, "purpose": "Build OrbitKit", "seed": "checkout", "ttlMinutes": 60})
	if body["kind"] != "MACOS" || body["profile"] != macosProfile || body["seed"] != "checkout" || body["ttlMinutes"] != 60 {
		t.Errorf("create body = %v", body)
	}
	if body := ok(map[string]any{"kind": "macos", "purpose": "Run swift build"}); body["kind"] != "MACOS" || body["profile"] != nil {
		t.Errorf("create body = %v; the server picks macos26-dev, the default", body)
	}
	for _, tc := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"kind": "macos", "profile": "macos15-dev"}, "The macOS profile is macos26-dev."},
		{map[string]any{"kind": "macos", "profile": windowsProfile}, "The macOS profile is macos26-dev."},
		{map[string]any{"kind": "windows", "profile": macosProfile}, "The Windows profile is win11-dev."},
		{map[string]any{"kind": "android", "profile": macosProfile}, "api36-phone or api36-tablet"},
		{map[string]any{"profile": macosProfile}, "kind macos"},
		{map[string]any{"kind": "macos", "cpu": 4}, sandboxMacosFixedMessage},
		{map[string]any{"kind": "macos", "image": "orbit-sandbox"}, sandboxMacosFixedMessage},
		{map[string]any{"kind": "macos", "mount": mountRO}, sandboxMacosMountMessage},
		{map[string]any{"kind": "macos", "mountLocal": []any{"node_modules"}}, sandboxMacosMountMessage},
	} {
		tc.args["purpose"] = "Build OrbitKit"
		if _, _, _, err := sandboxRequest("sandbox_create", tc.args); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%v: %v, want %q", tc.args, err, tc.want)
		}
	}

	var sent []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		sent = append(sent, r.Method+" "+r.URL.Path+" "+string(b))
		_, _ = io.WriteString(w, `{"id":"sbx-m","kind":"MACOS","profile":"macos26-dev","state":"RESOLVING"}`)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	if err := runOrbitCLI([]string{"sandbox", "create", "--kind", "macos", "--profile", "macos26-dev", "--purpose", "Build OrbitKit", "--json"}, strings.NewReader(""), io.Discard, io.Discard); err != nil {
		t.Fatal(err)
	}
	if want := `POST /api/runner/sandboxes {"kind":"MACOS","profile":"macos26-dev","purpose":"Build OrbitKit"}`; len(sent) != 1 || sent[0] != want {
		t.Errorf("sent %q, want %q", sent, want)
	}
	sent = nil
	for _, args := range [][]string{
		{"create", "--kind", "macos", "--profile", "macos15-dev", "--purpose", "x"},
		{"create", "--kind", "macos", "--cpu", "2", "--purpose", "x"},
		{"create", "--kind", "macos", "--mount", mountRO, "--purpose", "x"},
	} {
		if err := runOrbitCLI(append([]string{"sandbox"}, args...), strings.NewReader(""), io.Discard, io.Discard); err == nil || len(sent) != 0 {
			t.Errorf("%v: %v after %d requests, want a refusal before any", args, err, len(sent))
		}
	}

	tools := sandboxToolDescriptors(func(p map[string]interface{}, req ...string) map[string]interface{} {
		return map[string]interface{}{"type": "object", "properties": p, "required": req}
	})
	create := tools[0]
	desc := create["description"].(string)
	for _, part := range []string{"bash -lc", "/Users/orbit/work", "kind macos", "macos26-dev"} {
		if !strings.Contains(desc, part) {
			t.Errorf("sandbox_create's description lacks %q", part)
		}
	}
	for _, text := range []string{desc, sandboxHelp, sandboxActionHelp["create"], sandboxMacosAdvice} {
		if strings.Contains(text, "macos15") {
			t.Errorf("a macOS profile other than macos26-dev is offered: %s", text)
		}
	}
}

// Wake, mounts and adb on a macOS sandbox are refused with the server's words after one read of the kind and before
// anything else: no socket, no mount check, no job.
func TestMacosSandboxLocalRefusals(t *testing.T) {
	shortGateWait(t)
	f := newWindowsFakeServer(t, macosRows, nil)
	configureCLITestRunner(t, f.srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envBgSocket, filepath.Join(t.TempDir(), "no-such.sock"))
	t.Setenv(envBgToken, "tok")
	tr := NewTransport(f.srv.URL, "runner-token")

	if err := runOrbitCLI([]string{"sandbox", "adb", "sbx-m"}, strings.NewReader(""), io.Discard, io.Discard); err == nil || !strings.HasSuffix(err.Error(), sandboxMacosADBMessage) {
		t.Errorf("adb: %v", err)
	}
	if _, err := runSandboxTool(tr, "sess-1", "sandbox_wake", map[string]any{"id": "sbx-m"}); err == nil || !strings.Contains(err.Error(), sandboxMacosWakeMessage) {
		t.Errorf("sandbox_wake: %v", err)
	}
	t.Setenv("ORBIT_SESSION_ID", "")
	if err := runOrbitCLI([]string{"sandbox", "wake", "sbx-m", "--json"}, strings.NewReader(""), io.Discard, io.Discard); err == nil || !strings.Contains(err.Error(), sandboxMacosWakeMessage) {
		t.Errorf("wake: %v", err)
	}
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	if mountfs.Supported() == nil {
		err := runOrbitCLI([]string{"sandbox", "exec", "sbx-m", "--mount", "--", "ls"}, strings.NewReader(""), io.Discard, io.Discard)
		var exit *cliExitError
		if !errors.As(err, &exit) || exit.code != sandboxExecFailed || !strings.Contains(err.Error(), sandboxMacosMountMessage) {
			t.Errorf("exec --mount: %v", err)
		}
		if _, err := runSandboxTool(tr, "sess-1", "sandbox_mount", map[string]any{"id": "sbx-m"}); err == nil || !strings.Contains(err.Error(), sandboxMacosMountMessage) {
			t.Errorf("sandbox_mount: %v", err)
		}
	}
	f.mu.Lock()
	if len(f.execs) != 0 {
		t.Errorf("after the refusals the sandbox was asked %v", f.execs)
	}
	for _, o := range f.others {
		if strings.Contains(o, "/wake") {
			t.Errorf("a refused wake reached the server: %v", f.others)
		}
	}
	f.mu.Unlock()

	g := newGateFixture(t, "default")
	g.mu.Lock()
	g.kinds = map[string]string{"sbx-m": sandboxKindMacos}
	g.mu.Unlock()
	if _, err := g.run(map[string]interface{}{"command": "swift build", "kind": bgKindJob, "sandbox": "sbx-m", "mount": mountRW}); err == nil || !strings.Contains(err.Error(), sandboxMacosMountMessage) {
		t.Errorf("bg_run mount: %v, want %q", err, sandboxMacosMountMessage)
	}
	if len(g.cards.cards()) != 0 {
		t.Fatal("a refused job filed a card")
	}
	status, err := g.run(map[string]interface{}{"command": "swift build", "kind": bgKindJob, "sandbox": "sbx-m"})
	if err != nil {
		t.Fatal(err)
	}
	cards := g.cards.cards()
	if status.Status != bgStatusWaitingForOwner || len(cards) != 1 {
		t.Fatalf("status %+v, cards %+v", status, cards)
	}
	if input := cards[0]["input"].(map[string]interface{}); input["cwd"] != macosWorkDir || input["command"] != "swift build" || input["runsOn"] != "sandbox sbx-m" {
		t.Errorf("the card = %+v", input)
	}
	g.cards.decide(1, "DENIED", "")
}

// cp's sandbox side is absolute POSIX for macOS, after one read of the kind; a copy into and one out of a macOS
// sandbox send their /Users/orbit/work path as it was written. A drive-absolute path is refused.
func TestMacosSandboxCopyPaths(t *testing.T) {
	var tarOut bytes.Buffer
	tw := tar.NewWriter(&tarOut)
	_ = tw.WriteHeader(&tar.Header{Name: "out.txt", Mode: 0o644, Size: 8, Typeflag: tar.TypeReg})
	_, _ = tw.Write([]byte("from mac"))
	_ = tw.Close()
	f := newWindowsFakeServer(t, macosRows, func(w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		defer c.CloseNow()
		if r.URL.Query().Get("op") == "tar-in" {
			for {
				_, data, err := c.Read(context.Background())
				if err != nil || (data[0] == sandboxKindStdin && len(data) == 1) {
					break
				}
			}
		} else {
			relaySend(c, sandboxKindStdout, tarOut.String())
		}
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	configureCLITestRunner(t, f.srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	dir := t.TempDir()
	src := filepath.Join(dir, "in.txt")
	if err := os.WriteFile(src, []byte("to mac"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"sbx-m:C:/work/out.txt", dir}, "a path in the sandbox is absolute, as in sbx-m:/Users/orbit/work"},
		{[]string{src, "sbx-m:work"}, "a path in the sandbox is absolute"},
		{[]string{src, "sbx-m:C:/work"}, "a path in the sandbox is absolute"},
	} {
		if err := cmdSandboxCopyCLI(tc.args, io.Discard); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%v: %v, want %q", tc.args, err, tc.want)
		}
	}
	f.mu.Lock()
	if len(f.execs) != 0 {
		t.Errorf("a refused copy dialled the sandbox: %v", f.execs)
	}
	f.mu.Unlock()
	if err := cmdSandboxCopyCLI([]string{src, "sbx-m:/Users/orbit/work"}, io.Discard); err != nil {
		t.Fatalf("copy in: %v", err)
	}
	out := filepath.Join(dir, "out")
	if err := cmdSandboxCopyCLI([]string{"sbx-m:/Users/orbit/work/out.txt", out}, io.Discard); err != nil {
		t.Fatalf("copy out: %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(out, "out.txt")); err != nil || string(data) != "from mac" {
		t.Errorf("out.txt = %q %v", data, err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.execs) != 2 || f.execs[0]["op"][0] != "tar-in" || f.execs[0]["path"][0] != "/Users/orbit/work" || f.execs[1]["op"][0] != "tar-out" || f.execs[1]["path"][0] != "/Users/orbit/work/out.txt" {
		t.Errorf("the copies asked %v", f.execs)
	}
}

// exec with no command is an interactive login shell; a command is kept; -w takes a POSIX directory.
func TestMacosSandboxExecDirectory(t *testing.T) {
	for _, dir := range []string{"/Users/orbit/work", "/Users/orbit/work/src", "/tmp"} {
		if opts, err := parseSandboxExecArgs([]string{"sbx-m", "-w", dir, "--", "ls"}); err != nil || opts.cwd != dir {
			t.Errorf("-w %s: %+v %v", dir, opts, err)
		}
	}
	if _, err := parseSandboxExecArgs([]string{"sbx-m", "-w", "work", "--", "ls"}); err == nil {
		t.Error("a relative -w was taken")
	}
	if opts, err := parseSandboxExecArgs([]string{"sbx-m"}); err != nil || opts.argv != nil || !opts.tty {
		t.Errorf("no command: %+v %v, want the interactive login shell on a terminal", opts, err)
	}
	if opts, err := parseSandboxExecArgs([]string{"sbx-m", "--", "swift", "build"}); err != nil || strings.Join(opts.argv, " ") != "swift build" {
		t.Errorf("with a command: %+v %v, want argv swift build", opts, err)
	}
}

// The seeder reads the kind with the state from the same row, and seeds a macOS sandbox through /var/tmp/orbit-seed,
// the POSIX placement, and /Users/orbit/work.
func TestMacosSandboxSeederUsesMacosPaths(t *testing.T) {
	checkout := t.TempDir()
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"commit", "-q", "--allow-empty", "-m", "first"}} {
		cmd := exec.Command("git", append([]string{"-C", checkout}, args...)...)
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	if err := os.WriteFile(filepath.Join(checkout, "u.txt"), []byte("untracked\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var ops []string
	f := newWindowsFakeServer(t, `[{"id":"sbx-m","kind":"MACOS","state":"SEEDING"}]`, func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		c := relayAccept(t, w, r)
		defer c.CloseNow()
		mu.Lock()
		if q.Get("op") == "run" {
			ops = append(ops, "run "+strings.Join(q["argv"], "\x01"))
		} else {
			ops = append(ops, q.Get("op")+" "+q.Get("path"))
		}
		mu.Unlock()
		if q.Get("op") == "tar-in" {
			for {
				_, data, err := c.Read(context.Background())
				if err != nil || (data[0] == sandboxKindStdin && len(data) == 1) {
					break
				}
			}
		} else {
			relayControl(c, map[string]interface{}{"type": "started", "id": "0123456789abcdef", "offset": 0})
		}
		relayControl(c, map[string]interface{}{"type": "exit", "code": 0})
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	sd := &sandboxSeeder{caller: sandboxCaller{t: NewTransport(f.srv.URL, "runner-token"), session: "sess-seed"}, id: "sbx-m", checkout: checkout, scratch: t.TempDir()}
	sd.run(context.Background())
	mu.Lock()
	defer mu.Unlock()
	place := "run " + strings.Join([]string{"sh", "-c", macosSeedPlace}, "\x01")
	if want := []string{"tar-in " + sandboxSeedStaging, place, "tar-in " + macosWorkDir}; strings.Join(ops, "|") != strings.Join(want, "|") {
		t.Errorf("the seed's execs =\n%q\nwant\n%q", ops, want)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	ended := false
	for _, o := range f.others {
		ended = ended || o == "POST /api/runner/sandboxes/sbx-m/seed/end"
	}
	if !ended {
		t.Errorf("the seed never said it ended: %v", f.others)
	}
}

// screenshot and reset on a macOS sandbox are the same CLI as Android and Windows: they dial the relay, and
// nothing here refuses them for the kind.
func TestMacosSandboxScreenshotAndReset(t *testing.T) {
	var pngBytes bytes.Buffer
	if err := png.Encode(&pngBytes, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	note := ""
	f := newWindowsFakeServer(t, macosRows, func(w http.ResponseWriter, r *http.Request) {
		c := relayAccept(t, w, r)
		defer c.CloseNow()
		relayControl(c, map[string]interface{}{"type": "started", "id": r.URL.Query().Get("id")})
		exit := map[string]interface{}{"type": "exit", "code": 0}
		if r.URL.Query().Get("op") == "emu-screenshot" {
			relaySend(c, sandboxKindStdout, pngBytes.String())
			if note != "" {
				exit["message"] = note
			}
		}
		relayControl(c, exit)
		_ = c.Close(websocket.StatusNormalClosure, "")
	})
	configureCLITestRunner(t, f.srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	path := filepath.Join(t.TempDir(), "mac.png")
	for _, note = range []string{"", "orbit-mac-agent: the desktop may be incomplete in this screenshot"} {
		var errw bytes.Buffer
		if err := runOrbitCLI([]string{"sandbox", "screenshot", "sbx-m", "--out", path}, strings.NewReader(""), io.Discard, &errw); err != nil {
			t.Fatalf("screenshot: %v", err)
		}
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, pngBytes.Bytes()) {
			t.Fatalf("screenshot wrote %d bytes, %v", len(got), err)
		}
		if strings.TrimSpace(errw.String()) != note {
			t.Errorf("screenshot said %q, want %q", errw.String(), note)
		}
	}
	if err := runOrbitCLI([]string{"sandbox", "reset", "sbx-m"}, strings.NewReader(""), io.Discard, io.Discard); err != nil {
		t.Fatalf("reset: %v", err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.execs) != 3 || f.execs[1]["op"][0] != "emu-screenshot" || f.execs[2]["op"][0] != "emu-reset" {
		t.Errorf("screenshot and reset asked %v", f.execs)
	}
}

func TestMacosSandboxKindIsRead(t *testing.T) {
	f := newWindowsFakeServer(t, macosRows, nil)
	tr := NewTransport(f.srv.URL, "runner-token")
	if got, err := sandboxKindOf(tr, "sess-1", "sbx-m"); err != nil || got != sandboxKindMacos {
		t.Errorf("sbx-m: %q %v, want MACOS", got, err)
	}
}

func TestGuideDocumentsMacosSandboxes(t *testing.T) {
	topic := ""
	for _, topicDoc := range guideTopics {
		if topicDoc.ID == "sandbox" {
			topic = strings.Join(topicDoc.Rules, "\n") + "\n" + topicDoc.Steps[1].Why
		}
	}
	for _, part := range []string{"kind macos", "macos26-dev", "bash -lc", "/Users/orbit/work"} {
		if !strings.Contains(topic, part) {
			t.Errorf("the sandbox guide lacks %q", part)
		}
	}
}
