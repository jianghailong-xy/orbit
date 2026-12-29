package main

import (
	"archive/tar"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"orbit/mountfs"
)

// Windows sandboxes on the runner (docs/windows-sandbox-design.md §7, §8): the pwsh job argv and its script, cp's
// paths, the seed's placement, create's flags and the local refusals. No build tag: these run on Linux, macOS and
// Windows alike. The two that run PowerShell itself skip only where pwsh is not installed (every CI image has it).

// A Windows job is `orbit sandbox exec <id> -- pwsh -NoLogo -NoProfile -NonInteractive -Command <script>`, the command
// on lines of its own inside the one script word, and no mount; a Linux job is as it was.
func TestWindowsSandboxJobArgvIsPwsh(t *testing.T) {
	command := "go test ./... ; Write-Output \"it's $env:PATH\" # a comment\n 'done'"
	got := sandboxJobArgv("sbx-w", sandboxKindWindows, command, mountRW)
	want := []string{"sandbox", "exec", "sbx-w", "--", "pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"}
	if len(got) != len(want)+1 || strings.Join(got[:len(want)], "\x01") != strings.Join(want, "\x01") {
		t.Fatalf("argv = %q, want %q and the script", got, want)
	}
	lines := strings.Split(got[len(want)], "\n")
	if len(lines) != 4 || lines[1]+"\n"+lines[2] != command {
		t.Fatalf("the script does not hold the command on lines of its own: %q", got[len(want)])
	}
	if lines[0] != `$ProgressPreference = 'SilentlyContinue'; if (Test-Path -LiteralPath 'C:\work') { Set-Location -LiteralPath 'C:\work' }` {
		t.Errorf("the script's first line = %q", lines[0])
	}
	if lines[3] != "$orbitLastOk = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $orbitLastOk) { exit 1 }; exit 0" {
		t.Errorf("the script's last line = %q", lines[3])
	}
	linux := sandboxJobArgv("sbx-l", sandboxKindLinux, "make test", mountRO)
	if strings.Join(linux, "\x01") != strings.Join([]string{"sandbox", "exec", "sbx-l", "--mount=" + mountRO, "--", "sh", "-c", sandboxJobScript, "orbit-bg-run", "make test"}, "\x01") {
		t.Errorf("the Linux argv changed: %q", linux)
	}
}

func lookPwsh(t *testing.T) string {
	t.Helper()
	p, err := exec.LookPath("pwsh")
	if err != nil {
		t.Skip("pwsh is not installed here")
	}
	return p
}

// The job script, run by PowerShell 7 itself with the argv the job sends: output as the command writes it, `exit N`
// is N, a native command's failure is its exit code, and a throw or a failed last statement is 1.
func TestWindowsSandboxJobScriptRunsInPwsh(t *testing.T) {
	pwsh := lookPwsh(t)
	for _, tc := range []struct {
		name, command, out string
		code               int
	}{
		{"output", `Write-Output "it's $(1+1) and 'quoted'"`, "it's 2 and 'quoted'", 0},
		{"lines", "$a = 2\n$a * 3", "6", 0},
		{"exit", "Write-Output before; exit 7", "before", 7},
		{"native", `& '` + pwsh + `' -NoProfile -Command 'exit 5'`, "", 5},
		{"throw", "throw 'boom'", "", 1},
		{"failed cmdlet", "Get-Item -LiteralPath '/no/such/path/here'", "", 1},
		{"native then ok", `& '` + pwsh + `' -NoProfile -Command 'exit 0'; Write-Output fine`, "fine", 0},
		{"native failed, then a statement", `& '` + pwsh + `' -NoProfile -Command 'exit 3'; Write-Output after`, "after", 3},
		{"a trailing comment", "Write-Output 'x' # the suffix is on its own line", "x", 0},
		{"1/0", "1/0", "", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			argv := sandboxJobArgv("sbx-w", sandboxKindWindows, tc.command)[4:]
			cmd := exec.Command(pwsh, argv[1:]...)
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

// windowsSeedScriptAt is the placement script with its two directories moved to dirs of this test's own.
func windowsSeedScriptAt(t *testing.T, staging, work string) string {
	t.Helper()
	const line = `$s = 'C:\orbit-seed'; $w = 'C:\work'`
	if !strings.Contains(windowsSeedPlace, line) {
		t.Fatalf("the placement script no longer names its directories in one line: %s", windowsSeedPlace)
	}
	quote := func(p string) string { return "'" + strings.ReplaceAll(p, "'", "''") + "'" }
	return strings.Replace(windowsSeedPlace, line, "$s = "+quote(staging)+"; $w = "+quote(work), 1)
}

func untarForTest(t *testing.T, write func(io.Writer) error, dst string) {
	t.Helper()
	var buf bytes.Buffer
	if err := write(&buf); err != nil {
		t.Fatal(err)
	}
	tr := tar.NewReader(&buf)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		target := filepath.Join(dst, filepath.FromSlash(hdr.Name))
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			t.Fatal(err)
		}
		if hdr.Typeflag == tar.TypeReg {
			data, _ := io.ReadAll(tr)
			if err := os.WriteFile(target, data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// The seed's PowerShell placement, run by pwsh with git: the bundle cloned into the work directory on its branch with
// no remote and long paths on, the deletions applied, the staging directory gone, and with the overlay over it,
// `git status` reads as the checkout's. A work directory that is not empty is left alone with exit 4.
func TestWindowsSandboxSeedPlacementInPwsh(t *testing.T) {
	pwsh := lookPwsh(t)
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed here")
	}
	root := t.TempDir()
	checkout := filepath.Join(root, "checkout")
	git := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", append([]string{"-C", dir, "-c", "core.autocrlf=false"}, args...)...)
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
	git(checkout, "init", "-q", "-b", "feature/win")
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
	staging, work := filepath.Join(root, "orbit seed's"), filepath.Join(root, "work")
	untarForTest(t, material.writeStaging, staging)
	place := func() (int, string) {
		argv := append(append([]string{}, windowsPwsh[1:]...), windowsSeedScriptAt(t, staging, work))
		out, err := exec.Command(pwsh, argv...).CombinedOutput()
		var exitErr *exec.ExitError
		if errors.As(err, &exitErr) {
			return exitErr.ExitCode(), string(out)
		} else if err != nil {
			t.Fatal(err)
		}
		return 0, string(out)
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
	if msg := git(work, "log", "-1", "--format=%s"); msg != "Orbit seed of feature/win at "+head {
		t.Errorf("the commit = %q", msg)
	}
	if branch := git(work, "rev-parse", "--abbrev-ref", "HEAD"); branch != "feature/win" {
		t.Errorf("the branch = %q", branch)
	}
	if remotes := git(work, "remote"); remotes != "" {
		t.Errorf("remotes %q point at a bundle that is gone", remotes)
	}
	if longpaths := git(work, "config", "core.longpaths"); longpaths != "true" {
		t.Errorf("core.longpaths = %q", longpaths)
	}
	if _, err := os.Stat(staging); !os.IsNotExist(err) {
		t.Errorf("the staging directory is still there: %v", err)
	}
	untarForTest(t, material.writeStaging, staging)
	if code, out := place(); code != 4 || !strings.Contains(out, "is not empty") {
		t.Errorf("a second placement exited %d (%s), want 4: the work directory is not overwritten", code, out)
	}
}

// windowsFakeServer answers the list as an account whose sandboxes are rows (kinds by id), the seed's reports, and
// the exec socket by handle; it counts what it was asked.
type windowsFakeServer struct {
	t      *testing.T
	srv    *httptest.Server
	mu     sync.Mutex
	rows   string
	execs  []map[string][]string
	others []string
	handle func(w http.ResponseWriter, r *http.Request)
}

func newWindowsFakeServer(t *testing.T, rows string, handle func(w http.ResponseWriter, r *http.Request)) *windowsFakeServer {
	f := &windowsFakeServer{t: t, rows: rows, handle: handle}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/api/runner/sandboxes/page":
			f.mu.Lock()
			body := `{"items":` + f.rows + `,"total":1}`
			f.mu.Unlock()
			_, _ = io.WriteString(w, body)
		case strings.HasSuffix(r.URL.Path, "/exec"):
			f.mu.Lock()
			f.execs = append(f.execs, r.URL.Query())
			f.mu.Unlock()
			if f.handle == nil {
				t.Errorf("the sandbox was dialled: %s", r.URL)
				http.Error(w, "no", http.StatusTeapot)
				return
			}
			f.handle(w, r)
		default:
			f.mu.Lock()
			f.others = append(f.others, r.Method+" "+r.URL.Path)
			f.mu.Unlock()
			_, _ = io.WriteString(w, `{}`)
		}
	}))
	t.Cleanup(f.srv.Close)
	return f
}

const windowsRows = `[{"id":"sbx-w","kind":"WINDOWS","state":"RUNNING"},{"id":"sbx-l","kind":"LINUX","state":"RUNNING"},{"id":"sbx-a","kind":"ANDROID","state":"RUNNING"},{"id":"sbx-old","state":"RUNNING"}]`

// The kind is read with one GET of the list, by exact id; a row without one is Linux, and an id not listed is an error.
func TestWindowsSandboxKindIsReadNotGuessed(t *testing.T) {
	f := newWindowsFakeServer(t, windowsRows, nil)
	tr := NewTransport(f.srv.URL, "runner-token")
	for id, want := range map[string]string{"sbx-w": sandboxKindWindows, "sbx-l": sandboxKindLinux, "sbx-a": sandboxKindAndroid, "sbx-old": sandboxKindLinux} {
		if got, err := sandboxKindOf(tr, "sess-1", id); err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", id, got, err, want)
		}
	}
	if _, err := sandboxKindOf(tr, "sess-1", "sbx-none"); err == nil {
		t.Error("a sandbox not in the list was given a kind")
	}
}

// create --kind windows takes --profile win11-dev only, 2 or 4 cores, and seed; another size, an image, a mount or any other profile is
// refused before anything is sent. The descriptors offer windows, win11-dev and WINDOWS, and no other Windows profile.
func TestWindowsSandboxCreateFlags(t *testing.T) {
	ok := func(args map[string]any) map[string]any {
		t.Helper()
		_, _, body, err := sandboxRequest("sandbox_create", args)
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		return body
	}
	body := ok(map[string]any{"kind": "windows", "profile": windowsProfile, "purpose": "Check the Electron window", "seed": "checkout", "ttlMinutes": 60})
	if body["kind"] != "WINDOWS" || body["profile"] != windowsProfile || body["seed"] != "checkout" || body["ttlMinutes"] != 60 {
		t.Errorf("create body = %v", body)
	}
	if body := ok(map[string]any{"kind": "windows", "purpose": "Run the runner's Go tests"}); body["kind"] != "WINDOWS" || body["profile"] != nil {
		t.Errorf("create body = %v; the server picks win11-dev, the default", body)
	}
	for _, cpu := range []any{2, 4, float64(2), float64(4)} {
		if body := ok(map[string]any{"kind": "windows", "purpose": "Build the desktop app", "cpu": cpu}); body["cpu"] != cpu {
			t.Errorf("create body = %v, want cpu %v", body, cpu)
		}
	}
	for _, tc := range []struct {
		args map[string]any
		want string
	}{
		{map[string]any{"kind": "windows", "profile": "win2025-dev"}, "The Windows profile is win11-dev."},
		{map[string]any{"kind": "windows", "profile": "api36-phone"}, "The Windows profile is win11-dev."},
		{map[string]any{"kind": "android", "profile": windowsProfile}, "api36-phone or api36-tablet"},
		{map[string]any{"profile": windowsProfile}, "requires kind android"},
		{map[string]any{"kind": "windows", "cpu": 1}, sandboxWindowsSizeMessage},
		{map[string]any{"kind": "windows", "cpu": 2.5}, sandboxWindowsSizeMessage},
		{map[string]any{"kind": "windows", "cpu": 8}, sandboxWindowsSizeMessage},
		{map[string]any{"kind": "windows", "image": "orbit-sandbox"}, sandboxWindowsFixedMessage},
		{map[string]any{"kind": "windows", "mount": mountRO}, sandboxWindowsMountMessage},
		{map[string]any{"kind": "windows", "mountLocal": []any{"node_modules"}}, sandboxWindowsMountMessage},
		{map[string]any{"kind": "beos"}, "kind must be linux, android, windows or macos"},
	} {
		tc.args["purpose"] = "Check the Electron window"
		if _, _, _, err := sandboxRequest("sandbox_create", tc.args); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%v: %v, want %q", tc.args, err, tc.want)
		}
	}

	var sent []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		sent = append(sent, r.Method+" "+r.URL.Path+" "+string(b))
		_, _ = io.WriteString(w, `{"id":"sbx-w","kind":"WINDOWS","profile":"win11-dev","state":"RESOLVING"}`)
	}))
	defer srv.Close()
	configureCLITestRunner(t, srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "")
	if err := runOrbitCLI([]string{"sandbox", "create", "--kind", "windows", "--profile", "win11-dev", "--purpose", "Check the Electron window", "--json"}, strings.NewReader(""), io.Discard, io.Discard); err != nil {
		t.Fatal(err)
	}
	if want := `POST /api/runner/sandboxes {"kind":"WINDOWS","profile":"win11-dev","purpose":"Check the Electron window"}`; len(sent) != 1 || sent[0] != want {
		t.Errorf("sent %q, want %q", sent, want)
	}
	sent = nil
	for _, args := range [][]string{
		{"create", "--kind", "windows", "--profile", "win2025-dev", "--purpose", "x"},
		{"create", "--kind", "windows", "--cpu", "8", "--purpose", "x"},
		{"create", "--kind", "windows", "--mount", mountRO, "--purpose", "x"},
	} {
		if err := runOrbitCLI(append([]string{"sandbox"}, args...), strings.NewReader(""), io.Discard, io.Discard); err == nil || len(sent) != 0 {
			t.Errorf("%v: %v after %d requests, want a refusal before any", args, err, len(sent))
		}
	}

	tools := sandboxToolDescriptors(func(p map[string]interface{}, req ...string) map[string]interface{} {
		return map[string]interface{}{"type": "object", "properties": p, "required": req}
	})
	create := tools[0]
	props := create["inputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	if got := strings.Join(props["kind"].(map[string]any)["enum"].([]string), ","); got != "linux,android,windows,macos" {
		t.Errorf("kind enum = %s", got)
	}
	if got := strings.Join(props["profile"].(map[string]any)["enum"].([]string), ","); got != "api36-phone,api36-tablet,win11-dev,macos26-dev" {
		t.Errorf("profile enum = %s", got)
	}
	out := create["outputSchema"].(map[string]interface{})["properties"].(map[string]interface{})
	if got := strings.Join(out["kind"].(map[string]any)["enum"].([]string), ","); got != "LINUX,ANDROID,WINDOWS,MACOS" {
		t.Errorf("output kind enum = %s", got)
	}
	desc := create["description"].(string)
	for _, part := range []string{"pwsh -NoLogo -NoProfile -NonInteractive -Command", "Windows paths are C:/work/", "kind windows", "win11-dev"} {
		if !strings.Contains(desc, part) {
			t.Errorf("sandbox_create's description lacks %q", part)
		}
	}
	for _, text := range []string{desc, sandboxHelp, sandboxActionHelp["create"], sandboxWindowsAdvice} {
		if strings.Contains(text, "win2025") || strings.Contains(text, "Server 2025") {
			t.Errorf("a Windows profile other than win11-dev is offered: %s", text)
		}
	}
}

// Wake, mounts and adb on a Windows sandbox, and run on an Android one, are refused with the server's words after one
// read of the kind and before anything else: no socket, no mount check, no job.
func TestWindowsSandboxLocalRefusals(t *testing.T) {
	shortGateWait(t)
	f := newWindowsFakeServer(t, windowsRows, nil)
	configureCLITestRunner(t, f.srv.URL)
	t.Setenv("ORBIT_SESSION_ID", "sess-1")
	t.Setenv(envBgSocket, filepath.Join(t.TempDir(), "no-such.sock"))
	t.Setenv(envBgToken, "tok")
	tr := NewTransport(f.srv.URL, "runner-token")

	if err := runOrbitCLI([]string{"sandbox", "adb", "sbx-w"}, strings.NewReader(""), io.Discard, io.Discard); err == nil || !strings.HasSuffix(err.Error(), sandboxWindowsADBMessage) {
		t.Errorf("adb: %v", err)
	}
	// A machine that serves no mount (a Mac) refuses one with its own words first, in the job service; the kind is
	// read only where a mount could start.
	if mountfs.Supported() == nil {
		err := runOrbitCLI([]string{"sandbox", "exec", "sbx-w", "--mount", "--", "dir"}, strings.NewReader(""), io.Discard, io.Discard)
		var exit *cliExitError
		if !errors.As(err, &exit) || exit.code != sandboxExecFailed || !strings.Contains(err.Error(), sandboxWindowsMountMessage) {
			t.Errorf("exec --mount: %v", err)
		}
		if _, err := runSandboxTool(tr, "sess-1", "sandbox_mount", map[string]any{"id": "sbx-w"}); err == nil || !strings.Contains(err.Error(), sandboxWindowsMountMessage) {
			t.Errorf("sandbox_mount: %v", err)
		}
		if _, err := runSandboxTool(tr, "sess-1", "sandbox_wake", map[string]any{"id": "sbx-w", "mount": mountRO}); err == nil || !strings.Contains(err.Error(), sandboxWindowsWakeMessage) {
			t.Errorf("sandbox_wake with a mount: %v", err)
		}
	}
	f.mu.Lock()
	if len(f.execs) != 0 || len(f.others) != 0 {
		t.Errorf("after the refusals the server was asked %v and the sandbox %v", f.others, f.execs)
	}
	f.mu.Unlock()

	// bg_run {sandbox}: the kind decides the card's directory, and refuses a mount on Windows and any run on Android.
	g := newGateFixture(t, "default")
	g.mu.Lock()
	g.kinds = map[string]string{"sbx-w": sandboxKindWindows, "sbx-a": sandboxKindAndroid}
	g.mu.Unlock()
	for _, tc := range []struct {
		args map[string]interface{}
		want string
	}{
		{map[string]interface{}{"sandbox": "sbx-w", "mount": mountRW}, sandboxWindowsMountMessage},
		{map[string]interface{}{"sandbox": "sbx-a"}, sandboxAndroidRunMessage},
	} {
		tc.args["command"], tc.args["kind"] = "go test ./...", bgKindJob
		if _, err := g.run(tc.args); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%v: %v, want %q", tc.args, err, tc.want)
		}
	}
	if len(g.cards.cards()) != 0 {
		t.Fatal("a refused job filed a card")
	}
	status, err := g.run(map[string]interface{}{"command": "go test ./...", "kind": bgKindJob, "sandbox": "sbx-w"})
	if err != nil {
		t.Fatal(err)
	}
	awaitCondition(t, 10*time.Second, "no card was filed", func() bool { return len(g.cards.cards()) == 1 })
	cards := g.cards.cards()
	if status.Status != bgStatusWaitingForOwner || len(cards) != 1 {
		t.Fatalf("status %+v, cards %+v", status, cards)
	}
	if input := cards[0]["input"].(map[string]interface{}); input["cwd"] != `C:\work` || input["command"] != "go test ./..." || input["runsOn"] != "sandbox sbx-w" {
		t.Errorf("the card = %+v", input)
	}
	g.cards.decide(1, "DENIED", "")
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.lookups != 2 {
		t.Errorf("the kind was read %d times for two sandboxes, want once each: a sandbox's kind never changes", g.lookups)
	}
}

// cp's sandbox side is drive-absolute for Windows and absolute POSIX for Linux, after one read of the kind; a copy
// into and one out of a Windows sandbox send their C:/ path as it was written.
func TestWindowsSandboxCopyPaths(t *testing.T) {
	var tarOut bytes.Buffer
	tw := tar.NewWriter(&tarOut)
	_ = tw.WriteHeader(&tar.Header{Name: "out.txt", Mode: 0o644, Size: 6, Typeflag: tar.TypeReg})
	_, _ = tw.Write([]byte("from C"))
	_ = tw.Close()
	f := newWindowsFakeServer(t, windowsRows, func(w http.ResponseWriter, r *http.Request) {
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
	if err := os.WriteFile(src, []byte("to C"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		args []string
		want string
	}{
		{[]string{"sbx-w:/work/out.txt", dir}, sandboxWindowsPathMessage},
		{[]string{src, "sbx-w:/work"}, sandboxWindowsPathMessage},
		{[]string{"sbx-l:C:/work/out.txt", dir}, "a path in the sandbox is absolute, as in sbx-l:/work"},
		{[]string{src, "sbx-w:work"}, "drive-absolute in a Windows sandbox"},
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
	if err := cmdSandboxCopyCLI([]string{src, `sbx-w:C:\work\in`}, io.Discard); err != nil {
		t.Fatalf("copy in: %v", err)
	}
	out := filepath.Join(dir, "out")
	if err := cmdSandboxCopyCLI([]string{"sbx-w:C:/work/out.txt", out}, io.Discard); err != nil {
		t.Fatalf("copy out: %v", err)
	}
	if data, err := os.ReadFile(filepath.Join(out, "out.txt")); err != nil || string(data) != "from C" {
		t.Errorf("out.txt = %q %v", data, err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.execs) != 2 || f.execs[0]["op"][0] != "tar-in" || f.execs[0]["path"][0] != `C:\work\in` || f.execs[1]["op"][0] != "tar-out" || f.execs[1]["path"][0] != "C:/work/out.txt" {
		t.Errorf("the copies asked %v", f.execs)
	}
}

// exec -w takes a Windows directory as it takes a POSIX one; the server checks it against the sandbox's kind.
func TestWindowsSandboxExecDirectory(t *testing.T) {
	for _, dir := range []string{"C:/work", `C:\work\src`, "/work"} {
		if opts, err := parseSandboxExecArgs([]string{"sbx-w", "-w", dir, "--", "dir"}); err != nil || opts.cwd != dir {
			t.Errorf("-w %s: %+v %v", dir, opts, err)
		}
	}
	if _, err := parseSandboxExecArgs([]string{"sbx-w", "-w", "work", "--", "dir"}); err == nil {
		t.Error("a relative -w was taken")
	}
	if opts, err := parseSandboxExecArgs([]string{"sbx-w"}); err != nil || opts.argv != nil || !opts.tty {
		t.Errorf("no command: %+v %v, want the interactive shell on a terminal (pwsh on Windows, the server's choice)", opts, err)
	}
}

// The seeder reads the kind with the state from the same row, and seeds a Windows sandbox through C:/orbit-seed, the
// PowerShell placement, and C:/work.
func TestWindowsSandboxSeederUsesWindowsPaths(t *testing.T) {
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
	f := newWindowsFakeServer(t, `[{"id":"sbx-w","kind":"WINDOWS","state":"SEEDING"}]`, func(w http.ResponseWriter, r *http.Request) {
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
	sd := &sandboxSeeder{caller: sandboxCaller{t: NewTransport(f.srv.URL, "runner-token"), session: "sess-seed"}, id: "sbx-w", checkout: checkout, scratch: t.TempDir()}
	sd.run(context.Background())
	mu.Lock()
	defer mu.Unlock()
	place := "run " + strings.Join(append(append([]string{}, windowsPwsh...), windowsSeedPlace), "\x01")
	if want := []string{"tar-in C:/orbit-seed", place, "tar-in C:/work"}; strings.Join(ops, "|") != strings.Join(want, "|") {
		t.Errorf("the seed's execs =\n%q\nwant\n%q", ops, want)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	ended := false
	for _, o := range f.others {
		ended = ended || o == "POST /api/runner/sandboxes/sbx-w/seed/end"
	}
	if !ended {
		t.Errorf("the seed never said it ended: %v", f.others)
	}
}
