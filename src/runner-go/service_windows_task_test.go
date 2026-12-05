package main

import (
	"encoding/base64"
	"encoding/xml"
	"errors"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf16"
)

// The definition `orbit register` gives schtasks is the one the logon-task spike found works for a non-admin
// account (service_windows_task.go): read back as Task Scheduler reads it.
func TestTheWindowsTaskIsTheOneTheSpikeFoundWorks(t *testing.T) {
	const sid = "S-1-5-21-1-2-3-1001"
	launcher := `C:\Users\A & B\AppData\Local\orbit\bin\orbit-launcher.exe`
	args := windowsLauncherArgs(`C:\Users\A & B\.orbit\runner.log`, `C:\Users\A & B\.orbit`, `C:\Users\A & B\AppData\Local\orbit\bin\orbit.exe`, nil)
	var task struct {
		Triggers struct {
			Logon struct {
				Enabled bool   `xml:"Enabled"`
				UserID  string `xml:"UserId"`
			} `xml:"LogonTrigger"`
			Time struct {
				Interval string `xml:"Repetition>Interval"`
				Duration string `xml:"Repetition>Duration"`
			} `xml:"TimeTrigger"`
		} `xml:"Triggers"`
		Principal struct {
			UserID    string `xml:"UserId"`
			LogonType string `xml:"LogonType"`
			RunLevel  string `xml:"RunLevel"`
		} `xml:"Principals>Principal"`
		Settings struct {
			Instances      string `xml:"MultipleInstancesPolicy"`
			NoBatteryStart bool   `xml:"DisallowStartIfOnBatteries"`
			BatteryStop    bool   `xml:"StopIfGoingOnBatteries"`
			IdleStop       bool   `xml:"IdleSettings>StopOnIdleEnd"`
			OnlyIfIdle     bool   `xml:"RunOnlyIfIdle"`
			OnlyIfNetwork  bool   `xml:"RunOnlyIfNetworkAvailable"`
			Hidden         bool   `xml:"Hidden"`
			Limit          string `xml:"ExecutionTimeLimit"`
			Priority       int    `xml:"Priority"`
			Restart        string `xml:"RestartOnFailure>Interval"`
		} `xml:"Settings"`
		Exec struct {
			Command   string `xml:"Command"`
			Arguments string `xml:"Arguments"`
			WorkDir   string `xml:"WorkingDirectory"`
		} `xml:"Actions>Exec"`
	}
	def := renderWindowsTask(sid, launcher, args, `C:\Users\A & B\.orbit`)
	// encoding/xml reads only UTF-8; the file schtasks reads says UTF-16, and is (utf16File).
	if err := xml.Unmarshal([]byte(strings.Replace(def, `encoding="UTF-16"`, `encoding="UTF-8"`, 1)), &task); err != nil {
		t.Fatalf("the definition is not XML: %v\n%s", err, def)
	}
	tr, p, s, e := task.Triggers, task.Principal, task.Settings, task.Exec
	switch {
	case !tr.Logon.Enabled || tr.Logon.UserID != sid:
		t.Errorf("the logon trigger is not the account's own: %+v", tr.Logon)
	case tr.Time.Interval != "PT1M" || tr.Time.Duration != "":
		t.Errorf("the restart is a trigger repeating every minute for ever, got %+v", tr.Time)
	case p.UserID != sid || p.LogonType != "InteractiveToken" || p.RunLevel != "LeastPrivilege":
		t.Errorf("the principal must be the signed-in account, least privilege: %+v", p)
	case s.Instances != "IgnoreNew":
		t.Errorf("a second instance while one runs must be ignored, got %q", s.Instances)
	case s.NoBatteryStart || s.BatteryStop || s.IdleStop || s.OnlyIfIdle || s.OnlyIfNetwork:
		t.Errorf("no battery, idle or network condition may stop or hold the runner: %+v", s)
	case s.Limit != "PT0S" || s.Priority != 5 || !s.Hidden || s.Restart != "PT1M":
		t.Errorf("settings: %+v", s)
	case e.Command != launcher || e.Arguments != args || e.WorkDir != `C:\Users\A & B\.orbit`:
		t.Errorf("the action does not run the launcher with its arguments in the runner's home: %+v", e)
	}
}

func TestTheTaskFileIsUTF16WithAByteOrderMark(t *testing.T) {
	b := utf16File("<é>")
	if len(b)%2 != 0 || b[0] != 0xFF || b[1] != 0xFE {
		t.Fatalf("not UTF-16 LE with a BOM: % x", b)
	}
	units := make([]uint16, len(b)/2)
	for i := range units {
		units[i] = uint16(b[2*i]) | uint16(b[2*i+1])<<8
	}
	if got := string(utf16.Decode(units[1:])); got != "<é>" {
		t.Fatalf("decoded %q", got)
	}
}

func TestTheLaunchersCommandLineQuotesWhatWindowsWouldSplit(t *testing.T) {
	got := windowsLauncherArgs(`C:\Users\Jo Doe\.orbit\runner.log`, `C:\Users\Jo Doe\.orbit`, `C:\o\orbit.exe`,
		[]envVar{{K: "HTTPS_PROXY", V: `http://p:3128`}})
	want := `-log "C:\Users\Jo Doe\.orbit\runner.log" -env "ORBIT_HOME=C:\Users\Jo Doe\.orbit" -env HTTPS_PROXY=http://p:3128 -- C:\o\orbit.exe run`
	if got != want {
		t.Fatalf("args =\n  %s\nwant\n  %s", got, want)
	}
	for in, want := range map[string]string{
		``:             `""`,
		`plain`:        `plain`,
		`a b`:          `"a b"`,
		`C:\dir with\`: `"C:\dir with\\"`,
		`say "hi"`:     `"say \"hi\""`,
		`a\"b c`:       `"a\\\"b c"`,
	} {
		if got := windowsQuoteArg(in); got != want {
			t.Errorf("windowsQuoteArg(%q) = %s, want %s", in, got, want)
		}
	}
}

func TestTheTaskIsNamedAfterTheAccount(t *testing.T) {
	for in, want := range map[string]string{
		`WIN-1\walker`: "Orbit runner (walker)",
		`walker`:       "Orbit runner (walker)",
		`a:b*c`:        "Orbit runner (a_b_c)",
	} {
		if got := windowsTaskName(in); got != want {
			t.Errorf("windowsTaskName(%q) = %q, want %q", in, got, want)
		}
	}
}

// fakeWindowsTask stands in for schtasks and for the runner's stop pipe, and records what was asked of them.
type fakeWindowsTask struct {
	exists           bool
	running, stopped bool
	calls            []string
	onStop           func()
}

func (f *fakeWindowsTask) install(t *testing.T) {
	t.Helper()
	oldSchtasks, oldStop, oldUser := schtasks, windowsStopRunner, currentUser
	t.Cleanup(func() { schtasks, windowsStopRunner, currentUser = oldSchtasks, oldStop, oldUser })
	currentUser = func() (*user.User, error) {
		return &user.User{Username: `HOST\walker`, Uid: "S-1-5-21-9", HomeDir: t.TempDir()}, nil
	}
	schtasks = func(args ...string) (string, error) {
		f.calls = append(f.calls, strings.Join(args, " "))
		switch args[0] {
		case "/Query", "/Change", "/End", "/Delete":
			if !f.exists {
				return "ERROR: The system cannot find the file specified.", errNoTask
			}
			if args[0] == "/Delete" {
				f.exists = false
			}
		case "/Create":
			f.exists = true
		}
		return "SUCCESS", nil
	}
	windowsStopRunner = func(home string, accepted func(), wait time.Duration) (bool, bool) {
		f.calls = append(f.calls, "stop "+home)
		if f.running && accepted != nil {
			accepted()
		}
		if f.onStop != nil {
			f.onStop()
		}
		return f.running, f.stopped
	}
}

var errNoTask = os.ErrNotExist

func TestUnregisterDisablesTheTaskDrainsTheRunnerThenRemovesTheTask(t *testing.T) {
	home := t.TempDir()
	t.Setenv("ORBIT_HOME", home)
	task := `/TN Orbit runner (walker)`
	for _, c := range []struct {
		name string
		fake fakeWindowsTask
		want []string
	}{
		{"a runner that drains", fakeWindowsTask{exists: true, running: true, stopped: true},
			[]string{"/Query " + task, "/Change " + task + " /DISABLE", "stop " + home, "/Delete " + task + " /F"}},
		{"a runner still draining past the wait is ended with its task", fakeWindowsTask{exists: true, running: true},
			[]string{"/Query " + task, "/Change " + task + " /DISABLE", "stop " + home, "/End " + task, "/Delete " + task + " /F"}},
		{"a task whose runner does not answer is ended", fakeWindowsTask{exists: true},
			[]string{"/Query " + task, "/Change " + task + " /DISABLE", "stop " + home, "/End " + task, "/Delete " + task + " /F"}},
		{"no task: a runner in the foreground is still stopped, and nothing is removed", fakeWindowsTask{running: true, stopped: true},
			[]string{"/Query " + task, "stop " + home}},
	} {
		t.Run(c.name, func(t *testing.T) {
			f := c.fake
			f.install(t)
			uninstallWindowsTask()
			if strings.Join(f.calls, "|") != strings.Join(c.want, "|") {
				t.Fatalf("calls:\n  %s\nwant\n  %s", strings.Join(f.calls, "\n  "), strings.Join(c.want, "\n  "))
			}
		})
	}
}

func TestRegisterStopsTheAccountsRunnerBeforeItReplacesItsFilesThenStartsTheTask(t *testing.T) {
	home, local, src := t.TempDir(), t.TempDir(), t.TempDir()
	t.Setenv("LOCALAPPDATA", local)
	exe := filepath.Join(src, "orbit.exe")
	os.WriteFile(exe, []byte("new orbit"), 0o700)
	os.WriteFile(filepath.Join(src, windowsLauncherName), []byte("new launcher"), 0o700)
	bin := filepath.Join(local, "orbit", "bin")
	os.MkdirAll(bin, 0o700)
	os.WriteFile(filepath.Join(bin, "orbit.exe"), []byte("old orbit"), 0o700)

	f := fakeWindowsTask{exists: true, running: true, stopped: true}
	f.onStop = func() {
		if b, _ := os.ReadFile(filepath.Join(bin, "orbit.exe")); string(b) != "old orbit" {
			t.Error("orbit.exe was replaced before the runner running it had stopped")
		}
	}
	f.install(t)
	var definition []byte
	inner := schtasks
	schtasks = func(args ...string) (string, error) {
		if args[0] == "/Create" {
			definition, _ = os.ReadFile(args[4])
		}
		return inner(args...)
	}

	svc, err := installWindowsTask(exe, home, nil)
	if err != nil {
		t.Fatal(err)
	}
	task := `/TN Orbit runner (walker)`
	want := []string{"/Query " + task, "/Change " + task + " /DISABLE", "stop " + home,
		"/Create " + task + " /XML " + filepath.Join(home, "runner-task.xml") + " /F", "/Run " + task}
	if strings.Join(f.calls, "|") != strings.Join(want, "|") {
		t.Fatalf("calls:\n  %s\nwant\n  %s", strings.Join(f.calls, "\n  "), strings.Join(want, "\n  "))
	}
	for name, content := range map[string]string{"orbit.exe": "new orbit", windowsLauncherName: "new launcher"} {
		if b, _ := os.ReadFile(filepath.Join(bin, name)); string(b) != content {
			t.Errorf("%s holds %q, want %q", name, b, content)
		}
	}
	if len(definition) < 2 || definition[0] != 0xFF || !strings.Contains(decodeUTF16(definition), xmlText(filepath.Join(bin, windowsLauncherName))) {
		t.Errorf("the task does not run the installed launcher: %q", decodeUTF16(definition))
	}
	if fileExists(filepath.Join(home, "runner-task.xml")) {
		t.Error("the definition file was left behind")
	}
	if svc.task != "Orbit runner (walker)" || svc.logPath != filepath.Join(home, "runner.log") || svc.how != "starts when walker signs in" {
		t.Errorf("service = %+v", svc)
	}
}

func TestRegisterRefusesAnOrbitWithoutItsLauncher(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	src := t.TempDir()
	exe := filepath.Join(src, "orbit.exe")
	os.WriteFile(exe, []byte("orbit"), 0o700)
	f := fakeWindowsTask{}
	f.install(t)
	_, err := installWindowsTask(exe, t.TempDir(), nil)
	if err == nil || !strings.Contains(err.Error(), windowsLauncherName+" is missing") {
		t.Fatalf("err = %v", err)
	}
	for _, c := range f.calls {
		if strings.HasPrefix(c, "/Create") {
			t.Fatal("a task was registered that would run no launcher")
		}
	}
}

func decodeUTF16(b []byte) string {
	units := make([]uint16, len(b)/2)
	for i := range units {
		units[i] = uint16(b[2*i]) | uint16(b[2*i+1])<<8
	}
	return string(utf16.Decode(units))
}

// `orbit status` reports the account's logon task as Task Scheduler has it, and only the task that runs
// this runner's home.
func TestStatusReadsTheAccountsLogonTask(t *testing.T) {
	home := filepath.Join(t.TempDir(), "Jo Doe", ".orbit")
	t.Setenv("ORBIT_HOME", home)
	u := &user.User{Username: `WIN-1\o'neil`}
	const task = "Orbit runner (o'neil)"
	ours := windowsLauncherArgs(filepath.Join(home, "runner.log"), home, `C:\o\orbit.exe`, nil)
	theirs := windowsLauncherArgs(`C:\other\runner.log`, home+"-other", `C:\o\orbit.exe`, nil)
	answer := func(state, args string) string {
		return state + "\r\n" + base64.StdEncoding.EncodeToString([]byte(args)) + "\r\n"
	}
	run := `schtasks /Run /TN "` + task + `"`
	status := func(state, summary, start string) localServiceStatus {
		return localServiceStatus{State: state, Manager: "task-scheduler", Name: task, Summary: summary, start: start}
	}
	unreadable := status("unknown", "Task Scheduler cannot be read here", "")
	for name, c := range map[string]struct {
		out  string
		err  error
		want localServiceStatus
	}{
		"running":              {out: answer("4", ours), want: status("running", "", "")},
		"home in another case": {out: answer("4", strings.ToUpper(ours)), want: status("running", "", "")},
		"stopped":              {out: answer("3", ours), want: status("not-running", "ready, not started", run)},
		"queued":               {out: answer("2", ours), want: status("not-running", "queued", run)},
		"disabled":             {out: answer("1", ours), want: status("not-running", "disabled", `schtasks /Change /TN "`+task+`" /ENABLE; `+run)},
		"no state":             {out: answer("0", ours), want: status("unknown", "Task Scheduler reported no state", "")},
		"removed":              {out: "none\r\n", want: status("not-installed", "", "")},
		"another home's task":  {out: answer("4", theirs), want: status("not-installed", "", "")},
		"PowerShell failed":    {err: errors.New("exit status 1"), want: unreadable},
		"an answer cut short":  {out: "4\r\n", want: unreadable},
	} {
		t.Run(name, func(t *testing.T) {
			answerServiceQueries(t, func(cmd string) (string, error) {
				if !strings.HasPrefix(cmd, "powershell.exe -NoProfile -NonInteractive -Command ") || !strings.Contains(cmd, "$_.Name -eq 'Orbit runner (o''neil)'") {
					t.Errorf("asked %q", cmd)
				}
				return c.out, c.err
			})
			if got := readWindowsTaskService(u); got != c.want {
				t.Errorf("got  %+v\nwant %+v", got, c.want)
			}
		})
	}
	running := status("running", "", "")
	if got, want := statusServiceLine(&statusService{State: running.State, Manager: running.Manager, Name: running.Name}), "task-scheduler "+task+", running"; got != want {
		t.Errorf("service line = %q, want %q", got, want)
	}
}
