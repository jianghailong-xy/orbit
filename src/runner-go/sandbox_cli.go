package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	xterm "github.com/charmbracelet/x/term"
	"github.com/coder/websocket"

	"orbit/mountfs"
)

// `orbit sandbox` (docs/sandbox-design.md §7.2, §8): the six control commands, which call the same routes as the
// sandbox tools (sandbox_tools.go), plus `exec` and `cp`, which speak the exec WebSocket's protocol v=1
// (src/apiserver/src/managed-runners/sandbox-exec-protocol.ts).
//
// Credential: the runner's (cliTransport), with X-Orbit-Session-Id when ORBIT_SESSION_ID names the session this
// process runs in, and none otherwise: run in the owner's own shell, a call is the owner's (S17). The session is
// attribution, not access (S9).

const sandboxHelp = `orbit sandbox — Orbit Cloud sandboxes: create, run commands in, copy to and from, stop

Usage:
  orbit sandbox create --purpose TEXT [--image REF] [--kind linux|android|windows|macos] [--profile PROFILE] [--cpu N] [--ttl-minutes N] [--seed checkout|none] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]
  orbit sandbox adb <id> [--port N]
  orbit sandbox screenshot <id> --out PATH
  orbit sandbox reset <id>
  orbit sandbox wake <id> [--ttl-minutes N] [--cpu N] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]
  orbit sandbox mount <id> [--read-only] [--exclude PATTERN]... [--local DIR]...
  orbit sandbox unmount <id>
  orbit sandbox expose <id> <port> [--command TEXT] [--cwd DIR] [--name TEXT] [--public] [--minutes N] [--json]
  orbit sandbox unexpose <id> <port> [--json]
  orbit sandbox list [--query TEXT] [--state STATE] [--mine] [--limit N] [--cursor TOKEN] [--summary] [--json]
  orbit sandbox extend <id> --minutes N [--json]
  orbit sandbox stop <id> [--json]
  orbit sandbox delete <id> [--json]
  orbit sandbox exec <id> [-t] [-w DIR] [--mount[=read-only]] [-- CMD [ARG...]]
  orbit sandbox cp <path> <id>:<dir>
  orbit sandbox cp <id>:<path> <dir>

An Android sandbox is an ephemeral emulator, a Windows sandbox an ephemeral Windows 11 machine whose commands run in
PowerShell 7, and a macOS sandbox an ephemeral macOS machine whose commands run in bash. A Linux sandbox is a machine on Orbit Cloud where you are root. A stopped one keeps its files for 30 days and
` + "`orbit sandbox wake`" + ` brings it back as it was. Run in a session, these commands act for that session;
run in your own shell, they act as you.

Run ` + "`orbit sandbox <command> --help`" + ` for one command's help.
`

const mountControlHelp = "  --mount MODE             Mount this session's worktree read-only or read-write once the sandbox runs.\n  --mount-exclude PATTERN  Hide matching worktree paths (repeatable).\n  --mount-local DIR        Back this worktree-relative directory with sandbox storage (repeatable).\n\n"

var sandboxActionHelp = map[string]string{
	"adb":        "orbit sandbox adb <id> [--port N] — connect local adb to the device until interrupted.\n",
	"reset":      "orbit sandbox reset <id> — discard apps and data, or a Windows or macOS machine's files and installed programs, and restore the clean snapshot.\n",
	"screenshot": "orbit sandbox screenshot <id> --out PATH — save an Android, Windows or macOS sandbox's display as a PNG.\n",
	"create": `orbit sandbox create — create a sandbox

Usage:
  orbit sandbox create --purpose TEXT [--image REF] [--kind linux|android|windows|macos] [--profile PROFILE] [--cpu N] [--ttl-minutes N] [--seed checkout|none] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]

Answers at once with the sandbox's id and state: RESOLVING (WAKING for a wake), or QUEUED with its position when
Orbit Cloud has no room. ` + "`orbit sandbox list`" + ` shows when it is RUNNING.

Flags:
  --purpose TEXT       Required. What you will do in the sandbox, in one short sentence (at most 200 characters),
                       for example "Run the apiserver pg specs for the canary fix". The owner sees it as the
                       sandbox's title.
  --kind linux|android|windows|macos
                       Create a Linux sandbox (default), an ephemeral Android emulator, an ephemeral Windows 11
                       machine, or an ephemeral macOS machine. Windows commands run in PowerShell 7, and its paths
                       are C:/work/.... macOS commands run in bash, and its paths are /Users/orbit/work/....
  --profile PROFILE    Android device profile: api36-phone (default) or api36-tablet. Windows profile: win11-dev,
                       the default and only one. macOS profile: macos26-dev, the default and only one.
  --image REF          Linux image to start from (default orbit-sandbox).
  --cpu N              Windows cores: 4 (default; 16 GiB of memory) or 2 (8 GiB). Linux cores, in steps of 0.5
                       (default 1). Memory follows at 4 GiB per core and disk at 8 GiB
                       per core: 2 cores have 8 GiB of memory, which the apiserver pg specs need (specs-only
                       compile), and a 16 GiB disk. A wake with more cpu grows the disk; none shrinks it. The largest
                       sandbox is set by this server's administrator (16 cores unless they changed it).
  --ttl-minutes N      Minutes before this run stops by itself (default 120; extend adds time up to 8 hours).
  --seed checkout|none checkout copies this session's checkout into /work (C:\work on Windows, /Users/orbit/work on macOS): whatever it holds,
                       a .env included, stays in the sandbox up to 30 days after it stops. none (the default) copies
                       nothing. To show a web app, leave --seed out and copy in only the files the app needs:
                       orbit guide sandbox has the recipe.
  --json               Compact JSON.

Refused in Plan and Don't Ask modes.
` + mountControlHelp + mountDescription + "\n",
	"wake": `orbit sandbox wake — wake a stopped Linux sandbox as it was. Android, Windows and macOS sandboxes are discarded on stop and never wake.

Usage:
  orbit sandbox wake <id> [--ttl-minutes N] [--cpu N] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]

Answers at once with the sandbox's id and state: RESOLVING (WAKING for a wake), or QUEUED with its position when
Orbit Cloud has no room. A wake does not reseed /work, and its services are not running: start them again.

Flags:
  --ttl-minutes N   Minutes before this run stops by itself.
  --cpu N           Cores for this run, in steps of 0.5; its memory follows at 4 GiB per core (a sandbox that
                    ran out of memory is woken with more cpu). More cpu grows its disk to 8 GiB per core, its
                    files kept; less cpu never shrinks it. Absent, as it was.
  --json            Compact JSON.

Refused in Plan and Don't Ask modes.
` + mountControlHelp + mountDescription + "\n",
	"mount":   "orbit sandbox mount <id> [--read-only] [--exclude PATTERN]... [--local DIR]... [--json]\n\nMount this session's worktree at /mnt/worktree. Plan and approval modes refuse writes.\n\n" + mountDescription + "\n",
	"unmount": "orbit sandbox unmount <id> [--json]\n\nEnd the sandbox's worktree mount. Any session of the account or its owner may unmount.\n",
	"expose": `orbit sandbox expose — expose a sandbox port on a live HTTPS preview URL

Usage:
  orbit sandbox expose <id> <port> [--command TEXT] [--cwd DIR] [--name TEXT] [--public] [--minutes N] [--json]

Bind any address including 127.0.0.1 and use a port 1024-65535 (7420 and 7421 are reserved). With --command, Orbit
starts the app, keeps it running with nothing attached and starts it again after each wake. Without it, start the app
yourself and verify it is listening with ` + "`orbit sandbox exec <id> -- curl localhost:<port>`" + `. Only the account's
owner can open the URL, signed in to Orbit, unless the answer says its visibility is public.

Flags:
  --command TEXT Shell command that starts the app on the port, in the foreground. One still starting after 60
                 seconds answers STARTING and keeps starting, for up to 180 seconds: orbit sandbox list shows when it
                 is LIVE, or FAILED and why. A sandbox supervises one preview command. It is stored as plain text and
                 shown to the owner: keep secrets in a file inside the sandbox instead.
  --cwd DIR      Absolute directory in the sandbox to run the command in (default /work).
  --name TEXT    Optional short label for this preview.
  --public       Ask the owner to confirm a card for public access (reports pendingPublicApproval until confirmed).
                 The server may refuse public access altogether (PREVIEW_PUBLIC_OFF).
  --minutes N    Minutes a public preview stays public once approved (default 1440, max 10080).
  --json         Compact JSON.

Refused in Plan and Don't Ask modes.
`,
	"unexpose": `orbit sandbox unexpose — close an exposed preview port and its active connections

Usage:
  orbit sandbox unexpose <id> <port> [--json]

Flags:
  --json   Compact JSON.

Refused in Plan and Don't Ask modes.
`,
	"list": `orbit sandbox list — this account's sandboxes, running and stopped, each with its purpose

Usage:
  orbit sandbox list [--query TEXT] [--state STATE] [--mine] [--limit N] [--cursor TOKEN] [--summary] [--json]

Lists this session's sandboxes first, then other active/queued, then stopped (wakeable), then failed or cancelled, newest first
within each group. A sandbox waiting for room on Orbit Cloud shows QUEUED (position N) as its state, and "waiting since"
the time it joined the queue where a running sandbox shows its stop time. It waits until room frees unless it is stopped.
--json prints the server's fields as they are.

Flags:
  --query TEXT     Filter by purpose, image, or exact sandbox id.
  --state STATE    Filter by state: active, wakeable, or a specific state (RUNNING, STOPPED, QUEUED, CANCELLED, FAILED, ...).
  --mine           Only sandboxes running for this session.
  --limit N        Maximum sandboxes to return (default 20, max 100).
  --cursor TOKEN   Opaque cursor from a previous page's nextCursor.
  --summary        Compact rows, the page held to the size sandbox_list answers with by default.
  --json           Compact JSON.
`,
	"extend": `orbit sandbox extend — add minutes to a running sandbox's time to live

Usage:
  orbit sandbox extend <id> --minutes N [--json]

Flags:
  --minutes N   Minutes to add; refused past 8 hours for this run.
  --json        Compact JSON.
`,
	"stop": `orbit sandbox stop — stop a sandbox. Linux files stay until the purge date, or are discarded if it has not run yet (cancelled). Android apps and data are discarded.

Usage:
  orbit sandbox stop <id> [--json]

Flags:
  --json   Compact JSON.
`,
	"delete": `orbit sandbox delete — delete a sandbox and its storage

Usage:
  orbit sandbox delete <id> [--json]

Stops it if it runs. Nothing can be woken afterwards.

Flags:
  --json   Compact JSON.
`,
	"exec": `orbit sandbox exec — a shell, or one command, in a sandbox

Usage:
  orbit sandbox exec <id> [-t] [-w DIR] [--mount[=read-only]]
  orbit sandbox exec <id> [-t] [-w DIR] [--mount[=read-only]] -- CMD [ARG...]

With no command: an interactive login shell on a terminal, in /work when it exists; on Windows, an interactive pwsh
in C:\work; on macOS, an interactive login shell in /Users/orbit/work. With one: the command, with this process's stdin forwarded, and no terminal unless -t. The exit status
is the command's. On Windows, use cmd /c for batch files.

A sandbox that is queued for room, starting, waking or still copying its checkout is waited for, up to 2 hours, then
the command runs. One that is stopped or failed is refused at once.

A command outlives a lost connection: this client reattaches for up to 10 minutes, and the sandbox kills a command
no client reattached to in that time. When it cannot say how the command ended, exec exits 255 and says why:
  "the command was killed after 10 minutes without a client"
  "connection to the sandbox lost; the command's state is unknown"
  "the sandbox ran out of memory and stopped; wake it with more cpu (memory follows cpu)"
With a read-write worktree mount, exec reports the command's exit only once every change it made through the mount
is on the runner. It names any change the runner refused, and exits 255 instead of 0 when some changes did not reach
the worktree.

Flags:
  -t       A terminal (pty) for the command.
  --mount[=read-only]   Mount the session worktree for this command.
  -w DIR   The directory it runs in: an absolute path in the sandbox, C:/work on Windows, /Users/orbit/work on macOS.
` + mountDescription + "\n",
	"cp": `orbit sandbox cp — copy files or a directory into or out of a sandbox

Usage:
  orbit sandbox cp <path> <id>:<dir>     into the sandbox: <path> lands in <dir> (made if missing)
  orbit sandbox cp <id>:<path> <dir>     out of the sandbox: <path> lands in <dir> (made if missing)

A sandbox path is absolute, or drive-absolute in a Windows sandbox (<id>:C:/work/out.txt). macOS paths are POSIX absolute, as in <id>:/Users/orbit/work/out.txt. At most 4 GiB either way. A copy out refuses to replace what is already in <dir>.

The sandbox is untrusted, so a copy out keeps only regular files, directories and links that stay inside <dir>.
It refuses absolute paths, "..", devices and links pointing out, and stops at 4 GiB or 1,000,000 entries while it
reads. On Windows it also refuses drive letters, "\", reserved names (CON, NUL...) and names that differ only in
case; on macOS, names that differ only in case. A refused copy writes nothing.
`,
}

var sandboxCLICapabilities = []cliCapabilitySpec{
	{
		Tool:  "sandbox_create",
		Argv:  []string{"orbit", "sandbox", "create"},
		Usage: "orbit sandbox create --purpose TEXT [--image REF] [--kind linux|android|windows|macos] [--profile PROFILE] [--cpu N] [--ttl-minutes N] [--seed checkout|none] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]",
		Arguments: []string{"--purpose <text> (required)", "--kind linux|android|windows|macos", "--profile <profile>", "--image <ref>", "--cpu <cores>", "--ttl-minutes <n>",
			"--seed checkout|none", "--mount <mode>", "--mount-exclude <pattern>", "--mount-local <dir>", "--json"},
		Mutates: true,
	},
	{
		Tool:      "sandbox_wake",
		Argv:      []string{"orbit", "sandbox", "wake"},
		Usage:     "orbit sandbox wake <id> [--ttl-minutes N] [--cpu N] [--mount MODE] [--mount-exclude PATTERN] [--mount-local DIR] [--json]",
		Arguments: []string{"[id] (required)", "--ttl-minutes <n>", "--cpu <cores>", "--mount <mode>", "--mount-exclude <pattern>", "--mount-local <dir>", "--json"},
		Mutates:   true,
	},
	{Tool: "sandbox_mount", Argv: []string{"orbit", "sandbox", "mount"}, Usage: "orbit sandbox mount <id> [--read-only] [--exclude PATTERN]... [--local DIR]... [--json]", Arguments: []string{"[id] (required)", "--read-only", "--exclude <pattern>", "--local <dir>", "--json"}, Mutates: true},
	{Tool: "sandbox_unmount", Argv: []string{"orbit", "sandbox", "unmount"}, Usage: "orbit sandbox unmount <id> [--json]", Arguments: []string{"[id] (required)", "--json"}, Mutates: true},
	{
		Tool:      "sandbox_expose",
		Argv:      []string{"orbit", "sandbox", "expose"},
		Usage:     "orbit sandbox expose <id> <port> [--command TEXT] [--cwd DIR] [--name TEXT] [--public] [--minutes N] [--json]",
		Arguments: []string{"[id] (required)", "[port] (required, 1024-65535)", "--command <text>", "--cwd <dir>", "--name <text>", "--public (sets visibility=public)", "--minutes <n> (sets publicMinutes)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "sandbox_unexpose",
		Argv:      []string{"orbit", "sandbox", "unexpose"},
		Usage:     "orbit sandbox unexpose <id> <port> [--json]",
		Arguments: []string{"[id] (required)", "[port] (required, 1024-65535)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "sandbox_list",
		Argv:      []string{"orbit", "sandbox", "list"},
		Usage:     "orbit sandbox list [--query TEXT] [--state STATE] [--mine] [--limit N] [--cursor TOKEN] [--summary] [--json]",
		Arguments: []string{"--query <text>", "--state <state>", "--mine", "--limit <n>", "--cursor <token>", "--summary (compact rows held under the tool result budget, as sandbox_list answers by default)", "--json"},
	},
	{
		Tool:      "sandbox_extend",
		Argv:      []string{"orbit", "sandbox", "extend"},
		Usage:     "orbit sandbox extend <id> --minutes N [--json]",
		Arguments: []string{"[id] (required)", "--minutes <n> (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "sandbox_stop",
		Argv:      []string{"orbit", "sandbox", "stop"},
		Usage:     "orbit sandbox stop <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
	{
		Tool:      "sandbox_delete",
		Argv:      []string{"orbit", "sandbox", "delete"},
		Usage:     "orbit sandbox delete <id> [--json]",
		Arguments: []string{"[id] (required)", "--json"},
		Mutates:   true,
	},
}

// cmdSandboxCLI is `orbit sandbox <command>`. exec answers with the command's exit status as a *cliExitError.
func cmdSandboxCLI(args []string, in io.Reader, out, errW io.Writer) error {
	if len(args) == 0 || args[0] == "--help" || args[0] == "-h" || args[0] == "help" {
		if len(args) > 1 && args[0] == "help" {
			h, ok := sandboxActionHelp[args[1]]
			if !ok {
				return fmt.Errorf("unknown command %q", args[1])
			}
			_, err := fmt.Fprint(out, h)
			return err
		}
		_, err := fmt.Fprint(out, sandboxHelp)
		return err
	}
	action := args[0]
	h, known := sandboxActionHelp[action]
	if !known {
		return fmt.Errorf("unknown command %q\n\n%s", action, sandboxHelp)
	}
	// exec's own flags end at `--`: what follows is the command's, --help included.
	before := args[1:]
	if action == "exec" {
		if i := sandboxArgIndex(before, "--"); i >= 0 {
			before = before[:i]
		}
	}
	if wantsHelp(before) {
		_, err := fmt.Fprint(out, h)
		return err
	}
	switch action {
	case "adb", "reset", "screenshot":
		return cmdSandboxAndroid(action, args[1:], out, errW)
	case "exec":
		// exec's own failures exit 255, as a lost connection does: any other status is the command's.
		opts, err := parseSandboxExecArgs(args[1:])
		if err != nil {
			return &cliExitError{code: sandboxExecFailed, err: fmt.Errorf("orbit sandbox exec: %w", err)}
		}
		t, err := cliTransport()
		if err != nil {
			return &cliExitError{code: sandboxExecFailed, err: fmt.Errorf("orbit sandbox exec: %w", err)}
		}
		if opts.mount != "" && mountfs.Supported() == nil {
			// A mount is local work on this runner: a sandbox that takes none says so first. A machine that serves no
			// mount refuses it in the runner's job service, with no server call.
			if _, err := sandboxKindCheck(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), opts.id, "mount"); err != nil {
				return &cliExitError{code: sandboxExecFailed, err: fmt.Errorf("orbit sandbox exec: %w", err)}
			}
		}
		waitSandboxStarted(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), opts.id, errW)
		hold, err := holdCommandMount(opts, errW)
		if err != nil {
			return &cliExitError{code: sandboxExecFailed, err: err}
		}
		if hold != nil {
			defer hold.Close()
		}
		code := runSandboxExec(newSandboxExecClient(t, opts.id, in, out, errW), opts)
		if hold != nil {
			if lost, derr := hold.Drain(errW); derr != nil {
				fmt.Fprintln(errW, "orbit sandbox exec: draining the worktree mount failed:", derr)
				if code == 0 {
					code = sandboxExecFailed
				}
			} else if lost && code == 0 {
				code = sandboxExecFailed
			}
		}
		if code == 0 {
			return nil
		}
		return &cliExitError{code: code}
	case "cp":
		return cmdSandboxCopyCLI(args[1:], errW)
	}
	return cmdSandboxControlCLI(action, args[1:], out)
}

// sandboxStartingStates are the states exec waits through before it runs a command. SEEDING is one although the server
// takes commands in it: until the checkout is copied, /work is not what the command expects.
var sandboxStartingStates = map[string]bool{
	"QUEUED": true, "RESOLVING": true, "PROVISIONING": true, "UNPACKING": true, "STARTING": true, "SEEDING": true, "WAKING": true,
}

// waitSandboxStarted returns once sandbox id is no longer starting, saying on errW that it waits, and again if the
// sandbox then has to queue for room. It judges nothing: whatever the sandbox went to, the exec that follows is what
// runs or is refused, in the server's words. The server's deadlines end each of these states but QUEUED, which has none
// (docs/sandbox-design.md §16.4): sandboxSeedWatchLimit ends that wait.
func waitSandboxStarted(t *Transport, session, id string, errW io.Writer) {
	sandbox := &sandboxSeeder{caller: sandboxCaller{t: t, session: session}, id: id}
	deadline := time.Now().Add(sandboxSeedWatchLimit)
	waiting, queued := false, false
	for ; time.Now().Before(deadline); time.Sleep(sandboxSeedPollEvery) {
		state, err := sandbox.readState(context.Background())
		if err != nil && waiting {
			continue // one failed read, a deploy's handover say, does not end the wait
		}
		if err != nil || !sandboxStartingStates[state] {
			return
		}
		if !waiting || state == "QUEUED" && !queued {
			waiting, queued = true, state == "QUEUED"
			fmt.Fprintf(errW, "orbit sandbox exec: the sandbox is %s; the command runs once it has started\n", state)
		}
	}
}

func sandboxArgIndex(words []string, word string) int {
	for i, w := range words {
		if w == word {
			return i
		}
	}
	return -1
}

// cmdSandboxControlCLI is create, wake, list, extend, stop and delete: the sandbox tools' calls (runSandboxTool).
func cmdSandboxControlCLI(action string, args []string, out io.Writer) error {
	fs := newCLIFlagSet("orbit sandbox " + action)
	jsonOut := fs.Bool("json", false, "emit compact JSON")
	purpose := fs.String("purpose", "", "")
	kind := fs.String("kind", "", "")
	profile := fs.String("profile", "", "")
	image := fs.String("image", "", "")
	seed := fs.String("seed", "", "")
	cpu := fs.Float64("cpu", 0, "")
	ttl := fs.Int("ttl-minutes", 0, "")
	minutes := fs.Int("minutes", 0, "")
	query := fs.String("query", "", "")
	state := fs.String("state", "", "")
	mine := fs.Bool("mine", false, "")
	limit := fs.Int("limit", 0, "")
	cursor := fs.String("cursor", "", "")
	summary := fs.Bool("summary", false, "")
	mount := fs.String("mount", "", "")
	ro := fs.Bool("read-only", false, "")
	previewName := fs.String("name", "", "")
	public := fs.Bool("public", false, "")
	command := fs.String("command", "", "")
	cwd := fs.String("cwd", "", "")
	var excludes, locals stringList
	fs.Var(&excludes, "exclude", "")
	fs.Var(&locals, "local", "")
	fs.Var(&excludes, "mount-exclude", "")
	fs.Var(&locals, "mount-local", "")
	allowed := map[string][]string{
		"mount":    {"json", "read-only", "exclude", "local"},
		"unmount":  {"json"},
		"expose":   {"json", "command", "cwd", "name", "public", "minutes"},
		"unexpose": {"json"},
		"create":   {"json", "purpose", "kind", "profile", "image", "seed", "cpu", "ttl-minutes", "mount", "mount-exclude", "mount-local"},
		"wake":     {"json", "ttl-minutes", "cpu", "mount", "mount-exclude", "mount-local"},
		"list":     {"json", "query", "state", "mine", "limit", "cursor", "summary"},
		"extend":   {"json", "minutes"},
		"stop":     {"json"},
		"delete":   {"json"},
	}[action]
	id, rest := peelLeadingID(args)
	if err := fs.Parse(rest); err != nil {
		return err
	}
	needsID := action != "create" && action != "list"
	needsPort := action == "expose" || action == "unexpose"
	if id == "" && needsID && fs.NArg() > 0 {
		id = fs.Arg(0)
		if err := fs.Parse(fs.Args()[1:]); err != nil {
			return err
		}
	}
	var portStr string
	if needsPort && fs.NArg() > 0 {
		portStr = fs.Arg(0)
		if err := fs.Parse(fs.Args()[1:]); err != nil {
			return err
		}
	}
	if err := rejectTrailing(fs); err != nil {
		return err
	}
	if needsID && id == "" {
		return fmt.Errorf("orbit sandbox %s needs the sandbox's id", action)
	}
	if !needsID && id != "" {
		return fmt.Errorf("orbit sandbox %s takes no id (got %q)", action, id)
	}
	toolArgs := map[string]interface{}{}
	if id != "" {
		toolArgs["id"] = id
	}
	if needsPort {
		if portStr == "" {
			return fmt.Errorf("orbit sandbox %s needs a port (1024-65535)", action)
		}
		port, err := strconv.Atoi(strings.TrimSpace(portStr))
		if err != nil || port < 1024 || port > 65535 {
			return fmt.Errorf("orbit sandbox %s: port must be an integer from 1024 to 65535 (got %q)", action, portStr)
		}
		toolArgs["port"] = port
	}
	var refused error
	fs.Visit(func(f *flag.Flag) {
		ok := false
		for _, name := range allowed {
			ok = ok || name == f.Name
		}
		if !ok && refused == nil {
			refused = fmt.Errorf("orbit sandbox %s does not take --%s", action, f.Name)
		}
	})
	if refused != nil {
		return refused
	}
	if flagWasSet(fs, "mount") {
		toolArgs["mount"] = *mount
	}
	if action == "mount" {
		toolArgs["readOnly"] = *ro
		if excludes != nil {
			toolArgs["exclude"] = excludes
		}
		if locals != nil {
			toolArgs["local"] = locals
		}
	} else {
		if excludes != nil {
			toolArgs["mountExclude"] = excludes
		}
		if locals != nil {
			toolArgs["mountLocal"] = locals
		}
	}
	if action == "create" {
		if strings.TrimSpace(*purpose) == "" {
			return errors.New("orbit sandbox create needs --purpose: " + sandboxPurposeAdvice)
		}
		toolArgs["purpose"] = *purpose
		if flagWasSet(fs, "kind") {
			toolArgs["kind"] = *kind
		}
		if flagWasSet(fs, "profile") {
			toolArgs["profile"] = *profile
		}
	}
	if flagWasSet(fs, "image") {
		toolArgs["image"] = *image
	}
	if flagWasSet(fs, "seed") {
		if *seed != "checkout" && *seed != "none" {
			return fmt.Errorf("--seed is checkout or none, not %q", *seed)
		}
		toolArgs["seed"] = *seed
	}
	if flagWasSet(fs, "cpu") {
		toolArgs["cpu"] = *cpu
	}
	if flagWasSet(fs, "ttl-minutes") {
		toolArgs["ttlMinutes"] = *ttl
	}
	if flagWasSet(fs, "minutes") {
		if action == "expose" {
			toolArgs["publicMinutes"] = *minutes
		} else {
			toolArgs["minutes"] = *minutes
		}
	}
	if action == "expose" {
		if strings.TrimSpace(*previewName) != "" {
			toolArgs["name"] = strings.TrimSpace(*previewName)
		}
		if *public {
			toolArgs["visibility"] = "public"
		}
		if flagWasSet(fs, "command") {
			toolArgs["command"] = *command
		}
		if flagWasSet(fs, "cwd") {
			toolArgs["cwd"] = *cwd
		}
	}
	if (action == "expose" || action == "unexpose") && !previewCLIOffered() {
		return errors.New(previewsOffMessage)
	}
	if flagWasSet(fs, "query") {
		toolArgs["query"] = *query
	}
	if flagWasSet(fs, "state") {
		toolArgs["state"] = *state
	}
	if flagWasSet(fs, "mine") {
		toolArgs["mine"] = *mine
	}
	if flagWasSet(fs, "limit") {
		toolArgs["limit"] = *limit
	}
	if flagWasSet(fs, "cursor") {
		toolArgs["cursor"] = *cursor
	}
	t, err := cliTransport()
	if err != nil {
		return err
	}
	if *summary {
		// The page sandbox_list answers by default: compact rows held under the tool result budget.
		text, _, err := boundedSandboxList(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), toolArgs)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(out, strings.TrimRight(text, "\n"))
		return err
	}
	data, err := runSandboxTool(t, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), "sandbox_"+action, toolArgs)
	if err != nil {
		return err
	}
	if !*jsonOut {
		if line := sandboxQueuedLine(action, data); line != "" {
			_, err := fmt.Fprintln(out, line)
			return err
		}
		if line := sandboxExposePendingLine(action, data); line != "" {
			_, err := fmt.Fprintln(out, line)
			return err
		}
		if action == "list" {
			sandboxListQueuedForReading(data)
		}
	}
	raw, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return writeCLIRawJSON(out, raw, *jsonOut)
}

// sandboxQueued reads a sandbox's place in the no-room queue from its view (docs/sandbox-design.md §16.5): whether it
// is QUEUED, its position, and since when it has waited. Since S35 nothing says when it stops waiting: it waits until
// room frees or it is stopped.
func sandboxQueued(view map[string]interface{}) (position int, since string, queued bool) {
	if state, _ := view["state"].(string); state != "QUEUED" {
		return 0, "", false
	}
	n, _ := view["queuePosition"].(float64)
	since, _ = view["queuedAt"].(string)
	return int(n), sandboxQueueTime(since), true
}

// sandboxQueueTime is a time as the queue's sentences say it: ISO 8601 in UTC, to the second.
func sandboxQueueTime(at string) string {
	if parsed, err := time.Parse(time.RFC3339Nano, at); err == nil {
		return parsed.UTC().Format("2006-01-02T15:04:05Z")
	}
	return at
}

// sandboxQueuedLine is what create and wake print for a receipt that says QUEUED, and "" for any other.
func sandboxQueuedLine(action string, data interface{}) string {
	view, _ := data.(map[string]interface{})
	if action != "create" && action != "wake" || view == nil {
		return ""
	}
	position, _, queued := sandboxQueued(view)
	if !queued {
		return ""
	}
	id, _ := view["id"].(string)
	// Held for a reason that is not room: the server's sentence says it.
	if hold, _ := view["hold"].(string); hold != "" {
		message, _ := view["message"].(string)
		return fmt.Sprintf("%s `orbit sandbox stop %s` stops waiting.", message, id)
	}
	return fmt.Sprintf("Sandbox %s is queued (position %d): Orbit Cloud has no room for it right now. It starts when room frees; "+
		"`orbit sandbox list` shows when it is RUNNING, and `orbit sandbox stop %s` stops waiting.", id, position, id)
}

func sandboxExposePendingLine(action string, data interface{}) string {
	if action != "expose" || !previewPendingPublicApproval(data) {
		return ""
	}
	top, _ := data.(map[string]interface{})
	preview, _ := top["preview"].(map[string]interface{})
	urlStr, _ := preview["url"].(string)
	return fmt.Sprintf("Preview %s is owner-only for now (pendingPublicApproval: true): the owner must confirm a card before public access is turned on.", urlStr)
}

// sandboxListQueuedForReading rewrites a list for a person: a queued sandbox's state says its position, and where a
// running one has its stop time it says since when it has waited. `--json` prints the list as the server sent it.
func sandboxListQueuedForReading(data interface{}) {
	list, _ := data.(map[string]interface{})
	rows, _ := list["sandboxes"].([]interface{})
	for _, row := range rows {
		view, _ := row.(map[string]interface{})
		if position, since, queued := sandboxQueued(view); queued {
			view["state"] = fmt.Sprintf("QUEUED (position %d)", position)
			view["stopsAt"] = "waiting since " + since
		}
	}
}

// ---- exec -----------------------------------------------------------------------------------------------------------

const (
	sandboxExecProtocol = "1"
	// sandboxReattachWindow is how long a client tries to reattach to a command whose connection it lost: the
	// supervisor kills a command no client reattached to in as long (§8).
	sandboxReattachWindow = 10 * time.Minute
	// sandboxExecQuietLimit: the apiserver pings every 30 s, so a connection quiet this long is taken for lost.
	sandboxExecQuietLimit = 90 * time.Second
	// sandboxExecFailed is exec's exit status when it cannot give the command's own.
	sandboxExecFailed = 255

	sandboxExecLostMessage        = "connection to the sandbox lost; the command's state is unknown"
	sandboxExecUnattachedMessage  = "the command was killed after 10 minutes without a client"
	sandboxExecOutOfMemoryMessage = "the sandbox ran out of memory and stopped; wake it with more cpu (memory follows cpu)"
	sandboxExecStoppedMessage     = "the sandbox stopped while the command ran"
	sandboxExecGoneMessage        = "the sandbox was not found: it was deleted, or this Orbit server has no sandboxes"
)

// The exec protocol's message kinds: the first byte of every WebSocket message.
const (
	sandboxKindStdin   = 0
	sandboxKindStdout  = 1
	sandboxKindStderr  = 2
	sandboxKindControl = 3
)

type sandboxExecOptions struct {
	mount string
	id    string
	argv  []string // nil: a login shell
	tty   bool
	cwd   string
}

// parseSandboxExecArgs reads `<id> [-t] [-w dir] [-- cmd…]`: the id and flags in any order before `--`.
func parseSandboxExecArgs(args []string) (sandboxExecOptions, error) {
	var opts sandboxExecOptions
	before := args
	if i := sandboxArgIndex(args, "--"); i >= 0 {
		before, opts.argv = args[:i], append([]string{}, args[i+1:]...)
		if len(opts.argv) == 0 {
			return opts, errors.New("nothing follows --: give the command after it, or leave -- out for a shell")
		}
	}
	fs := newCLIFlagSet("orbit sandbox exec")
	var mount string
	fs.BoolFunc("mount", "", func(value string) error {
		if value == "true" {
			value = mountRW
		}
		var err error
		mount, err = mountMode(value)
		return err
	})
	tty := fs.Bool("t", false, "")
	dir := fs.String("w", "", "")
	id, rest := peelLeadingID(before)
	if err := fs.Parse(rest); err != nil {
		return opts, err
	}
	if id == "" && fs.NArg() > 0 {
		id = fs.Arg(0)
		if err := fs.Parse(fs.Args()[1:]); err != nil {
			return opts, err
		}
	}
	if fs.NArg() > 0 {
		return opts, fmt.Errorf("unexpected %q: put the command after --, as in orbit sandbox exec <id> -- %s", fs.Arg(0), strings.Join(fs.Args(), " "))
	}
	if id == "" {
		return opts, errors.New("orbit sandbox exec needs the sandbox's id")
	}
	if flagWasSet(fs, "w") && !strings.HasPrefix(*dir, "/") && !sandboxWindowsDrive.MatchString(*dir) {
		return opts, fmt.Errorf("-w %q: the directory is an absolute path in the sandbox, or drive-absolute in a Windows sandbox (C:/work)", *dir)
	}
	opts.mount = mount
	opts.id, opts.cwd = id, *dir
	opts.tty = *tty || opts.argv == nil
	return opts, nil
}

// sandboxDialError is an upgrade the apiserver refused with an HTTP status.
type sandboxDialError struct {
	status  int
	code    string
	message string
}

func (e *sandboxDialError) Error() string {
	if e.message != "" {
		return e.message
	}
	return fmt.Sprintf("the sandbox exec was refused with HTTP %d", e.status)
}

// sandboxTerminal is the local terminal an interactive exec runs on.
type sandboxTerminal interface {
	makeRaw() (restore func(), err error)
	size() (rows, cols int, ok bool)
}

// sandboxExecClient runs one exec, or one copy, against one sandbox. Every field a test replaces is here.
type sandboxExecClient struct {
	// dial opens the exec WebSocket with query q; onPing is called for each ping the apiserver sends.
	dial func(ctx context.Context, q url.Values, onPing func()) (*websocket.Conn, error)
	// stopReason reads why the sandbox stopped and the failure its row records ("" when it cannot).
	stopReason     func(ctx context.Context) (reason, failure string)
	stdin          io.Reader
	stdout, stderr io.Writer
	terminal       sandboxTerminal // nil: stdin is not a terminal
	window         time.Duration
	quiet          time.Duration
	now            func() time.Time
	sleep          func(time.Duration)
	backoff        func(attempt int) time.Duration
	resizeEvery    time.Duration
	// commandIDFile, when set, is where the command's id is written once the sandbox names it: the runner reads it
	// to kill a bg_run {sandbox} job's command by its id (envSandboxCommandIDFile).
	commandIDFile string
	// onCommandID, when set, is told the command's id once the sandbox names it: a landing step kills it by that id
	// when its limits or a stop end the step (landing_step_sandbox.go).
	onCommandID func(id string)
}

// newSandboxExecClient is the client `orbit sandbox exec` and `cp` use: the runner's credential, with this process's
// session when it runs in one (S9, S17).
func newSandboxExecClient(t *Transport, id string, in io.Reader, out, errW io.Writer) *sandboxExecClient {
	c := newSandboxExecClientFor(t, id, strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")), in, out, errW)
	c.commandIDFile = strings.TrimSpace(os.Getenv(envSandboxCommandIDFile))
	return c
}

// newSandboxExecClientFor is the same client for a named session: the runner's own calls, the seed and the kill of a
// bg_run {sandbox} job, which run in the runner rather than in the session's environment.
func newSandboxExecClientFor(t *Transport, id, session string, in io.Reader, out, errW io.Writer) *sandboxExecClient {
	base := strings.TrimRight(t.baseURL, "/") + "/api/sandboxes/" + url.PathEscape(id) + "/exec"
	c := &sandboxExecClient{
		stdin: in, stdout: out, stderr: errW,
		window: sandboxReattachWindow, quiet: sandboxExecQuietLimit,
		now: time.Now, sleep: time.Sleep, backoff: sandboxBackoff, resizeEvery: 250 * time.Millisecond,
	}
	c.dial = func(ctx context.Context, q url.Values, onPing func()) (*websocket.Conn, error) {
		header := http.Header{}
		header.Set("Authorization", "Bearer "+t.token)
		header.Set(runnerCLIVersionHeader, version)
		setManagedInstanceHeaders(header)
		t.setCaller(header)
		for k, v := range sessionHeader(session) {
			header.Set(k, v)
		}
		dctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		conn, resp, err := websocket.Dial(dctx, base+"?"+q.Encode(), &websocket.DialOptions{
			HTTPClient: &http.Client{},
			HTTPHeader: header,
			OnPingReceived: func(context.Context, []byte) bool {
				if onPing != nil {
					onPing()
				}
				return true
			},
		})
		if err != nil {
			if resp != nil && resp.StatusCode != http.StatusSwitchingProtocols {
				return nil, sandboxRefusalOf(resp)
			}
			return nil, err
		}
		conn.SetReadLimit(4 << 20)
		return conn, nil
	}
	c.stopReason = func(ctx context.Context) (string, string) {
		data, err := runSandboxTool(t, session, "sandbox_list", map[string]interface{}{"query": id, "limit": 1})
		if err != nil {
			return "", ""
		}
		return sandboxStopReasonIn(data, id)
	}
	if f, ok := in.(*os.File); ok && xterm.IsTerminal(f.Fd()) {
		c.terminal = osTerminal{fd: f.Fd(), out: os.Stdout.Fd()}
	}
	return c
}

// sandboxRefusalOf reads a refused upgrade's answer: {statusCode, message, code?} (answerUpgrade).
func sandboxRefusalOf(resp *http.Response) *sandboxDialError {
	e := &sandboxDialError{status: resp.StatusCode}
	if resp.Body != nil {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		var answer struct {
			Code    string `json:"code"`
			Message any    `json:"message"`
		}
		if json.Unmarshal(body, &answer) == nil {
			e.code = answer.Code
			if m, ok := answer.Message.(string); ok {
				e.message = m
			}
		} else {
			e.message = strings.TrimSpace(string(body))
		}
	}
	return e
}

// sandboxStopReasonIn finds the sandbox's stopReason, and the failure its row records, in a sandbox_list answer. An
// Android or Windows sandbox that stopped unasked is listed, PURGED, for a day after its stop.
func sandboxStopReasonIn(data interface{}, id string) (string, string) {
	list, _ := data.(map[string]interface{})["sandboxes"].([]interface{})
	for _, item := range list {
		row, _ := item.(map[string]interface{})
		if rowID, _ := row["id"].(string); rowID == id {
			reason, _ := row["stopReason"].(string)
			failure, _ := row["failure"].(string)
			return reason, failure
		}
	}
	return "", ""
}

// sandboxBackoff is the wait before reattach attempt n: 1 s, doubling, at most 15 s.
func sandboxBackoff(attempt int) time.Duration {
	d := time.Second << min(attempt, 4)
	return min(d, 15*time.Second)
}

// osTerminal is this process's own terminal.
type osTerminal struct{ fd, out uintptr }

func (o osTerminal) makeRaw() (func(), error) {
	state, err := xterm.MakeRaw(o.fd)
	if err != nil {
		return func() {}, err
	}
	return func() { _ = xterm.Restore(o.fd, state) }, nil
}

func (o osTerminal) size() (int, int, bool) {
	cols, rows, err := xterm.GetSize(o.out)
	if err != nil || rows <= 0 || cols <= 0 {
		if cols, rows, err = xterm.GetSize(o.fd); err != nil || rows <= 0 || cols <= 0 {
			return 0, 0, false
		}
	}
	return min(rows, 65535), min(cols, 65535), true
}

// sandboxStdinChunk is one read of this process's stdin; eof marks its end.
type sandboxStdinChunk struct {
	data []byte
	eof  bool
}

// sandboxExecState is what one exec carries from connection to connection.
type sandboxExecState struct {
	commandID string
	offset    int64
	stdin     chan sandboxStdinChunk
	carry     *sandboxStdinChunk // a chunk a lost connection did not take
	eofSent   bool
	// restart is why the server said it closed, when it closed 1012 (a deploy's apiserver handover).
	restart  string
	lastSeen atomic.Int64 // unix nanoseconds of the last message or ping
	conn     atomic.Pointer[websocket.Conn]
	// progressed is set when a connection brings more than its upgrade: output, or the apiserver's heartbeat ping
	// (sent only while the sandbox still runs). An attach's own `started` echo and an `error` before a 1011 are not
	// progress. Only progress lets a later loss start a new reattach window: a relay that accepts each attach and
	// drops it at once must not keep the client reattaching for ever.
	progressed atomic.Bool
	lostAt     time.Time // when the connection was lost with no progress since; zero before the first loss
	attempts   int       // reattach attempts since lostAt, for the backoff
}

// sandboxSessionEnd is how one connection ended: the command's end (done, with the status to exit with), or lost.
type sandboxSessionEnd struct {
	done bool
	code int
}

func (c *sandboxExecClient) fail(message string) int {
	fmt.Fprintln(c.stderr, "orbit sandbox exec: "+message)
	return sandboxExecFailed
}

// runSandboxExec runs opts' command (or a shell) and returns the status to exit with: the command's own, or 255
// with what happened on stderr.
func runSandboxExec(c *sandboxExecClient, opts sandboxExecOptions) int {
	return runSandboxExecUntil(context.Background(), c, opts)
}

// runSandboxExecUntil is runSandboxExec ending when ctx does: it stops relaying and reattaching and answers 255. The
// command itself runs on in the sandbox until the caller kills it by its id (killSandboxCommand).
func runSandboxExecUntil(parent context.Context, c *sandboxExecClient, opts sandboxExecOptions) int {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	q := url.Values{"v": {sandboxExecProtocol}, "op": {"run"}}
	for _, word := range opts.argv {
		q.Add("argv", word)
	}
	if opts.tty {
		q.Set("tty", "1")
		if c.terminal != nil {
			if rows, cols, ok := c.terminal.size(); ok {
				q.Set("rows", strconv.Itoa(rows))
				q.Set("cols", strconv.Itoa(cols))
			}
		}
		if term := os.Getenv("TERM"); regexp.MustCompile(`^[A-Za-z0-9._+-]{1,64}$`).MatchString(term) {
			q.Set("term", term)
		}
	} else {
		q.Set("tty", "0")
	}
	if opts.cwd != "" {
		q.Set("cwd", opts.cwd)
	}
	s := &sandboxExecState{stdin: make(chan sandboxStdinChunk, 1)}
	s.lastSeen.Store(c.now().UnixNano())
	conn, err := c.dial(ctx, q, func() { s.lastSeen.Store(c.now().UnixNano()) })
	if err != nil {
		return c.fail(c.refusalMessage(ctx, err, false))
	}
	if opts.tty && c.terminal != nil {
		restore, err := c.terminal.makeRaw()
		if err == nil {
			defer restore()
		}
		go c.watchSize(ctx, s)
	}
	go c.readStdin(s)
	for {
		end := c.session(ctx, conn, s, opts.tty)
		if end.done {
			return end.code
		}
		if ctx.Err() != nil {
			return sandboxExecFailed
		}
		if s.commandID == "" {
			// Lost before the command was named: there is nothing to reattach to.
			return c.fail(s.lostMessage())
		}
		if s.progressed.Swap(false) || s.lostAt.IsZero() {
			s.lostAt, s.attempts = c.now(), 0
		}
		var code int
		if conn, code = c.reattach(ctx, s); conn == nil {
			return code
		}
	}
}

// refusalMessage says what a refused or failed dial means. reattaching is true for an attach.
func (c *sandboxExecClient) refusalMessage(ctx context.Context, err error, reattaching bool) string {
	var refused *sandboxDialError
	if !errors.As(err, &refused) {
		return "could not reach the sandbox: " + err.Error()
	}
	switch {
	case refused.status == http.StatusConflict && refused.code == "SANDBOX_NOT_RUNNING" && reattaching:
		return c.stoppedMessage(ctx, "", "")
	case refused.status == http.StatusNotFound && refused.code == "SANDBOX_EXEC_UNKNOWN_COMMAND":
		return sandboxExecLostMessage
	case refused.status == http.StatusNotFound:
		return sandboxExecGoneMessage
	}
	return refused.Error()
}

// lostMessage is what a lost connection means, with the server's own words when it said why it closed: a deploy's
// apiserver handover closes 1012, "The apiserver is stopping: reattach".
func (s *sandboxExecState) lostMessage() string {
	if s.restart != "" {
		return sandboxExecLostMessage + " (the server restarted: " + s.restart + ")"
	}
	return sandboxExecLostMessage
}

// stoppedMessage is what a client says of a command its sandbox stopped under: out of memory has its own words, and
// any other stop names its reason and the failure recorded for it when they are known.
func (c *sandboxExecClient) stoppedMessage(ctx context.Context, stopReason, failure string) string {
	if stopReason == "" && c.stopReason != nil {
		stopReason, failure = c.stopReason(ctx)
	}
	switch {
	case stopReason == "OUT_OF_MEMORY":
		return sandboxExecOutOfMemoryMessage
	case stopReason == "":
		return sandboxExecStoppedMessage
	}
	if failure = strings.TrimSuffix(strings.TrimSpace(failure), "."); failure != "" {
		return sandboxExecStoppedMessage + " (" + stopReason + ": " + failure + ")"
	}
	return sandboxExecStoppedMessage + " (" + stopReason + ")"
}

// reattach dials op=attach until it holds a connection, for up to the window from s.lostAt: a connection that is
// upgraded and lost again before it made progress does not restart the window. It returns nil and the status to exit
// with when it gives up.
func (c *sandboxExecClient) reattach(ctx context.Context, s *sandboxExecState) (*websocket.Conn, int) {
	for ; ; s.attempts++ {
		left := c.window - c.now().Sub(s.lostAt)
		if left <= 0 {
			return nil, c.fail(s.lostMessage())
		}
		c.sleep(min(c.backoff(s.attempts), left))
		q := url.Values{"v": {sandboxExecProtocol}, "op": {"attach"}, "id": {s.commandID}, "offset": {strconv.FormatInt(s.offset, 10)}}
		conn, err := c.dial(ctx, q, func() {
			s.lastSeen.Store(c.now().UnixNano())
			s.progressed.Store(true)
		})
		if err == nil {
			s.attempts++
			s.lastSeen.Store(c.now().UnixNano())
			return conn, 0
		}
		var refused *sandboxDialError
		if errors.As(err, &refused) {
			switch {
			case refused.status == http.StatusTooManyRequests, refused.status == http.StatusRequestTimeout, refused.status >= 500:
				continue // the 8 attachments, a stopping apiserver, a gateway between two
			default:
				return nil, c.fail(c.refusalMessage(ctx, err, true))
			}
		}
	}
}

// session relays one connection until the command ends or the connection is lost.
func (c *sandboxExecClient) session(ctx context.Context, conn *websocket.Conn, s *sandboxExecState, tty bool) sandboxSessionEnd {
	sctx, cancel := context.WithCancel(ctx)
	writerDone := make(chan struct{})
	defer func() {
		cancel()
		_ = conn.CloseNow()
		<-writerDone
		s.conn.Store(nil)
	}()
	s.conn.Store(conn)
	if tty && c.terminal != nil {
		if rows, cols, ok := c.terminal.size(); ok {
			c.sendResize(sctx, conn, rows, cols)
		}
	}
	go func() {
		defer close(writerDone)
		c.pumpStdin(sctx, conn, s)
	}()
	go c.watchQuiet(sctx, conn, s)

	var refusal string
	for {
		_, data, err := conn.Read(sctx)
		if err != nil {
			if refusal != "" && websocket.CloseStatus(err) == websocket.StatusNormalClosure {
				return sandboxSessionEnd{done: true, code: c.fail(refusal)}
			}
			var cerr websocket.CloseError
			if errors.As(err, &cerr) && cerr.Code == websocket.StatusServiceRestart {
				s.restart = strings.TrimSpace(cerr.Reason)
			}
			return sandboxSessionEnd{}
		}
		s.lastSeen.Store(c.now().UnixNano())
		if len(data) == 0 {
			continue
		}
		payload := data[1:]
		switch data[0] {
		case sandboxKindStdout, sandboxKindStderr:
			w := c.stdout
			if data[0] == sandboxKindStderr {
				w = c.stderr
			}
			s.progressed.Store(true)
			if _, err := w.Write(payload); err != nil {
				return sandboxSessionEnd{done: true, code: c.fail("writing the output: " + err.Error())}
			}
			s.offset += 5 + int64(len(payload))
		case sandboxKindControl:
			var m struct {
				Type       string `json:"type"`
				ID         string `json:"id"`
				Offset     *int64 `json:"offset"`
				Code       *int   `json:"code"`
				Reason     string `json:"reason"`
				Message    string `json:"message"`
				StopReason string `json:"stopReason"`
				Failure    string `json:"failure"`
			}
			if json.Unmarshal(payload, &m) != nil {
				continue
			}
			switch m.Type {
			case "started":
				s.commandID = m.ID
				if m.Offset != nil {
					s.offset = *m.Offset
				}
				c.noteCommandID(m.ID)
			case "exit":
				code := sandboxExecFailed
				if m.Code != nil {
					code = *m.Code
				}
				return sandboxSessionEnd{done: true, code: code}
			case "killed":
				message := m.Message
				switch m.Reason {
				case "KILLED_UNATTACHED":
					message = sandboxExecUnattachedMessage
				case "SANDBOX_STOPPED":
					message = c.stoppedMessage(ctx, m.StopReason, m.Failure)
				}
				if message == "" {
					message = "the command was killed"
				}
				fmt.Fprintln(c.stderr, "orbit sandbox exec: "+message)
				code := sandboxExecFailed
				if m.Code != nil {
					code = *m.Code
				}
				return sandboxSessionEnd{done: true, code: code}
			case "error":
				// The end when the socket then closes 1000; a 1011 after it is a lost connection to reattach.
				refusal = m.Message
			}
		}
	}
}

// noteCommandID writes the command's id where the runner reads it (commandIDFile), replacing it atomically so a reader
// never sees half of one.
func (c *sandboxExecClient) noteCommandID(id string) {
	if c.onCommandID != nil && id != "" {
		c.onCommandID(id)
	}
	if c.commandIDFile == "" || id == "" {
		return
	}
	tmp := c.commandIDFile + ".tmp"
	if err := os.WriteFile(tmp, []byte(id), 0o600); err != nil {
		fmt.Fprintln(c.stderr, "orbit sandbox exec: could not record the command's id: "+err.Error())
		return
	}
	if err := os.Rename(tmp, c.commandIDFile); err != nil {
		fmt.Fprintln(c.stderr, "orbit sandbox exec: could not record the command's id: "+err.Error())
	}
}

// readStdin forwards this process's stdin, chunk by chunk, to whichever connection is open.
func (c *sandboxExecClient) readStdin(s *sandboxExecState) {
	if c.stdin == nil {
		s.stdin <- sandboxStdinChunk{eof: true}
		return
	}
	buf := make([]byte, 32<<10)
	for {
		n, err := c.stdin.Read(buf)
		if n > 0 {
			s.stdin <- sandboxStdinChunk{data: append([]byte(nil), buf[:n]...)}
		}
		if err != nil {
			s.stdin <- sandboxStdinChunk{eof: true}
			return
		}
	}
}

// pumpStdin sends stdin on conn until it ends or conn fails; a chunk conn did not take waits for the next one. An
// end already sent is sent again on a new connection, since the old one may have lost it (a second is harmless).
func (c *sandboxExecClient) pumpStdin(ctx context.Context, conn *websocket.Conn, s *sandboxExecState) {
	if s.eofSent {
		_ = conn.Write(ctx, websocket.MessageBinary, []byte{sandboxKindStdin})
		return
	}
	for {
		var chunk sandboxStdinChunk
		if s.carry != nil {
			chunk = *s.carry
		} else {
			select {
			case chunk = <-s.stdin:
			case <-ctx.Done():
				return
			}
		}
		if err := conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindStdin}, chunk.data...)); err != nil {
			s.carry = &chunk
			return
		}
		s.carry = nil
		if chunk.eof {
			s.eofSent = true
			return
		}
	}
}

// watchQuiet takes a connection that has said nothing, not even a ping, for the quiet limit for lost.
func (c *sandboxExecClient) watchQuiet(ctx context.Context, conn *websocket.Conn, s *sandboxExecState) {
	tick := time.NewTicker(min(c.quiet/3, 10*time.Second))
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if c.now().Sub(time.Unix(0, s.lastSeen.Load())) > c.quiet {
				_ = conn.CloseNow()
				return
			}
		}
	}
}

func (c *sandboxExecClient) sendResize(ctx context.Context, conn *websocket.Conn, rows, cols int) {
	msg, _ := json.Marshal(map[string]interface{}{"type": "resize", "rows": rows, "cols": cols})
	_ = conn.Write(ctx, websocket.MessageBinary, append([]byte{sandboxKindControl}, msg...))
}

// watchSize sends the terminal's new size whenever it changes (a poll: SIGWINCH has no Windows twin).
func (c *sandboxExecClient) watchSize(ctx context.Context, s *sandboxExecState) {
	rows, cols, _ := c.terminal.size()
	tick := time.NewTicker(c.resizeEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			r, k, ok := c.terminal.size()
			if !ok || (r == rows && k == cols) {
				continue
			}
			rows, cols = r, k
			if conn := s.conn.Load(); conn != nil {
				c.sendResize(ctx, conn, rows, cols)
			}
		}
	}
}
