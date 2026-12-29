package main

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// Windows sandboxes as the runner sees them (docs/windows-sandbox-design.md §7, §8): Linux semantics on Android
// plumbing. The commands run in PowerShell 7, paths are drive-absolute, and wake, mounts and adb are refused here,
// before any local work, with the server's own words.

const (
	sandboxKindLinux   = "LINUX"
	sandboxKindAndroid = "ANDROID"
	sandboxKindWindows = "WINDOWS"
	sandboxKindMacos   = "MACOS"

	// windowsProfile is the one Windows profile, and the default (D2; the owner's decision of 2026-12-10).
	windowsProfile = "win11-dev"

	// windowsWorkDir is where a Windows sandbox's checkout is seeded and its jobs run, in the form paths are sent.
	windowsWorkDir = "C:/work"
	// windowsSeedStaging is where the seed's bundle and its list of deletions land before the clone.
	windowsSeedStaging = "C:/orbit-seed"

	sandboxWindowsWakeMessage  = "Windows sandboxes are discarded on stop. Create a new Windows sandbox."
	sandboxWindowsMountMessage = "Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp."
	sandboxWindowsADBMessage   = "This sandbox runs Windows. Use orbit sandbox exec."
	sandboxWindowsFixedMessage = "A Windows sandbox's image comes from its profile."
	sandboxWindowsSizeMessage  = "A Windows sandbox has 2 or 4 cores."
	sandboxWindowsPathMessage  = "A Windows sandbox path is drive-absolute, as in C:/work/out.txt."
	sandboxAndroidRunMessage   = "This device takes adb commands. Run adb on the runner."
)

// sandboxWindowsDrive is the shape of §7's drive-absolute path, `C:\…` or `C:/…` for any drive letter. The full rule (no
// UNC, `..`, stream or device name) is the server's and the guest's; the runner only tells the two kinds' paths apart.
var sandboxWindowsDrive = regexp.MustCompile(`^[A-Za-z]:[\\/]`)

// sandboxPathFor checks a path in the sandbox against its kind: drive-absolute for Windows, absolute POSIX otherwise.
// The error is what the user reads; example names the sandbox, as in `orbit sandbox cp`'s `id:/work`.
func sandboxPathFor(kind, p, example string) error {
	if kind == sandboxKindWindows {
		if !sandboxWindowsDrive.MatchString(p) {
			return fmt.Errorf("%q: %s", p, sandboxWindowsPathMessage)
		}
		return nil
	}
	if !strings.HasPrefix(p, "/") {
		examplePath := example + ":/work"
		if kind == sandboxKindMacos {
			examplePath = example + ":/Users/orbit/work"
		}
		return fmt.Errorf("%q: a path in the sandbox is absolute, as in %s", p, examplePath)
	}
	return nil
}

// sandboxKindOf reads a sandbox's kind with one GET: the account's list, filtered to its exact id. The kind is never
// guessed from the id. A row without one is Linux, as the server's older payloads are (§8).
func sandboxKindOf(t *Transport, session, id string) (string, error) {
	data, err := runSandboxList(t, session, map[string]interface{}{"query": id, "limit": 1})
	if err != nil {
		return "", err
	}
	list, _ := data["sandboxes"].([]any)
	for _, item := range list {
		row, _ := item.(map[string]any)
		if rowID, _ := row["id"].(string); rowID == id {
			if kind, _ := row["kind"].(string); kind != "" {
				return kind, nil
			}
			return sandboxKindLinux, nil
		}
	}
	return "", fmt.Errorf("sandbox %s is not in this account's list: give the id sandbox_create or sandbox_list returned", id)
}

// sandboxKindRefusal is what a runner-side operation on a sandbox of kind says before it does anything here: wake and
// mounts need Linux, adb needs Android, and run needs anything but Android. "" lets it go on.
func sandboxKindRefusal(kind, op string) string {
	switch {
	case kind == sandboxKindWindows && op == "wake":
		return sandboxWindowsWakeMessage
	case kind == sandboxKindWindows && op == "mount":
		return sandboxWindowsMountMessage
	case kind == sandboxKindWindows && op == "adb":
		return sandboxWindowsADBMessage
	case kind == sandboxKindMacos && op == "wake":
		return sandboxMacosWakeMessage
	case kind == sandboxKindMacos && op == "mount":
		return sandboxMacosMountMessage
	case kind == sandboxKindMacos && op == "adb":
		return sandboxMacosADBMessage
	case kind == sandboxKindAndroid && op == "run":
		return sandboxAndroidRunMessage
	case kind == sandboxKindAndroid && op == "mount":
		return "Worktree mounts require a Linux sandbox."
	}
	return ""
}

// sandboxKindCheck reads the sandbox's kind and refuses op on it locally (sandboxKindRefusal). A kind it cannot read
// refuses nothing here: the operation goes on, and the server, which holds the same matrix, answers it. Nothing is
// built from a kind that was not read, unlike a job's argv or a copy's path (sandboxKindOf).
func sandboxKindCheck(t *Transport, session, id, op string) (string, error) {
	kind, err := sandboxKindOf(t, session, id)
	if err != nil {
		return "", nil
	}
	if refusal := sandboxKindRefusal(kind, op); refusal != "" {
		return kind, errors.New(refusal)
	}
	return kind, nil
}

// windowsPwsh is how every runner-built command starts in a Windows sandbox: PowerShell 7, no banner, no profile and
// no prompt, with the script after -Command.
var windowsPwsh = []string{"pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command"}

// windowsJobScript is a bg_run {sandbox} job's script on Windows (§8): in C:\work when it exists, then the command
// as PowerShell source on lines of its own, then the exit: $LASTEXITCODE when a native command set one, else 1 when
// the command's last statement failed, else 0. A throw ends the script with 1, and `exit N` exits N. The script is one
// argv word, read by PowerShell alone: the relay carries it in JSON and the guest agent quotes it by Windows rules.
func windowsJobScript(command string) string {
	return "$ProgressPreference = 'SilentlyContinue'; if (Test-Path -LiteralPath 'C:\\work') { Set-Location -LiteralPath 'C:\\work' }\n" +
		windowsScriptBody(command)
}

// windowsCommandScript is windowsJobScript in the directory the command is started in.
func windowsCommandScript(command string) string {
	return "$ProgressPreference = 'SilentlyContinue'\n" + windowsScriptBody(command)
}

func windowsScriptBody(command string) string {
	return command + "\n" +
		"$orbitLastOk = $?; if ($LASTEXITCODE) { exit $LASTEXITCODE }; if (-not $orbitLastOk) { exit 1 }; exit 0"
}

// windowsSeedPlace is the seed's placement on Windows (§8): the clone of the bundle's branch into C:\work, the
// deletions, and the staging directory removed. A non-empty C:\work is not overwritten. Exit 3: no git; 4: not empty.
const windowsSeedPlace = `$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$s = 'C:\orbit-seed'; $w = 'C:\work'
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { [Console]::Error.WriteLine('this image has no git'); exit 3 }
if ((Test-Path -LiteralPath $w) -and (Get-ChildItem -LiteralPath $w -Force | Select-Object -First 1)) { [Console]::Error.WriteLine('C:\work is not empty'); exit 4 }
git -c advice.detachedHead=false -c core.longpaths=true clone -q (Join-Path $s 'seed.bundle') $w
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Set-Location -LiteralPath $w
git config core.longpaths true; if ($LASTEXITCODE) { exit $LASTEXITCODE }
git remote remove origin; if ($LASTEXITCODE) { exit $LASTEXITCODE }
$d = Join-Path $s 'deleted'
if ((Test-Path -LiteralPath $d) -and ((Get-Item -LiteralPath $d).Length -gt 0)) {
  $names = [System.Text.Encoding]::UTF8.GetString([System.IO.File]::ReadAllBytes($d)).Split([char]0, [System.StringSplitOptions]::RemoveEmptyEntries)
  foreach ($n in $names) { Remove-Item -LiteralPath (Join-Path $w $n) -Force -ErrorAction SilentlyContinue }
}
Remove-Item -LiteralPath $s -Recurse -Force
exit 0`
