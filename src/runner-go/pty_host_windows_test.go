//go:build windows

package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// fakeTerminalProgramEnv makes this binary one of the programs these tests run in a terminal, named by its value
// (runFakeTerminalProgram).
const fakeTerminalProgramEnv = "ORBIT_FAKE_TERMINAL_PROGRAM"

// The dispatch is here rather than in TestMain because the programs are Windows code. The host inherits the
// variable too, on its way to the program, and is not one of them.
func init() {
	if mode := os.Getenv(fakeTerminalProgramEnv); mode != "" && (len(os.Args) < 2 || os.Args[1] != ptyHostCommand) {
		os.Exit(runFakeTerminalProgram(mode))
	}
}

func runFakeTerminalProgram(mode string) int {
	keys := bufio.NewReader(os.Stdin)
	line := func() string {
		text, _ := keys.ReadString('\n')
		return strings.TrimRight(text, "\r\n")
	}
	switch mode {
	case "terminal":
		// What a sign-in CLI needs of its terminal: a console on both ends, of the size asked for, that hands it
		// a typed line.
		var in uint32
		var screen windows.ConsoleScreenBufferInfo
		inErr := windows.GetConsoleMode(windows.Handle(os.Stdin.Fd()), &in)
		outErr := windows.GetConsoleScreenBufferInfo(windows.Handle(os.Stdout.Fd()), &screen)
		fmt.Printf("console=%v size=%dx%d\r\n", inErr == nil && outErr == nil, screen.Size.X, screen.Window.Bottom-screen.Window.Top+1)
		fmt.Printf("got=%s\r\n", line())
		return 7
	case "parent":
		// A CLI that leaves a process of its own running.
		child := exec.Command(os.Args[0])
		child.Env = append(os.Environ(), fakeTerminalProgramEnv+"=idle")
		if err := child.Start(); err != nil {
			fmt.Println("no child:", err)
			return 1
		}
		fmt.Printf("child=%d\r\n", child.Process.Pid)
		time.Sleep(time.Minute)
	case "idle":
		time.Sleep(time.Minute)
	case "agy":
		return runFakeAgy(line)
	}
	return 0
}

// The host gives the program a console of the size asked for, types what it is sent, hands back what the
// program drew and exits with the program's code.
func TestPTYHostRunsAProgramInATerminal(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe)
	cmd.Env = append(os.Environ(), fakeTerminalProgramEnv+"=terminal")
	underPTYHost(cmd, 300, 40)
	out := &syncBuffer{}
	cmd.Stdout = out
	keys, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	if _, err := keys.Write([]byte("typed\r")); err != nil {
		t.Fatal(err)
	}
	err = cmd.Wait()
	if code := cmd.ProcessState.ExitCode(); code != 7 {
		t.Fatalf("the host exited %d (%v), want the program's 7\n%q", code, err, out.String())
	}
	for _, want := range []string{"console=true size=300x40", "got=typed"} {
		if !strings.Contains(out.String(), want) {
			t.Fatalf("the terminal's output lacks %q: %q", want, out.String())
		}
	}
}

// Ending the host ends the program and what the program started: a cancelled sign-in leaves nothing running.
func TestPTYHostEndsTheProgramsTreeWithItself(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := exec.CommandContext(ctx, exe)
	cmd.Env = append(os.Environ(), fakeTerminalProgramEnv+"=parent")
	underPTYHost(cmd, 120, 30)
	out := &syncBuffer{}
	cmd.Stdout = out
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	child := 0
	for deadline := time.Now().Add(20 * time.Second); child == 0 && time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if _, rest, ok := strings.Cut(out.String(), "child="); ok && strings.Contains(rest, "\r") {
			child, _ = strconv.Atoi(strings.SplitN(rest, "\r", 2)[0])
		}
	}
	if child == 0 {
		t.Fatalf("the program never named its child: %q", out.String())
	}
	process, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(child))
	if err != nil {
		t.Fatalf("the program's child %d is not running: %v", child, err)
	}
	defer windows.CloseHandle(process)
	cancel()
	_ = cmd.Wait()
	if event, err := windows.WaitForSingleObject(process, 10_000); err != nil || event != windows.WAIT_OBJECT_0 {
		t.Fatalf("ending the host left the program's child %d running (%d, %v)", child, event, err)
	}
}

const fakeAgyURL = "https://accounts.google.com/o/oauth2/auth?access_type=offline&code_challenge=fixture&state=fixture"
const fakeAgyCode = "4/FAKE-GOOGLE-CODE-NEVER-LOG"

// runFakeAgy stands in for agy as 1.5.23 behaves on Windows (docs/antigravity-runtime-contract.md §16.13): the
// sign-in draws its menu, then the link as an OSC 8 target ended by ST, takes the code typed at it, saves the
// token in its Gemini directory and stays open; `--print=/usage` answers from that token. Each run writes the
// environment it was given beside the token, for the test to read.
func runFakeAgy(line func() string) int {
	dir := ""
	for _, arg := range os.Args[1:] {
		if value, ok := strings.CutPrefix(arg, "--gemini_dir="); ok {
			dir = value
		}
	}
	token := antigravityTokenFile(dir)
	if strings.Contains(strings.Join(os.Args[1:], " "), "--print=/usage") {
		if _, err := os.Stat(token); err != nil {
			fmt.Fprintln(os.Stderr, "Authentication required.\nAuthentication failed or timed out.")
			return 1
		}
		fmt.Println(`{"event":"init"}`)
		fmt.Println(`{"event":"result","result":{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}}`)
		return 0
	}
	env := strings.Join([]string{os.Getenv("USERPROFILE"), os.Getenv("APPDATA"), os.Getenv("LOCALAPPDATA"), os.Getenv("SSH_CONNECTION")}, "\n")
	if err := os.WriteFile(filepath.Join(dir, "sign-in-env"), []byte(env), 0o600); err != nil {
		return 3
	}
	fmt.Print("\x1b[?1049h\x1b[2J\x1b[H Welcome to the Antigravity CLI. You are currently not signed in.\r\n\r\n Select login method:\r\n > 1. Google OAuth\r\n   2. Use a Google Cloud project\r\n")
	if line() != "" {
		return 9
	}
	fmt.Print("\x1b[2J\x1b[H Open the URL below in your browser:\r\n \x1b[34m\x1b]8;id=u-1;" + fakeAgyURL + "\x1b\\\x1b[4m" + fakeAgyURL +
		"\x1b[m\x1b]8;;\x1b\\\r\n After authenticating, copy the code displayed in the browser and paste it below:\r\n \x1b[7ma\x1b[27muthorization code...\x1b[m\r\n")
	if line() != fakeAgyCode {
		return 9
	}
	if err := os.WriteFile(token, []byte(`{"placeholder":true}`), 0o600); err != nil {
		return 3
	}
	fmt.Print("\r\n? for shortcuts")
	// The real sign-in stays interactive after it has saved the token.
	time.Sleep(time.Minute)
	return 0
}

// A Google sign-in on a Windows runner: agy runs in the terminal the runner hosts, the relay picks the link out
// of what it draws and types the code at it, and the token lands in the account's Gemini directory — with agy
// kept to that file and to throwaway home directories — where /usage then finds the account signed in.
func TestAntigravityGoogleLoginOnWindows(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	t.Setenv(fakeTerminalProgramEnv, "agy")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	lookup := lookLoginEngine
	lookLoginEngine = func(name string) (string, bool) { return exe, name == providerAntigravity }
	t.Cleanup(func() { lookLoginEngine = lookup })

	relay := &loginRelay{}
	t.Cleanup(relay.stop)
	reports := make(chan LoginResultRequest, 16)
	report := func(res LoginResultRequest) { reports <- res }
	wait := func(status string) LoginResultRequest {
		t.Helper()
		for {
			select {
			case res := <-reports:
				if res.Status == status {
					return res
				}
				if res.Status == loginFailed {
					t.Fatalf("the sign-in failed waiting for %q: %+v", status, res)
				}
			case <-time.After(60 * time.Second):
				t.Fatalf("no %q report", status)
			}
		}
	}
	relay.start(LoginCommand{Action: "start", Engine: providerAntigravity, Attempt: "windows"}, report)
	if got := wait(loginAwaitingCode); got.URL != fakeAgyURL || got.Attempt != "windows" {
		t.Fatalf("the link reported = %+v, want %s", got, fakeAgyURL)
	}
	relay.submitCode(LoginCommand{Action: "code", Engine: providerAntigravity, Attempt: "windows", Code: fakeAgyCode}, report)
	wait(loginDone)

	dir := antigravityGoogleDir()
	if !antigravityGoogleSignInSavedIn(dir) {
		t.Fatalf("no token in %s", antigravityTokenFile(dir))
	}
	body, err := os.ReadFile(filepath.Join(dir, "sign-in-env"))
	if err != nil {
		t.Fatal(err)
	}
	env := strings.Split(string(body), "\n")
	for i, name := range []string{"USERPROFILE", "APPDATA", "LOCALAPPDATA"} {
		if !strings.HasPrefix(env[i], filepath.Dir(dir)+string(filepath.Separator)+".google-runtime-") {
			t.Fatalf("agy's %s = %q, want a directory of this sign-in's own", name, env[i])
		}
	}
	if env[3] != antigravitySSHConnection {
		t.Fatalf("agy's SSH_CONNECTION = %q: nothing keeps it to the token file", env[3])
	}
}
