package main

import (
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
)

// The runner's background service on Windows: a scheduled task of the account's own, which a non-admin
// account can create, started at the account's sign-in. No Windows service and no admin. What the
// registration below holds to was found on a Windows Server 2025 VM (task 3570l6NUDChMq5PBnpHcg, the
// logon-task spike):
//   - `schtasks /Create /XML` registers it, from the desktop and over SSH alike; an any-user trigger,
//     /SC ONLOGON, S4U and the highest run level are refused to a non-admin.
//   - The trigger and the principal name the account by its SID; the principal runs with the signed-in
//     account's own token (InteractiveToken) and least privilege. It runs only while the account is signed
//     in at the machine, an SSH logon not counting, and starts again at the next sign-in.
//   - RestartOnFailure restarted nothing in any test; a time trigger repeating every minute, with a second
//     instance ignored while one runs, restarts any ending within a minute. That trigger is the restart.
//   - No time limit, no battery or idle stop, normal priority (5; a task's default is below normal).
//   - Hidden does not hide a console program's window, so the task runs orbit-launcher.exe, a GUI program
//     that starts the runner without a window (cmd/orbit-launcher).
//   - Ending the task alone is undone by the trigger a minute later, and deleting it leaves the process
//     running. A stop disables the task, drains the runner, then deletes it (stopWindowsRunner).

// windowsLauncherName is the launcher's file, beside orbit.exe wherever orbit.exe is installed.
const windowsLauncherName = "orbit-launcher.exe"

// How long a stop waits for the runner to drain before it ends the task: past the runner's whole stop
// (shutdown_drain.go, 175 s at the latest on Windows as on Linux), with room for the process to exit.
var windowsStopWait = 4 * time.Minute

// schtasks runs schtasks.exe; a var so a test can answer in its place.
var schtasks = func(args ...string) (string, error) {
	return execCombined("schtasks", args...)
}

func execCombined(name string, args ...string) (string, error) {
	out, err := exec.Command(name, args...).CombinedOutput()
	return string(out), err
}

// windowsStopRunner is requestRunnerStop, a var so a test can stand in for the runner.
var windowsStopRunner = requestRunnerStop

// windowsTaskName is the account's runner task: one per account, as there is one runner per account, and
// named after the account because every account's tasks share the root folder.
func windowsTaskName(username string) string {
	var b strings.Builder
	for _, r := range windowsAccountName(username) {
		if strings.ContainsRune(`/\:*?"<>|`, r) || r < ' ' {
			r = '_'
		}
		b.WriteRune(r)
	}
	return "Orbit runner (" + b.String() + ")"
}

// windowsAccountName is the account's name without the machine or domain os/user puts before it
// (WIN-1\walker).
func windowsAccountName(username string) string {
	if i := strings.LastIndex(username, `\`); i >= 0 {
		return username[i+1:]
	}
	return username
}

// windowsBinDir is where `orbit register` installs orbit.exe and its launcher: the account's own, so a
// self-update can replace them without admin.
func windowsBinDir() string {
	local := os.Getenv("LOCALAPPDATA")
	if local == "" {
		local = filepath.Join(userHome(), "AppData", "Local")
	}
	return filepath.Join(local, "orbit", "bin")
}

// windowsTaskScript prints the state number Task Scheduler gives the task named %s, and in base64 the
// arguments of its action; or "none" when there is no such task. It asks Task Scheduler itself because
// schtasks words a task's state in the machine's language. GetTasks(1) lists hidden tasks too.
const windowsTaskScript = `$ErrorActionPreference = 'Stop'
$s = New-Object -ComObject Schedule.Service
$s.Connect()
$t = @($s.GetFolder('\').GetTasks(1) | Where-Object { $_.Name -eq %s })
if ($t.Count -eq 0) { 'none' } else {
  [int]$t[0].State
  [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t[0].Definition.Actions.Item(1).Arguments))
}`

// readWindowsTaskService is `orbit status`'s read of the account's logon task. As with a unit or a
// LaunchAgent, a task that runs another home runs another runner, and does not count.
func readWindowsTaskService(u *user.User) localServiceStatus {
	task := windowsTaskName(u.Username)
	st := localServiceStatus{State: "unknown", Manager: "task-scheduler", Name: task}
	unreadable := func() localServiceStatus {
		st.Summary = "Task Scheduler cannot be read here"
		return st
	}
	out, err := serviceQuery("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		fmt.Sprintf(windowsTaskScript, powershellQuote(task)))
	if err != nil {
		return unreadable()
	}
	fields := strings.Fields(out)
	if len(fields) == 1 && fields[0] == "none" {
		st.State = "not-installed"
		return st
	}
	if len(fields) != 2 {
		return unreadable()
	}
	args, err := base64.StdEncoding.DecodeString(fields[1])
	if err != nil {
		return unreadable()
	}
	// The home as windowsLauncherArgs wrote it; Windows paths differ in case without differing.
	home := " -env " + windowsQuoteArg("ORBIT_HOME="+machineHome()) + " "
	if !strings.Contains(strings.ToLower(string(args)), strings.ToLower(home)) {
		st.State = "not-installed"
		return st
	}
	run := `schtasks /Run /TN "` + task + `"`
	switch fields[0] { // TASK_STATE
	case "4":
		st.State = "running"
	case "3":
		st.State, st.Summary, st.start = "not-running", "ready, not started", run
	case "2":
		st.State, st.Summary, st.start = "not-running", "queued", run
	case "1":
		st.State, st.Summary, st.start = "not-running", "disabled", `schtasks /Change /TN "`+task+`" /ENABLE; `+run
	default:
		st.Summary = "Task Scheduler reported no state"
	}
	return st
}

// installWindowsTask installs orbit.exe and its launcher into windowsBinDir, registers the account's logon
// task to run them and starts it now. A runner of the account already running is stopped first, as
// systemd's restart stops one: it drains, and the files it runs from can be replaced.
func installWindowsTask(exe, orbitHome string, proxyVars []envVar) (*runnerService, error) {
	u, err := registeringUser()
	if err != nil {
		return nil, fmt.Errorf("cannot determine the account to run the task as: %w", err)
	}
	task := windowsTaskName(u.Username)
	stopWindowsRunner(task, orbitHome)

	orbitExe, launcher, err := placeWindowsBinaries(exe, windowsBinDir())
	if err != nil {
		return nil, err
	}
	logPath := filepath.Join(orbitHome, "runner.log")
	definition := renderWindowsTask(u.Uid, launcher, windowsLauncherArgs(logPath, orbitHome, orbitExe, proxyVars), orbitHome)
	if err := os.MkdirAll(orbitHome, 0o700); err != nil {
		return nil, err
	}
	xmlPath := filepath.Join(orbitHome, "runner-task.xml")
	if err := os.WriteFile(xmlPath, utf16File(definition), 0o600); err != nil {
		return nil, err
	}
	defer os.Remove(xmlPath)
	if out, err := schtasks("/Create", "/TN", task, "/XML", xmlPath, "/F"); err != nil {
		return nil, fmt.Errorf("schtasks /Create refused the %q task: %s", task, firstLine(strings.TrimSpace(out+" "+err.Error())))
	}
	var logFrom int64
	if fi, err := os.Stat(logPath); err == nil {
		logFrom = fi.Size()
	}
	if out, err := schtasks("/Run", "/TN", task); err != nil {
		return nil, fmt.Errorf("the %q task was registered but did not start: %s", task, firstLine(strings.TrimSpace(out+" "+err.Error())))
	}
	return &runnerService{task: task, logPath: logPath, logFrom: logFrom, how: "starts when " + windowsAccountName(u.Username) + " signs in"}, nil
}

// uninstallWindowsTask stops the account's runner gently and removes its task, for `orbit unregister`.
func uninstallWindowsTask() {
	u, err := registeringUser()
	if err != nil {
		fmt.Fprintf(os.Stderr, "note: cannot determine this account (%v); its runner task was left in place\n", err)
		return
	}
	task := windowsTaskName(u.Username)
	exists := stopWindowsRunner(task, machineHome())
	if !exists {
		return
	}
	if out, err := schtasks("/Delete", "/TN", task, "/F"); err != nil {
		fmt.Fprintf(os.Stderr, "note: could not remove the %q task (%s) — remove it with: schtasks /Delete /TN \"%s\" /F\n", task, firstLine(strings.TrimSpace(out+" "+err.Error())), task)
		return
	}
	fmt.Printf("✓ removed the %q task\n", task)
}

// stopWindowsRunner stops the runner kept in home and keeps the task from starting it again: it disables the
// task, asks the runner to stop over its stop pipe and waits while it drains, the turns in flight finishing
// or being handed back. A runner that has not ended by windowsStopWait is ended with its task. It reports
// whether the task exists.
func stopWindowsRunner(task, home string) bool {
	_, err := schtasks("/Query", "/TN", task)
	exists := err == nil
	if exists {
		// Before the stop, or the task's minute trigger starts the runner again once it has stopped.
		if out, err := schtasks("/Change", "/TN", task, "/DISABLE"); err != nil {
			fmt.Fprintf(os.Stderr, "note: could not disable the %q task (%s); it may start the runner again\n", task, firstLine(strings.TrimSpace(out+" "+err.Error())))
		}
	}
	running, stopped := windowsStopRunner(home, func() {
		fmt.Printf("Stopping the runner: turns in flight finish or are handed back (up to %s)…\n", windowsStopWait)
	}, windowsStopWait)
	switch {
	case stopped:
		fmt.Println("✓ the runner stopped")
	case running:
		fmt.Fprintf(os.Stderr, "note: the runner had not stopped after %s; ending it\n", windowsStopWait)
		fallthrough
	case exists:
		// A runner that never took the request (one too old to serve the pipe, or one still starting) is
		// ended with its task, which ends the launcher and the runner with it.
		_, _ = schtasks("/End", "/TN", task)
	}
	return exists
}

// placeWindowsBinaries copies orbit.exe and the launcher beside it into binDir, unless exe is already there,
// and returns the two paths the task runs.
func placeWindowsBinaries(exe, binDir string) (orbitExe, launcher string, err error) {
	orbitExe = filepath.Join(binDir, "orbit.exe")
	launcher = filepath.Join(binDir, windowsLauncherName)
	from := filepath.Join(filepath.Dir(exe), windowsLauncherName)
	if strings.EqualFold(filepath.Clean(filepath.Dir(exe)), filepath.Clean(binDir)) {
		if !fileExists(launcher) {
			return "", "", fmt.Errorf("%s is missing beside %s; install orbit again", windowsLauncherName, exe)
		}
		return exe, launcher, nil
	}
	if !fileExists(from) {
		return "", "", fmt.Errorf("%s is missing beside %s; install orbit again", windowsLauncherName, exe)
	}
	if err := os.MkdirAll(binDir, 0o700); err != nil {
		return "", "", err
	}
	for _, c := range [][2]string{{exe, orbitExe}, {from, launcher}} {
		if err := replaceFile(c[0], c[1]); err != nil {
			return "", "", fmt.Errorf("cannot install %s: %w", c[1], err)
		}
	}
	return orbitExe, launcher, nil
}

// replaceFile copies src over dst through a file beside it. A dst Windows will not replace — a process that
// has not quite exited still runs from it — is renamed aside first, which Windows allows of a running image.
func replaceFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o700)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err == nil {
		return nil
	}
	old := dst + ".old"
	_ = os.Remove(old)
	if err := os.Rename(dst, old); err != nil && !errors.Is(err, os.ErrNotExist) {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

// windowsLauncherArgs is the launcher's command line: the runner's log, its home and the registration's proxy,
// then orbit.exe run.
func windowsLauncherArgs(logPath, orbitHome, orbitExe string, proxyVars []envVar) string {
	args := []string{"-log", logPath, "-env", "ORBIT_HOME=" + orbitHome}
	for _, v := range proxyVars {
		args = append(args, "-env", v.K+"="+v.V)
	}
	args = append(args, "--", orbitExe, "run")
	quoted := make([]string, len(args))
	for i, a := range args {
		quoted[i] = windowsQuoteArg(a)
	}
	return strings.Join(quoted, " ")
}

// windowsQuoteArg quotes one argument the way a Windows program's C runtime splits its command line back
// (syscall.EscapeArg, which only Windows builds have).
func windowsQuoteArg(s string) string {
	if s == "" {
		return `""`
	}
	if !strings.ContainsAny(s, " \t\"") {
		return s
	}
	var b strings.Builder
	b.WriteByte('"')
	slashes := 0
	for i := 0; i < len(s); i++ {
		switch c := s[i]; c {
		case '\\':
			slashes++
		case '"':
			b.WriteString(strings.Repeat(`\`, slashes+1))
			slashes = 0
		default:
			slashes = 0
		}
		b.WriteByte(s[i])
	}
	b.WriteString(strings.Repeat(`\`, slashes))
	b.WriteByte('"')
	return b.String()
}

// renderWindowsTask is the task definition `schtasks /Create /XML` registers: see the top of this file.
func renderWindowsTask(sid, command, arguments, workDir string) string {
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>Runs the Orbit runner while this account is signed in. Remove it with: orbit unregister</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <Enabled>true</Enabled>
      <UserId>%[1]s</UserId>
    </LogonTrigger>
    <TimeTrigger>
      <StartBoundary>2026-01-01T00:00:00</StartBoundary>
      <Enabled>true</Enabled>
      <Repetition>
        <Interval>PT1M</Interval>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>%[1]s</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>true</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure>
      <Interval>PT1M</Interval>
      <Count>3</Count>
    </RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>%[2]s</Command>
      <Arguments>%[3]s</Arguments>
      <WorkingDirectory>%[4]s</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`, xmlText(sid), xmlText(command), xmlText(arguments), xmlText(workDir))
}

func xmlText(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}

// utf16File is s as the UTF-16 file, byte order mark first, that the definition's encoding declares.
func utf16File(s string) []byte {
	units := utf16.Encode(append([]rune{0xFEFF}, []rune(s)...))
	b := make([]byte, 2*len(units))
	for i, u := range units {
		b[2*i], b[2*i+1] = byte(u), byte(u>>8)
	}
	return b
}
