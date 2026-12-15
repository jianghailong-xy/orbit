package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"unicode/utf8"
)

const cursorShellCommand = "internal-cursor-shell"

var cursorShellCLIDir = filepath.Dir

// Kept byte-for-byte: an unknown loader never gets an escape grant.
const cursorCommandLoader = `IFS= builtin read -r -d '' __cursor_command <&5 2>/dev/null || { builtin printf '%s\n' 'The command did not run: a shell startup file ($BASH_ENV or .zshenv) closed or replaced file descriptor 5, which carries the command. Run it again; this shell now passes commands as arguments.' >&2; builtin exit 126; }; exec 5<&-; builtin set -- "$__cursor_command"; builtin unset __cursor_command; snap=$(command cat <&3) && builtin shopt -s extglob && builtin eval -- "$snap" && { builtin set +u 2>/dev/null || true; builtin eval "${__CURSOR_SANDBOX_ENV_RESTORE:-}" 2>/dev/null; builtin eval "${__CURSOR_SANDBOX_TEMP_RESTORE:-}" 2>/dev/null; builtin export PWD="$(builtin pwd)"; builtin shopt -s expand_aliases 2>/dev/null; builtin eval "$1" < /dev/null; }; COMMAND_EXIT_CODE=$?; dump_bash_state >&4; builtin exit $COMMAND_EXIT_CODE`

// cursorEscapeAuthPlatform is what autoEscapeAuthSupported reads; only tests move it.
var cursorEscapeAuthPlatform = runtime.GOOS

// cursorEscapeAuthSupported says whether this platform can authenticate the grant broker's caller from
// the kernel (cursorShellPeer, §8.5). It is the one check that decides whether Auto's sandbox is in force
// and whether an approved command may leave it: a sandbox an approved command cannot escape would break
// every approved write outside the workspace, so without this the session keeps the unsandboxed shell.
func cursorEscapeAuthSupported() bool {
	return autoEscapeAuthSupported()
}

type cursorShellConfig = autoShellConfig
type cursorGrantKey = autoGrantKey
type cursorGrant = autoGrant
type cursorGrantBroker = autoGrantBroker

func startCursorGrantBroker(spec CursorLaunchSpec) (*cursorGrantBroker, error) {
	return listenAutoGrantBroker(spec.shellConfig, cursorShellCLIDir(spec.Executable), func(conn net.Conn, b *autoGrantBroker) (string, string, string, bool) {
		cwd, conversation, ok := cursorShellPeer(conn, b.cliPID, b.helper, b.cliDir, b.configPath, b.cliStart)
		return cwd, conversation, "", ok
	})
}

func prepareCursorShellSandbox(job *ClaimedSession, spec *CursorLaunchSpec, dir string) error {
	if job.Agent.PermissionMode != "auto" || !cursorEscapeAuthSupported() {
		return nil
	}
	sandbox, _ := detectCursorSandbox(context.Background(), job, spec.Cwd)
	if sandbox == nil {
		return nil
	} // Keep today's policy when detection fails.
	configPath, helper, err := prepareAutoLauncher(sandbox, spec.Cwd, dir, autoLauncherOptions{
		EngineDir: cursorShellCLIDir(spec.Executable),
	})
	if err != nil {
		return err
	}
	if _, err = writeCursorShellWrapper(dir, job.Agent.Env, []string{helper, cursorShellCommand, configPath}); err != nil {
		return err
	}
	spec.shellConfig = configPath
	return nil
}

// init also supports the Go test executable used by replay and real-CLI tests.
func init() {
	if len(os.Args) > 2 && os.Args[1] == cursorShellCommand {
		os.Exit(runCursorShell(os.Args[2], os.Args[3:]))
	}
}

func cursorLoaderArgs(args []string) bool {
	return len(args) == 5 && args[0] == "-O" && args[1] == "extglob" && args[2] == "-c" && args[3] == cursorCommandLoader && args[4] == "--"
}

func runCursorShell(configPath string, args []string) int {
	var config cursorShellConfig
	data, err := os.ReadFile(configPath)
	if err != nil || json.Unmarshal(data, &config) != nil {
		fmt.Fprintln(os.Stderr, "Orbit's Auto sandbox could not load its launcher; the command did not run.")
		return 126
	}
	sandbox := config.sandbox()
	var payload []byte
	if cursorLoaderArgs(args) {
		// Read through EOF, not just the first NUL: additional bytes must fail closed.
		payload, err = io.ReadAll(io.LimitReader(os.NewFile(5, "command"), (1<<20)+1))
		if err != nil || len(payload) == 0 || len(payload) > 1<<20 || !utf8.Valid(payload) || payload[len(payload)-1] != 0 || bytes.Count(payload, []byte{0}) != 1 {
			fmt.Fprintln(os.Stderr, "Orbit's Auto sandbox could not identify the command payload; the command did not run.")
			return 126
		}
		cwd, _ := os.Getwd()
		key := cursorGrantKey{os.Getenv("CURSOR_CONVERSATION_ID"), cwd, string(payload[:len(payload)-1])}
		if autoEscapeAllowed(config.Socket, key) {
			return runCursorFreshCommand(key.Command, cwd)
		}
	}
	cmd := exec.Command(cursorBash(), args...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	// Snapshot invocations have no command/status fds. Preserve all three for loaders.
	if cursorLoaderArgs(args) {
		r, w, err := os.Pipe()
		if err != nil {
			return 126
		}
		defer r.Close()
		go func() { _, _ = w.Write(payload); _ = w.Close() }()
		cmd.ExtraFiles = []*os.File{os.NewFile(3, "snapshot"), os.NewFile(4, "status"), r}
	}
	sandbox.wrap(cmd)
	code := cursorShellExit(cmd.Run())
	if code != 0 {
		fmt.Fprintln(os.Stderr, "This command ran in Orbit's Auto sandbox, which blocks writes outside the workspace and other writable roots. If this command needs an outside write, request approval in Orbit.")
	}
	return code
}

func cursorShellExit(err error) int {
	return autoShellExit(err)
}

func runCursorFreshCommand(command, cwd string) int {
	// Drain and relay the snapshot as inert bytes. Never eval it, including its cwd.
	snapshot, err := io.ReadAll(io.LimitReader(os.NewFile(3, "snapshot"), (16<<20)+1))
	if err != nil || len(snapshot) > 16<<20 {
		return 126
	}
	cmd := exec.Command(cursorBash(), "--noprofile", "--norc", "-c", command)
	cmd.Dir = cwd
	cmd.Env = autoFreshShellEnv()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, os.Stdout, os.Stderr
	code := cursorShellExit(cmd.Run())
	status := os.NewFile(4, "status")
	_, _ = fmt.Fprintf(status, "__CURSOR_BASH_STATE_START__\n%s\n%s\n__CURSOR_BASH_STATE_END__\n", cwd, snapshot)
	_ = status.Close()
	return code
}
