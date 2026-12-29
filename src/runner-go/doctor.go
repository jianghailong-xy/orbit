package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// engineSpec describes one coding-CLI engine the runner can drive. The bin names
// (claude/codex/kimi/opencode/antigravity) match runtimeProvider's provider constants, so the
// runtime pre-flight can look them up directly.
type engineSpec struct {
	name       string   // display name, e.g. "Claude Code"
	bin        string   // the engine's name, and its executable on PATH unless exe says otherwise
	exe        string   // the executable when it is not named after the engine: agy, for antigravity
	installCmd string   // recommended install, run via `sh -c` (PowerShell on Windows) when the user consents
	updateCmd  string   // in-place update run periodically by engineUpdateLoop; empty => re-run installCmd (idempotent)
	installAlt string   // alternative shown if the default install is declined/fails
	loginArgs  []string // interactive sign-in argv
	// latestURL names the newest published version in a few kilobytes, so it can be asked before
	// every update. It has to be the same channel the updater follows, or the two disagree
	// forever: Claude publishes both `stable` (2.1.221 today) and `latest` (2.1.228), and
	// `claude update` takes `latest`. latestField is the JSON field holding it; empty means the
	// response body is the bare version string.
	latestURL   string
	latestField string
	// loginRemoteFlag switches that sign-in to a device-code flow for a machine whose
	// browser the user can't reach. Empty when the default flow already works remotely.
	loginRemoteFlag string
	// loginHeadless is the sign-in for a machine with no browser at hand — printed in
	// reports and after a failed interactive sign-in.
	loginHeadless string
	// npmPackage is the npm package an engine is installed from on Windows when npm installed it, which is how
	// Orbit updates such an install there (engineUpdateCommand). Empty for an engine npm does not install.
	npmPackage string
	// apiKeyEnv is set for an engine Orbit runs on an API key alone, never on a sign-in: the
	// variable the key is read from. Such an engine counts as signed in when the key is there,
	// and has no sign-in command for anyone to run.
	apiKeyEnv string
}

// executable is the name the runner execs for this engine.
func (s engineSpec) executable() string {
	if s.exe != "" {
		return s.exe
	}
	return s.bin
}

func (s engineSpec) loginCmd() string {
	return strings.TrimSpace(s.executable() + " " + strings.Join(s.loginArgs, " "))
}

// loginArgvFor picks the sign-in argv to run on this machine: the device-code
// variant when we're somewhere the browser can't reach back (SSH / no desktop)
// and the CLI advertises the flag, else the default flow.
func (s engineSpec) loginArgvFor(binPath string) []string {
	if s.loginRemoteFlag == "" || !remoteMachine() || !supportsLoginFlag(binPath, s, nil) {
		return s.loginArgs
	}
	return append(append([]string{}, s.loginArgs...), s.loginRemoteFlag)
}

// loginHint is the one-line sign-in guidance shown in reports: the interactive
// command plus the headless alternative for a background service.
func (s engineSpec) loginHint() string {
	if s.apiKeyEnv != "" || len(s.loginArgs) == 0 {
		return s.loginHeadless
	}
	return s.loginCmd() + "   (headless: " + s.loginHeadless + ")"
}

// codexInstallAlt is the by-hand install offered when `npm install -g @openai/codex` fails —
// usually because npm itself is missing, so the alternative must need neither npm nor, off
// macOS, brew. OpenAI's own standalone installer (README: "Mac or Linux install script")
// puts a release binary in ~/.local/bin.
func codexInstallAlt(goos string) string {
	if goos == "darwin" {
		return "brew install codex   (macOS)"
	}
	if goos == "windows" {
		// OpenAI's standalone Windows installer: a release codex.exe under %LOCALAPPDATA%, no Node needed.
		return "irm https://chatgpt.com/codex/install.ps1 | iex"
	}
	return "curl -fsSL https://chatgpt.com/codex/install.sh | sh"
}

// engineSpecs is this machine's engine table.
var engineSpecs = engineSpecsFor(runtime.GOOS)

// windowsNpmInstall is an npm-installed engine's install and update on Windows. Optional dependencies are asked for
// by name: an npm that skipped them left Codex without its platform binary ("Missing optional dependency"), which
// is an engine that is installed and cannot start.
func windowsNpmInstall(pkg string) string {
	return strings.Join(append([]string{"npm install -g " + pkg + "@latest --include=optional"}, openCodeNpmFlags(pkg)...), " ")
}

// openCodeNpmFlags is what npm must be told besides to install either OpenCode package, and nothing for any other.
// OpenCode's install script is what puts its binary in place, and npm 12 runs the install scripts it is told to allow
// and no others. And opencode-ai (OpenCode 1) and @opencode/cli (OpenCode 2) both install the command `opencode`,
// which npm does not take from one package for another without --force. OpenCode's own updater passes both.
func openCodeNpmFlags(pkg string) []string {
	if pkg != "opencode-ai" && pkg != "@opencode/cli" {
		return nil
	}
	return []string{"--allow-scripts=" + pkg, "--force"}
}

// engineSpecsFor is the engine table for one operating system. On Windows every install and update command line
// runs under PowerShell (installerCommand), and each engine is installed the way its vendor documents for Windows:
// a PowerShell installer where there is one (Claude Code, Kimi Code, Antigravity), else npm (Codex, OpenCode).
func engineSpecsFor(goos string) []engineSpec {
	windows := goos == "windows"
	pick := func(other, onWindows string) string {
		if windows {
			return onWindows
		}
		return other
	}
	return []engineSpec{
		{
			name:          "Claude Code",
			bin:           providerClaude,
			installCmd:    pick("curl -fsSL https://claude.ai/install.sh | bash", "irm https://claude.ai/install.ps1 | iex"),
			updateCmd:     "claude update",
			installAlt:    "npm install -g @anthropic-ai/claude-code",
			latestURL:     "https://downloads.claude.ai/claude-code-releases/latest",
			loginArgs:     []string{"auth", "login"},
			loginHeadless: "claude setup-token",
		},
		{
			name:       "Codex",
			bin:        providerCodex,
			installCmd: pick("npm install -g @openai/codex", windowsNpmInstall("@openai/codex")),
			// `codex update` updates whichever install is on PATH (standalone or npm global).
			// Falling back to installCmd instead would run `npm i -g`, which targets `npm prefix
			// -g` regardless of what PATH actually resolves — silently upgrading a copy the runner
			// never execs (root: standalone ~/.local/bin wins over the npm global), and failing
			// with EACCES when the service user doesn't own that prefix. On Windows an npm-installed
			// Codex is updated with npm instead (engineUpdateCommand), which asks for its platform binary.
			updateCmd:  "codex update",
			installAlt: codexInstallAlt(goos),
			npmPackage: "@openai/codex",
			// npm is where `codex update` reads its own newest version from, standalone install or not.
			latestURL:   "https://registry.npmjs.org/@openai/codex/latest",
			latestField: "version",
			loginArgs:   []string{"login"},
			// Plain `codex login` finishes on http://localhost:1455/auth/callback — a port on
			// *this* machine, so approving the URL from a laptop's browser leaves the CLI
			// waiting forever. `--device-auth` prints a code instead and works anywhere.
			loginRemoteFlag: "--device-auth",
			loginHeadless:   "codex login --device-auth",
		},
		{
			name:       "Kimi Code",
			bin:        providerKimi,
			installCmd: pick("curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash", "irm https://code.kimi.com/kimi-code/install.ps1 | iex"),
			// `kimi update` deliberately becomes a read-only/manual hint without a
			// TTY. The runner updater is unattended, so repeat the official
			// idempotent installer instead (engineupdate.go's empty-command fallback).
			updateCmd:  "",
			installAlt: "npm install -g @moonshot-ai/kimi-code",
			// The same endpoint the installer resolves against, asked directly — which is also the
			// one that has been timing out and failing silently, so being able to say "we couldn't
			// even ask" is worth as much here as the version itself.
			latestURL:     "https://code.kimi.com/kimi-code/latest",
			loginArgs:     []string{"login"},
			loginHeadless: "kimi login",
		},
		{
			name: "OpenCode",
			bin:  providerOpenCode,
			// OpenCode has no PowerShell installer; on Windows its documented installs are npm, Scoop and Chocolatey.
			installCmd: pick("curl -fsSL https://opencode.ai/install | bash", windowsNpmInstall("@opencode/cli")),
			// With --major for the step from OpenCode 1 to OpenCode 2 (openCodeNeedsMajorFlag).
			updateCmd:  "opencode upgrade",
			installAlt: pick("npm install -g @opencode/cli", "scoop install opencode"),
			// OpenCode 2's package. opencode-ai is OpenCode 1 alone and stopped at 1.19.6, so a runner that
			// asked it for the newest version never left OpenCode 1, nor updated an OpenCode 2 it had.
			npmPackage:    "@opencode/cli",
			latestURL:     "https://registry.npmjs.org/@opencode/cli/latest",
			latestField:   "version",
			loginArgs:     []string{"auth", "login"},
			loginHeadless: "opencode auth login",
		},
		{
			name: "Antigravity",
			bin:  providerAntigravity,
			exe:  agyExecutable,
			// The official installer puts agy in ~/.local/bin, already on the service PATH. It also runs
			// `agy install`, which appends a PATH line to ~/.bashrc and ~/.profile
			// (docs/antigravity-runtime-contract.md §6.4). On Windows it puts agy.exe in %LOCALAPPDATA%\agy\bin,
			// which is on the service PATH too (engineInstallerDirs).
			installCmd: pick("curl -fsSL https://antigravity.google/cli/install.sh | bash", "irm https://antigravity.google/cli/install.ps1 | iex"),
			// Updates in place and unattended, which the AGY_CLI_DISABLE_AUTO_UPDATE every Orbit session
			// runs with does not stop (§6.2): the binary changes when this updater runs, between sessions,
			// and not behind a running one. --gemini_dir keeps the updater's state out of ~/.gemini.
			updateCmd:  agyUpdateCmd(goos),
			installAlt: "download agy from https://antigravity.google/cli and put it on PATH",
			// The manifest the installer and the updater read.
			latestURL:   "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/" + goos + "_" + runtime.GOARCH + ".json",
			latestField: "version",
			// A key, or the runner's Google sign-in, which is made from Orbit and only on Linux
			// (antigravity_google_login.go): `orbit doctor` has no sign-in of its own to offer.
			apiKeyEnv:     "GEMINI_API_KEY",
			loginHeadless: "set GEMINI_API_KEY in the runner's environment or give the session a Gemini API key — or, on a Linux runner, sign in to Google from Orbit",
		},
		{
			name:          "DeepSeek Harness",
			bin:           providerDsh,
			installCmd:    dshInstallDescription,
			updateCmd:     dshInstallDescription,
			installAlt:    "install DeepSeek Harness from Orbit or run orbit doctor",
			apiKeyEnv:     "ORBIT_DSH_API_KEY",
			loginHeadless: "connect a DeepSeek API key in Orbit; only a real model request validates it",
		},
		{
			name:          "Pi",
			bin:           providerPi,
			installCmd:    piInstallDescription,
			updateCmd:     piInstallDescription,
			installAlt:    "install Pi from Orbit or run orbit doctor",
			loginHeadless: piSignInHint,
		},
		{
			name: "Cursor CLI",
			bin:  providerCursor,
			exe:  cursorEntryPoint,
			// The runner fetches and unpacks the pinned build itself, into Orbit's own version directory
			// (cursor_install.go), and never runs Cursor's installer or `agent update`.
			installCmd: cursorInstallDescription,
			updateCmd:  cursorInstallDescription,
			installAlt: "run `orbit doctor` on this runner",
			// No sign-in argv: the Default account signs in under Orbit's own directory, never the user's
			// ~/.config/cursor (docs/cursor-runtime-contract.md §16.2).
			loginHeadless: cursorLoginHint(),
		},
		{
			name: "Grok Build",
			bin:  providerGrok,
			exe:  grokExecutable,
			installCmd: pick(
				"curl -fsSL https://x.ai/cli/unified/install.sh | bash",
				"irm https://x.ai/cli/unified/install.ps1 | iex",
			),
			updateCmd: pick(
				"curl -fsSL https://x.ai/cli/unified/install.sh | bash",
				"irm https://x.ai/cli/unified/install.ps1 | iex",
			),
			installAlt:    "npm install -g @xai-official/grok",
			npmPackage:    "@xai-official/grok",
			latestURL:     "https://registry.npmjs.org/@xai-official%2fgrok/latest",
			latestField:   "version",
			loginArgs:     []string{"login", "--device-auth"},
			loginHeadless: "grok login --device-auth",
		},
	}
}

// agyUpdateCmd is `agy update`, pointed at a Gemini directory of the runner's own, quoted for the shell the
// command line runs in (installerCommand).
func agyUpdateCmd(goos string) string {
	dir := filepath.Join(machineHome(), "antigravity", "updater")
	if goos == "windows" {
		return agyExecutable + " " + powershellQuote("--gemini_dir="+dir) + " update"
	}
	return agyExecutable + " --gemini_dir=" + shellQuote(dir) + " update"
}

// powershellQuote is s as one PowerShell argument: single-quoted, in which only a quote is special, written twice.
func powershellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// authState is a tri-state sign-in probe result.
type authState int

const (
	authUnknown authState = iota // couldn't determine — show a hint, never fail
	authNo                       // the CLI reports it is signed out
	authYes                      // the CLI reports it is signed in
)

// engineHealth is the result of checking one engine on this machine.
type engineHealth struct {
	spec          engineSpec
	installed     bool
	path          string // where the binary was found (dir used for the PATH check)
	version       string
	auth          authState
	authSource    string
	planUsage     *PlanUsage
	onServicePath bool // found on the background service's baked PATH (not just the shell's)
	installError  string
	// Kimi only: the site its own login is on (kimi_region.go), "" when there is none.
	kimiRegion string
	// OpenCode only: `opencode auth list` listed no key at all (probeOpenCodeAuth).
	openCodeNoKey bool
	// Pi only: the runner's own Pi configuration holds no credential at all (piOwnKeyless).
	piNoKey bool
	// Claude Code only: doctor's region check found Claude's connection to Anthropic in a region Anthropic does
	// not offer Claude in (doctorRegion). Its line says so, and doctor suggests no sign-in for it.
	regionBlocked bool
	// Whether rg resolves in the shell this engine runs a session's commands in (doctor_rg.go). Doctor's alone.
	rg engineRg
}

// serviceLoginPath reconstructs the PATH the background service runs with, the
// same way setupService bakes it: the user's login PATH plus the directories the
// official engine installers use (see runnerEnginePath). A CLI that works
// in your shell but isn't here will spawn fine by hand yet fail under the service.
func serviceLoginPath() string {
	u, err := user.Current()
	if err != nil {
		return os.Getenv("PATH")
	}
	return runnerEnginePath(u.HomeDir, userLoginPath(u, os.Getenv("PATH")))
}

// lookPathIn finds an executable named bin within a PATH value, returning its full
// path. Unlike exec.LookPath it searches a supplied PATH, so doctor can ask "is this on
// the *service's* PATH" — and still find a binary just installed into ~/.local/bin,
// which the doctor process's own PATH may not include yet. On Windows it reads the
// PATH the Windows way: split on ";", and bin found as bin plus each PATHEXT extension
// (claude.exe, codex.cmd), as exec.LookPath does there.
func lookPathIn(bin, pathList string) (string, bool) {
	for _, dir := range splitPathList(pathList) {
		if dir == "" {
			continue
		}
		if full, ok := executableIn(dir, bin); ok {
			return full, true
		}
	}
	return "", false
}

func checkEngine(spec engineSpec, servicePath string) engineHealth {
	return checkEngineWith(spec, servicePath, false)
}

// checkEngineWith is checkEngine, which for storedAuth answers an Antigravity sign-in from its stored files alone
// (antigravityStoredAuth) rather than asking agy's /usage, which takes seconds: the engine probe's first answer, whose
// full one follows (engineHealthProbe.refreshLocked).
func checkEngineWith(spec engineSpec, servicePath string, storedAuth bool) engineHealth {
	h := engineHealth{spec: spec}
	if spec.bin == providerDsh {
		node, platformErr := dshPlatform()
		// No Node 26 is the install's to fix, as no CLI is (dsh_node.go): either way Harness is not
		// installed here yet, which is what offers the Install that fixes it.
		nodeMissing := errors.Is(platformErr, errDshNodeMissing)
		path, err := dshExecutableIn(dshVersionDir())
		if err != nil {
			if platformErr != nil && !nodeMissing {
				err = platformErr
			}
			h.installError = err.Error()
			return h
		}
		if nodeMissing {
			h.installError = platformErr.Error()
			return h
		}
		h.installed, h.path, h.onServicePath = true, path, true
		if platformErr != nil {
			h.installError = platformErr.Error()
			return h
		}
		if ver, ok := manifestEngineVersion(providerDsh, path); ok && (node == "" || isExecutableFile(node)) {
			h.version = ver
		} else {
			h.version, err = dshProbeVersion(node, path)
		}
		if err == nil && !dshVersionCompatible(h.version) {
			err = fmt.Errorf("DSH_VERSION_INCOMPATIBLE: DeepSeek Harness version incompatible: supported version is exactly %s", dshSupportedVersion)
		}
		if err != nil {
			h.installError = err.Error()
		}
		return h // Auth is unknown; neither an API key nor ACP authenticate proves login.
	}
	if spec.bin == providerPi {
		checkPi(&h)
		return h
	}
	if spec.bin == providerCursor {
		checkCursor(&h)
		return h
	}
	// Prefer the service PATH (what the runner uses; includes ~/.local/bin). Fall
	// back to the doctor's own PATH so a binary in an unusual dir still registers as
	// installed — just flagged as not on the service PATH.
	full, onSvc := lookPathIn(spec.executable(), servicePath)
	if !onSvc {
		if p, err := exec.LookPath(spec.executable()); err == nil {
			full = p
		}
	}
	if full == "" {
		return h
	}
	abs, err := filepath.Abs(full)
	if err != nil {
		abs = full
	}
	h.installed = true
	h.path = abs
	h.onServicePath = onSvc
	if ver, ok := manifestEngineVersion(spec.bin, abs); ok {
		h.version = ver
		if spec.bin == providerOpenCode {
			seedOpenCodeVersionCache(abs, ver)
		}
	} else {
		h.version = engineVersion(abs)
	}
	if spec.bin == providerAntigravity && storedAuth {
		h.auth, h.authSource = antigravityStoredAuth(nil)
	} else if spec.bin == providerAntigravity {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		h.auth, h.authSource, h.planUsage = probeAntigravityAuth(ctx, abs, nil)
	} else if spec.bin == providerOpenCode {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		h.auth, h.openCodeNoKey = probeOpenCodeAuth(ctx, abs, nil)
	} else {
		h.auth = probeAuth(spec.bin, abs)
	}
	if spec.bin == providerKimi && h.auth == authYes {
		h.kimiRegion = probeKimiLoginRegion(abs, nil)
	}
	return h
}

// engineVersionTimeout is how long a CLI gets to print its version. Five seconds was the number
// until 2026-11-13, when opencode's 214 MB binary measured 3.3–6.3 s just to answer on a loaded
// box — so the probe failed often enough that the machine could never be shown as current (the
// drift clock needs both versions to clear, engineupdate.go's driftSince) and every failure
// message about it lost its left-hand side.
const engineVersionTimeout = 20 * time.Second

// engineVersion runs `<binPath> --version` with a timeout so a wedged CLI can't hang
// `orbit doctor`. Returns "" if it errors.
func engineVersion(binPath string) string {
	ctx, cancel := context.WithTimeout(context.Background(), engineVersionTimeout)
	defer cancel()
	out, err := engineCommandContext(ctx, binPath, "--version").Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(firstLine(string(out)))
}

// engineStarts reports whether the CLI at binPath can be run at all — the question "installed"
// never asks, and the one a damaged install needs answered.
//
// `<bin> --version` exits 0 on every engine Orbit supports and prints nothing a caller needs, so
// it is the cheapest probe that separates a working CLI from a dead one. Anything else is the same
// answer: a non-zero status, or a signal — which is what macOS gives a native install it refuses
// to exec (exit 137, not a byte of output) — means this engine cannot run the session about to be
// spawned on it. A probe that never returns counts as no answer either.
func engineStarts(binPath string, timeout time.Duration) bool {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return engineCommandContext(ctx, binPath, "--version").Run() == nil
}

// probeAuth reports whether the engine is signed in, using each CLI's own
// non-interactive status command:
//
//	claude auth status  -> JSON {"loggedIn": bool}
//	codex login status  -> exit 0 when signed in, non-zero when signed out
//	kimi acp            -> initialize + authenticate JSON-RPC handshake
//
// Anything ambiguous (command errors, unexpected output) maps to authUnknown, so
// doctor never wrongly claims "signed out".
func probeAuth(bin, binPath string) authState {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return probeAuthIn(ctx, bin, binPath, nil)
}

// claudeStatusRefreshWindow is how near its expiry a Claude login's token may be before `claude auth
// status` is no longer asked about it. Within five minutes of expiring, or past it, the CLI refreshes
// the token as it starts any command, `auth status` included — but `auth status` does not wait for
// the refresh to land: it exits about two seconds after its own answer, and the probe kills it at
// ten. Against a fake token endpoint answering in 2.5s, the server rotated the refresh token and the
// CLI exited without writing the new one, leaving on disk a refresh token already spent: the login
// still reads Signed in, every usage read gets a 401, and the next refresh that is let finish signs
// it out (wikova, 2026-10-02, a probe every five minutes under a load of 35–45: Default and an
// account). Ten minutes is the CLI's five and the probe's own budget, with room to spare.
const claudeStatusRefreshWindow = 10 * time.Minute

// claudeStoredSignedIn reports whether the credentials the CLI stored for the Claude login env selects
// (nil: this process's own) answer "signed in" by themselves, so `claude auth status` is not run where
// it could start a refresh (claudeStatusRefreshWindow). A credentials file holding a refresh token
// does, whenever its access token expires: the CLI refreshes it on the next run that needs it, and
// empties the file if the server refuses. A login kept in the macOS Keychain, which leaves no file,
// does only while its token is inside the window. Everything else is still the CLI's to answer: a
// login with no refresh token, which nothing can refresh — signed out, or signed in some way only the
// CLI knows, an API key say — and one nothing could be read of.
//
// keychainUnreadable is that there was no file and the Keychain refused the read for any reason but
// having no such item: locked, or behind a dialog nobody is there to answer. The CLI reads the same
// Keychain, so `auth status` would answer signed out for a login that is there (long's Mac mini,
// 2026-12-12 to 12-18: Signed out on a login made in July and never touched).
func claudeStoredSignedIn(ctx context.Context, env []string) (signedIn, keychainUnreadable bool) {
	if env == nil {
		env = os.Environ()
	}
	dir, err := effectiveClaudeConfigDir(env, "")
	if err != nil {
		return false, false
	}
	if b, err := os.ReadFile(filepath.Join(dir, ".credentials.json")); err == nil {
		login, err := parseClaudeOAuthLogin(b)
		return err == nil && login.refreshable, false
	}
	if !claudeCredentialsUseKeychain {
		return false, false
	}
	b, err := keychainCredentials(ctx, claudeKeychainService(strings.TrimSpace(envValue(env, "CLAUDE_CONFIG_DIR"))))
	if err != nil {
		var exit *exec.ExitError
		return false, errors.As(err, &exit) && exit.ExitCode() != claudeKeychainNotFound
	}
	login, err := parseClaudeOAuthLogin(b)
	return err == nil && login.refreshable && login.expiresWithin(claudeStatusRefreshWindow, time.Now()), false
}

// claudeKeychainUnreadable is claudeStoredSignedIn's keychainUnreadable on its own, for the report of
// a login whose check came back unknown (EngineAccountReport.KeychainUnreadable).
func claudeKeychainUnreadable(env []string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_, unreadable := claudeStoredSignedIn(ctx, env)
	return unreadable
}

// probeAuthIn is probeAuth asked with env as the CLI's environment (nil: this process's own), so one
// account's config directory can be asked instead of the runner's — the same reason codexLoginStatus
// takes an env. Claude's answer is the one that has to be asked this way: its login lives in
// CLAUDE_CONFIG_DIR, so a probe without it would answer for Default whatever account was meant.
func probeAuthIn(ctx context.Context, bin, binPath string, env []string) authState {
	switch bin {
	case providerClaude:
		signedIn, keychainUnreadable := claudeStoredSignedIn(ctx, env)
		if signedIn {
			return authYes
		}
		// Not signed out: the login may be in the Keychain the CLI could not open either.
		if keychainUnreadable {
			return authUnknown
		}
		if isManagedLinuxImage() && !claudeHasLocalCredentialOrEnv(env) {
			return authNo
		}
		// `auth status` sends a stored login to Anthropic as it answers (claudeLoginBlocked): not while Claude's
		// connection is in a region Anthropic does not offer Claude in. Unknown is never read as signed out.
		if _, _, blocked := claudeLoginBlocked(ctx, envAsAgent(env)); blocked {
			return authUnknown
		}
		// Parse stdout regardless of exit code — the JSON carries the answer.
		cmd := engineCommandContext(ctx, binPath, "auth", "status")
		cmd.Env = claudeQuietEnv(env, envAsAgent(env))
		out, _ := cmd.Output()
		var s struct {
			LoggedIn *bool `json:"loggedIn"`
		}
		if json.Unmarshal(out, &s) != nil || s.LoggedIn == nil {
			return authUnknown
		}
		if *s.LoggedIn {
			return authYes
		}
		return authNo
	case providerCodex:
		// nil env is this process's own, which is what Default's answer is about; an account's own
		// directory arrives as a CODEX_HOME in env (codexSlotLoginStatus).
		return codexLoginStatus(ctx, binPath, env)
	case providerKimi:
		// Like Codex's: nil is this process's own home, Default; an account's arrives as a
		// KIMI_CODE_HOME in env (kimiSlotLoginStatus).
		return probeKimiACPAuth(ctx, binPath, env)
	case providerOpenCode:
		auth, _ := probeOpenCodeAuth(ctx, binPath, env)
		return auth
	case providerAntigravity:
		auth, _, _ := probeAntigravityAuth(ctx, binPath, env)
		return auth
	case providerGrok:
		return probeGrokAuth(ctx, binPath, env)
	}
	return authUnknown
}

// openCodeCountRe matches the totals `opencode auth list` closes each of its sections with:
// "2 credentials" under the auth store, "1 environment variable" under the provider keys it found
// in its environment.
var openCodeCountRe = regexp.MustCompile(`(?i)\b(\d+)\s+(?:credentials?|environment variables?)\b`)

// probeOpenCodeAuth asks `opencode auth list` for the provider keys OpenCode can use: those in its
// own auth store and those in its environment. Any key is a yes. None is still unknown, never
// no: OpenCode runs its own free models without one, and a key in its config file is not listed
// here — so noKey says only that the list came back empty. A failed or unfamiliar answer is
// unknown with noKey false. (Before 2026-11-17 a "0 credentials" anywhere made it unknown, so a
// key found in the environment, listed under its own "0 credentials" store, never read as one.)
func probeOpenCodeAuth(ctx context.Context, binPath string, env []string) (auth authState, noKey bool) {
	if isManagedLinuxImage() && !openCodeHasLocalCredentialOrEnv(env) {
		return authUnknown, true
	}
	// No repository plugin runs for a probe: OpenCode loads the .opencode/ of the directory it starts
	// in and of any above it up to the home directory, and OpenCode 2 (no --pure) runs their
	// plugins. Measured on 2.4.4, a plain `auth list` ran ~/.opencode/plugin and left a background
	// `opencode serve --service` behind; --standalone keeps the question in this process.
	args := []string{"auth", "list"}
	if openCodeMajorVersion(ctx, binPath) >= 2 {
		args = append(args, "--standalone")
	}
	if env == nil {
		env = os.Environ()
	}
	cmd := engineCommandContext(ctx, binPath, args...)
	cmd.Env = replaceEnv(env, map[string]string{"OPENCODE_DISABLE_PROJECT_CONFIG": "1"})
	// --standalone answers from a private `opencode serve --stdio` in a session of its own, and the CLI
	// waits for it without a limit. At the deadline the whole tree has to go: killing the CLI alone left
	// a server that had hung starting up behind, one per probe (26 on one host, 2026-12-21).
	configureSessionProcessTree(cmd)
	out, err := cmd.CombinedOutput()
	if err != nil {
		// A provider may be local/no-auth, and older OpenCode builds may not
		// support this probe. Never turn either case into a startup blocker.
		return authUnknown, false
	}
	matches := openCodeCountRe.FindAllStringSubmatch(stripANSI(string(out)), -1)
	if len(matches) == 0 {
		return authUnknown, false
	}
	for _, m := range matches {
		if strings.TrimLeft(m[1], "0") != "" {
			return authYes, false
		}
	}
	return authUnknown, true
}

// codexLoginStatus is probeAuth's codex question, asked with env as the CLI's environment (nil:
// this process's own) — so one Codex account's CODEX_HOME can be asked instead of the runner's.
func codexLoginStatus(ctx context.Context, binPath string, env []string) authState {
	if isManagedLinuxImage() && !codexHasLocalCredentialOrEnv(env) {
		return authNo
	}
	cmd := engineCommandContext(ctx, binPath, "login", "status")
	cmd.Env = env
	err := cmd.Run()
	if err == nil {
		return authYes
	}
	if ctx.Err() != nil {
		return authUnknown // killed at the deadline: a non-zero exit, but not an answer
	}
	if _, ok := err.(*exec.ExitError); ok {
		return authNo // ran and reported not-signed-in
	}
	return authUnknown // couldn't even run it
}

// kimiACPResponse is the small part of a JSON-RPC response needed by the auth
// probe. Kimi's ACP server may emit unrelated notifications, so the response ID
// is retained and matched rather than assuming the next JSON value is ours.
type kimiACPResponse struct {
	ID    json.RawMessage `json:"id"`
	Error *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func readKimiACPResponse(dec *json.Decoder, wantID int) (kimiACPResponse, error) {
	for {
		var response kimiACPResponse
		if err := dec.Decode(&response); err != nil {
			return kimiACPResponse{}, err
		}
		var id int
		if json.Unmarshal(response.ID, &id) == nil && id == wantID {
			return response, nil
		}
	}
}

// probeKimiACPAuth starts Kimi's non-interactive ACP endpoint and asks it to
// validate the login already stored on disk. The initialize/authenticate pair is
// the ACP-supported status check: authenticate returns -32000 only when login is
// required. Protocol, process, and other errors stay authUnknown so doctor never
// reports a false signed-out state. env is the CLI's environment (nil: this process's
// own), so one account's KIMI_CODE_HOME can be asked instead of the runner's.
func probeKimiACPAuth(ctx context.Context, binPath string, env []string) authState {
	if isManagedLinuxImage() && !kimiHasLocalCredentials(env) {
		return authNo
	}
	cmd := engineCommandContext(ctx, binPath, "acp")
	cmd.Env = env
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return authUnknown
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return authUnknown
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return authUnknown
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}()

	enc, dec := json.NewEncoder(stdin), json.NewDecoder(stdout)
	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": 1,
			"clientCapabilities": map[string]any{
				"fs": map[string]bool{"readTextFile": false, "writeTextFile": false},
			},
		},
	}); err != nil {
		return authUnknown
	}
	initialized, err := readKimiACPResponse(dec, 1)
	if err != nil || initialized.Error != nil {
		return authUnknown
	}

	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "authenticate",
		"params":  map[string]string{"methodId": "login"},
	}); err != nil {
		return authUnknown
	}
	authenticated, err := readKimiACPResponse(dec, 2)
	if err != nil {
		return authUnknown
	}
	if authenticated.Error == nil {
		return authYes
	}
	if authenticated.Error.Code == -32000 {
		return authNo
	}
	return authUnknown
}

// kimiACPLogout signs Kimi Code out through its non-interactive ACP endpoint (`logout` RPC) in env
// (nil: this process's own). Kimi Code CLI has no `kimi logout` subcommand; ACP's `logout` acquires
// the OAuth refresh lock, removes the stored token file, and deprovisions `managed:kimi-code` and
// its models and services from config.toml.
//
// `authenticate` is sent before `logout` even though we are signing out: Kimi Code's
// OAuthService.logout reads provider config without calling config.reload(), whereas
// authenticate's ensureReady() reloads config.toml first. Without that reload, a non-default
// region login (kimi.ai, stored under credentials/kimi-code-env-<hash>.json) resolves the default
// slot name instead and leaves its token file behind.
func kimiACPLogout(ctx context.Context, binPath string, env []string) error {
	cmd := engineCommandContext(ctx, binPath, "acp")
	cmd.Env = env
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return err
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}()

	readErr := func(err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if detail := firstLine(strings.TrimSpace(stderr.String())); detail != "" {
			return errors.New(detail)
		}
		return err
	}
	rpcErr := func(method string, code int, message string) error {
		if msg := firstLine(strings.TrimSpace(message)); msg != "" {
			return fmt.Errorf("%s failed (%d): %s", method, code, msg)
		}
		return fmt.Errorf("%s failed (%d)", method, code)
	}

	enc, dec := json.NewEncoder(stdin), json.NewDecoder(stdout)
	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params": map[string]any{
			"protocolVersion": 1,
			"clientCapabilities": map[string]any{
				"fs": map[string]bool{"readTextFile": false, "writeTextFile": false},
			},
		},
	}); err != nil {
		return err
	}
	initialized, err := readKimiACPResponse(dec, 1)
	if err != nil {
		return readErr(err)
	}
	if initialized.Error != nil {
		return rpcErr("initialize", initialized.Error.Code, initialized.Error.Message)
	}

	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "authenticate",
		"params":  map[string]string{"methodId": "login"},
	}); err != nil {
		return err
	}
	authenticated, err := readKimiACPResponse(dec, 2)
	if err != nil {
		return readErr(err)
	}
	// -32000 (Authentication required) is expected when already signed out; ensureReady() still
	// reloaded config.toml before failing, so continue to `logout` to clear any stale state.
	if authenticated.Error != nil && authenticated.Error.Code != -32000 {
		return rpcErr("authenticate", authenticated.Error.Code, authenticated.Error.Message)
	}

	if err := enc.Encode(map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "logout",
		"params":  map[string]any{},
	}); err != nil {
		return err
	}
	loggedOut, err := readKimiACPResponse(dec, 3)
	if err != nil {
		return readErr(err)
	}
	if loggedOut.Error != nil {
		return rpcErr("logout", loggedOut.Error.Code, loggedOut.Error.Message)
	}
	return nil
}

// installEngine asks for consent, then runs the recommended installer.
func installEngine(spec engineSpec, proxyVars []envVar) bool {
	if !confirm(fmt.Sprintf("\n%s is not installed. Install it now?\n  %s\n  [Y/n] ", spec.name, spec.installCmd), true) {
		return false
	}
	return runInstallCmd(spec, proxyVars)
}

// runInstallCmd executes the recommended installer via `sh -c` (so `curl | bash`
// works), streaming its output and injecting proxyVars into the environment.
// Returns true only when the command exits 0.
func runInstallCmd(spec engineSpec, proxyVars []envVar) bool {
	fmt.Printf("  running: %s\n", spec.installCmd)
	if spec.bin == providerDsh {
		engineInstall.mu.Lock()
		defer engineInstall.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), engineInstallTimeout)
		defer cancel()
		if err := installDsh(ctx, proxyVars); err != nil {
			fmt.Printf("  ✗ install failed (%s)\n", err)
			return false
		}
		return true
	}
	if spec.bin == providerPi {
		engineInstall.mu.Lock()
		defer engineInstall.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), engineInstallTimeout)
		defer cancel()
		if err := installPi(ctx, proxyVars); err != nil {
			fmt.Printf("  ✗ install failed (%s)\n", err)
			return false
		}
		return true
	}
	if spec.bin == providerCursor {
		engineInstall.mu.Lock()
		defer engineInstall.mu.Unlock()
		ctx, cancel := context.WithTimeout(context.Background(), engineInstallTimeout)
		defer cancel()
		if err := installCursor(ctx, proxyVars); err != nil {
			fmt.Printf("  ✗ install failed (%s)\n", err)
			return false
		}
		return true
	}
	cmd := installerCommand(context.Background(), spec.installCmd)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.Env = os.Environ()
	for _, v := range proxyVars {
		cmd.Env = append(cmd.Env, v.K+"="+v.V)
	}
	if err := cmd.Run(); err != nil {
		fmt.Printf("  ✗ install failed (%s)\n    try instead:  %s\n", firstLine(err.Error()), spec.installAlt)
		return false
	}
	return true
}

// remoteMachine reports whether the browser the user will approve the sign-in in
// is likely on a *different* machine than this one: an SSH session, or a Linux box
// with no desktop session. Sign-in flows that finish on a localhost callback can't
// complete there, however correct the printed URL looks.
func remoteMachine() bool {
	for _, k := range []string{"SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"} {
		if os.Getenv(k) != "" {
			return true
		}
	}
	// sudo strips SSH_*; on Linux a missing display server is the other giveaway.
	return runtime.GOOS == "linux" && os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == ""
}

// supportsLoginFlag asks the CLI's own sign-in help whether it knows the flag, so
// a runner still on an older build falls back to the default flow instead of dying
// on an unknown argument. env is the CLI's environment (nil: this process's own):
// even printing its help, codex writes helper binaries into its CODEX_HOME.
func supportsLoginFlag(binPath string, spec engineSpec, env []string) bool {
	return loginHelpMentions(binPath, spec, env, spec.loginRemoteFlag)
}

// loginHelpMentions is supportsLoginFlag for any flag of the sign-in — Kimi's `--region`.
func loginHelpMentions(binPath string, spec engineSpec, env []string, flag string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := engineCommandContext(ctx, binPath, append(append([]string{}, spec.loginArgs...), "--help")...)
	cmd.Env = env
	out, _ := cmd.CombinedOutput()
	return strings.Contains(string(out), flag)
}

// signInEngine asks for consent, then runs the CLI's sign-in with the terminal
// wired up so the user can complete the browser/device flow — picking the
// device-code variant when this machine's own browser isn't the one being used.
// Returns true when the sign-in command exits 0.
func signInEngine(spec engineSpec, binPath string) bool {
	args := spec.loginArgvFor(binPath)
	cmdLine := strings.TrimSpace(spec.executable() + " " + strings.Join(args, " "))
	note := "opens a URL you approve in any browser"
	if len(args) > len(spec.loginArgs) {
		note = "remote machine — approve the URL and enter the code in any browser"
	}
	if !confirm(fmt.Sprintf("\nSign in to %s now? (%s)\n  %s\n  [Y/n] ", spec.name, note, cmdLine), true) {
		return false
	}
	// Kimi's two sites keep separate accounts, and left to itself the CLI picks one (kimi_region.go).
	if spec.bin == providerKimi && interactive() && loginHelpMentions(binPath, spec, nil, "--region") {
		if region := askKimiRegion(); region != "" {
			args = append(args, "--region", region)
			cmdLine += " --region " + region
		}
	}
	fmt.Printf("  running: %s\n", cmdLine)
	cmd := engineCommand(binPath, args...)
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	if err := cmd.Run(); err != nil {
		fmt.Printf("  ✗ sign-in failed (%s)\n    try instead:  %s\n", firstLine(err.Error()), spec.loginHeadless)
		return false
	}
	return true
}

// doctorInteractive is interactive, for runDoctor's install and sign-in passes. A variable only so that a test
// can drive those passes.
var doctorInteractive = interactive

// runDoctor checks every engine and prints status. When stdin is interactive,
// it offers to install anything missing and to sign in anything not signed in,
// re-checking after each. proxyVars are threaded into installer commands so
// installs work behind a proxy. anthropicBlocked is doctor's region check finding
// Claude's connection in a region Anthropic does not offer Claude in, where Claude
// Code is offered no sign-in. Best-effort — never fatal.
func runDoctor(proxyVars []envVar, anthropicBlocked bool) []engineHealth {
	check := func(spec engineSpec, servicePath string) engineHealth {
		h := checkEngine(spec, servicePath)
		h.regionBlocked = anthropicBlocked && spec.bin == providerClaude
		h.rg = checkEngineRg(h, servicePath)
		return h
	}
	servicePath := serviceLoginPath()
	healths := make([]engineHealth, len(engineSpecs))
	for i, spec := range engineSpecs {
		healths[i] = check(spec, servicePath)
	}

	fmt.Println("\nCoding engines:")
	for _, h := range healths {
		fmt.Printf("  %s\n", formatEngineLine(h))
	}

	if doctorInteractive() {
		// Install pass: anything missing.
		for i := range healths {
			if healths[i].installed {
				continue
			}
			if !installEngine(healths[i].spec, proxyVars) {
				continue
			}
			// Re-check against a freshly reconstructed PATH (the installer may have
			// just created ~/.local/bin, already on the service's PATH).
			healths[i] = check(healths[i].spec, serviceLoginPath())
			fmt.Printf("  %s\n", formatEngineLine(healths[i]))
		}
		// Sign-in pass: anything installed but not confirmed signed in. An API-key engine has no
		// sign-in to run, and neither has one with no sign-in argv of its own (Cursor CLI, whose Default
		// account signs in under Orbit's directory); the hints below say what to do instead. Nor has
		// Claude Code where Anthropic does not offer Claude: Orbit starts no Claude sign-in there.
		for i := range healths {
			if !healths[i].installed || healths[i].auth == authYes || healths[i].spec.apiKeyEnv != "" || len(healths[i].spec.loginArgs) == 0 || healths[i].regionBlocked {
				continue
			}
			if !signInEngine(healths[i].spec, healths[i].path) {
				continue
			}
			healths[i].auth = probeAuth(healths[i].spec.bin, healths[i].path)
			fmt.Printf("  %s\n", formatEngineLine(healths[i]))
		}
	}

	printEngineRg(healths)
	printEngineHints(healths)
	return healths
}

func formatEngineLine(h engineHealth) string {
	if h.spec.bin == providerDsh || h.spec.bin == providerPi {
		if h.installError != "" {
			return fmt.Sprintf("✗ %s — %s", h.spec.name, h.installError)
		}
		if h.installed {
			return fmt.Sprintf("✓ %s (%s) — request authentication unverified", h.spec.name, h.version)
		}
	}
	if h.spec.bin == providerCursor && h.installError != "" {
		return fmt.Sprintf("✗ %s — %s", h.spec.name, h.installError)
	}
	if !h.installed {
		return fmt.Sprintf("✗ %s — not installed", h.spec.name)
	}
	detail := h.version
	if detail == "" {
		detail = "installed"
	}
	// Whether it is signed in is beside the point where Orbit uses no Anthropic account or key.
	if h.regionBlocked {
		line := fmt.Sprintf("✗ %s (%s) — Anthropic: region not supported", h.spec.name, detail)
		if !h.onServicePath {
			line += "  ⚠ not on service PATH"
		}
		return line
	}
	line := fmt.Sprintf("✓ %s (%s)", h.spec.name, detail)
	var warn []string
	switch h.auth {
	case authNo:
		warn = append(warn, "not signed in")
	case authUnknown:
		warn = append(warn, "sign-in unverified")
	}
	if !h.onServicePath {
		warn = append(warn, "not on service PATH")
	}
	if len(warn) > 0 {
		line += "  ⚠ " + strings.Join(warn, ", ")
	}
	return line
}

func printEngineHints(healths []engineHealth) {
	var missing, signedOut, unverified, pathIssue []engineHealth
	// Claude Code where Anthropic does not offer Claude is not all set, and gets no sign-in hint: the Claude
	// region section after these says why. Nor is an engine without rg: the search section said what to do.
	regionBlocked, rgMissing := false, false
	for _, h := range healths {
		regionBlocked = regionBlocked || h.regionBlocked
		rgMissing = rgMissing || (h.rg.checked && h.rg.path == "")
		if !h.installed {
			missing = append(missing, h)
			continue
		}
		switch {
		case h.regionBlocked:
		case h.auth == authNo:
			signedOut = append(signedOut, h)
		case h.auth == authUnknown:
			unverified = append(unverified, h)
		}
		if !h.onServicePath {
			pathIssue = append(pathIssue, h)
		}
	}
	if len(missing)+len(signedOut)+len(unverified)+len(pathIssue) == 0 {
		if !regionBlocked && !rgMissing {
			fmt.Println("\nAll set — every engine is installed, signed in, and reachable.")
		}
		return
	}
	if len(missing) > 0 {
		fmt.Println("\nMissing engines (install whichever your agents use):")
		for _, h := range missing {
			fmt.Printf("  %s\n    install:  %s\n    or:       %s\n", h.spec.name, h.spec.installCmd, h.spec.installAlt)
			if !h.regionBlocked {
				fmt.Printf("    sign in:  %s\n", h.spec.loginHint())
			}
		}
	}
	if len(signedOut) > 0 {
		fmt.Println("\nNot signed in:")
		for _, h := range signedOut {
			fmt.Printf("  %s:  %s\n", h.spec.name, h.spec.loginHint())
		}
	}
	if len(unverified) > 0 {
		fmt.Println("\nCould not verify sign-in (ignore if you know it's logged in):")
		for _, h := range unverified {
			fmt.Printf("  %s:  %s\n", h.spec.name, h.spec.loginHint())
		}
	}
	if len(pathIssue) > 0 {
		fmt.Println("\nInstalled but the background service may not find it on PATH:")
		for _, h := range pathIssue {
			fmt.Printf("  %s at %s\n    re-run 'orbit register' to refresh the service PATH, or add %s to it.\n",
				h.spec.name, h.path, filepath.Dir(h.path))
		}
	}
}

// specFor looks up an engine by its binary name (which is also its provider slug).
func specFor(bin string) (engineSpec, bool) {
	for _, s := range engineSpecs {
		if s.bin == bin {
			return s, true
		}
	}
	return engineSpec{}, false
}

// engineMissingMessage is the runtime error shown when a session's engine binary
// isn't on the runner's PATH, so the failure points at a fix instead of a raw
// "failed to spawn" from exec.
func engineMissingMessage(bin string) string {
	name, exe := bin, bin
	if s, ok := specFor(bin); ok {
		name, exe = s.name, s.executable()
	}
	return fmt.Sprintf("%s CLI (%q) not found on this runner's PATH — run `orbit doctor` on the runner to install it and sign in.", name, exe)
}

// engineSignedOutMessage is the runtime error for an engine that is installed but has
// no credentials. Phrased as an authentication failure on purpose: that is what the web
// transcript keys on to offer its sign-in card (isAuthErrorText in @orbit/shared), which
// signs this machine in from the browser — the fix a human has to make either way.
func engineSignedOutMessage(bin string) string {
	name, hint := bin, "sign in on that machine"
	if s, ok := specFor(bin); ok {
		name, hint = s.name, "run `"+s.loginCmd()+"` on that machine"
		if s.apiKeyEnv != "" {
			msg := fmt.Sprintf("Failed to authenticate: %s runs on an API key (%s), and neither this session nor the runner has one", s.name, s.apiKeyEnv)
			if s.loginHeadless != "" {
				msg += " — " + s.loginHeadless
			}
			return msg + "."
		}
	}
	return fmt.Sprintf("Failed to authenticate: %s is installed on this runner but not signed in — sign in from here, or %s.", name, hint)
}

// doctorProxyVars derives proxy env for installer commands from the environment,
// scoped to the runner's control-plane host — mirroring what `orbit register`
// bakes into the service so installs behind a proxy behave the same.
func doctorProxyVars(server string) []envVar {
	proxy := firstNonEmpty(os.Getenv("https_proxy"), os.Getenv("HTTPS_PROXY"), os.Getenv("http_proxy"), os.Getenv("HTTP_PROXY"))
	return proxyServiceEnv(proxy, server, firstNonEmpty(os.Getenv("no_proxy"), os.Getenv("NO_PROXY")))
}

// doctorRegion is what doctor's own region check found: one request made now, the way the runner makes one
// (claude_region.go) — through the proxy `claude` would use for Anthropic, or directly — and recorded by the
// control plane like any other check.
type doctorRegion struct {
	// verdict is the answer as this process's gates read it: the check's own, or the blocked verdict an unknown one
	// carries over.
	verdict claudeRegionVerdict
	// proxy is the proxy the check went through, "" for none.
	proxy string
	// err is why the check could not decide, when it failed rather than the server answering unknown.
	err error
	// check holds the answer as the check a turn would go on (forTurn), for cmdDoctor to make this process's own.
	check *claudeRegionCheck
}

// checkDoctorRegion asks where Claude's connection to Anthropic comes out, for the runner cfg describes.
func checkDoctorRegion(cfg *RunnerConfig) doctorRegion {
	proxy := claudeAnthropicProxy()
	check := newClaudeRegionCheck(newCallerTransport(cfg.ServerURL, cfg.RunnerToken, runnerCallerCLI), cfg.Name,
		claudeRegionStorePath())
	v, err := check.ask(context.Background(), proxy)
	v.At = check.now()
	// Kept as a check keeps its own answers, flip and all (claude_region.go), on disk too, so the gates in this
	// process read it the way the runner's read theirs, and the runner's next start reads a decided one. Shown as they
	// read it: an unknown answer carries over a blocked verdict the runner kept, which holds Claude Code back.
	check.keep(proxy, v)
	return doctorRegion{verdict: check.carriedOver(proxy, v), proxy: proxy, err: err, check: check}
}

// formatDoctorRegion is the lines of doctor's Claude region section (board 03): where Claude's connection to
// Anthropic comes out, and what Orbit does about it here.
func formatDoctorRegion(r doctorRegion) []string {
	v := r.verdict
	place := "unknown"
	if v.Verdict != claudeRegionUnknown {
		code := v.RegionCode
		if code == "" {
			code = v.Country
		}
		place = v.Name + " (" + code + ")"
	}
	route := "direct"
	if r.proxy != "" {
		route = "through a proxy"
		if u, err := url.Parse(r.proxy); err == nil {
			route = "through the proxy " + u.Redacted()
		}
	}
	lines := []string{"  Claude's route   " + place + "   " + route}
	switch v.Verdict {
	case claudeRegionBlocked:
		return append(lines,
			"  ✗ Anthropic doesn't offer Claude in "+v.Name+".",
			"    Orbit won't use Anthropic accounts or keys here, or start a",
			"    Claude sign-in. Claude Code still runs with other providers' keys.",
			"    "+claudeRegionsSourceURL)
	case claudeRegionAllowed:
		return append(lines, "  ✓ Anthropic offers Claude in "+v.Name+".")
	}
	why := "  ⚠ The server couldn't tell where Claude's connection comes out."
	var answered *transportHTTPError
	if errors.As(r.err, &answered) && answered.statusCode == http.StatusNotFound {
		why = "  ⚠ This server has no region check yet."
	} else if r.err != nil {
		why = "  ⚠ The check failed: " + firstLine(r.err.Error())
	}
	return append(lines, why, "    A check that can't tell never stops Claude Code.")
}

// printWindowsTools reports the Git for Windows tools a Windows runner needs on its service PATH: git, for
// checkouts and worktrees, and bash, which agents' shell commands run in.
func printWindowsTools(servicePath string) {
	fmt.Println("\nTools:")
	for _, tool := range []string{"git", "bash"} {
		if path, ok := lookPathIn(tool, servicePath); ok {
			fmt.Printf("  ✓ %s — %s\n", tool, path)
		} else {
			fmt.Printf("  ✗ %s — not found; install Git for Windows: https://git-scm.com/download/win\n", tool)
		}
	}
}

// cmdDoctor is the `orbit doctor` entry point: report engine health, offer to
// install/sign in anything missing, and exit non-zero only when nothing is
// installed so automation can gate on it.
func cmdDoctor() {
	server := ""
	cfg := loadConfig()
	var region *doctorRegion
	if cfg != nil {
		server = cfg.ServerURL
		fmt.Printf("runner:  %s (%s)\nserver:  %s\n", cfg.Name, cfg.RunnerID, cfg.ServerURL)
		// Checked now, before the engines: Claude Code's line and the sign-in pass go by it, and so does every
		// gate in this process, as the runner's go by its own check (claude_region.go): the engine checks ask no
		// `claude auth status` that would send a stored login to Anthropic from a blocked connection.
		r := checkDoctorRegion(cfg)
		region = &r
		claudeRegion.Store(r.check)
	} else {
		fmt.Println("no runner registered on this machine — run `orbit register` first")
	}
	if runtime.GOOS == "windows" {
		printWindowsTools(serviceLoginPath())
	}
	healths := runDoctor(doctorProxyVars(server), region != nil && region.verdict.Verdict == claudeRegionBlocked)
	if region != nil {
		fmt.Println("\nClaude region:")
		for _, line := range formatDoctorRegion(*region) {
			fmt.Println(line)
		}
	}
	// Whether this machine can hold the runner link, and through what (link_doctor.go).
	if cfg != nil {
		checkRunnerLink(cfg, os.Stdout)
	}
	for _, h := range healths {
		if h.installed {
			return
		}
	}
	os.Exit(1)
}
