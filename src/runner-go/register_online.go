package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"time"
)

// Before `orbit register` says a machine is online, the service it started has to have been heard
// from: the control plane reports a heartbeat later than the one it reported before the service
// started. Nothing short of that says the runner works. systemd and launchd start a runner that exits
// a moment later as readily as one that stays up, and the control plane's own "online" can come from
// a beat older than this registration. A runner beats as soon as it has started (runloop.go), so a
// healthy one is heard from within seconds.

// runnerService is the background service a registration started: what to ask whether it is still
// running, and where its log is.
type runnerService struct {
	unit    string // the systemd unit, e.g. orbit-runner-alice.service or orbit-runner@alice.service
	label   string // the launchd agent's label
	logPath string // the file the launchd agent writes its output to
	// logFrom is logPath's size when the agent was loaded: the file outlives every runner that wrote
	// to it, and what this one logs starts there.
	logFrom int64
	// userUnit says unit is the account's own (systemctl --user), not the system's.
	userUnit bool
	task     string   // the Windows scheduled task (service_windows_task.go)
	how      string   // how it comes back: "runs at boot", "starts at login" or that it does not
	notes    []string // what its owner has to know about that, when anything
}

// What register waits for. onlineWait bounds it: past it, a runner still not heard from is reported,
// whatever it is doing. Long enough for one that first updates itself: a runner older than the release
// downloads it before it beats (superviseSelfUpdates). Vars so a test need not sit through them.
var (
	onlineWait = 2 * time.Minute
	onlinePoll = time.Second
)

// serviceQuery runs a command for its standard output: systemctl, journalctl and launchctl, asked
// about the service. A var so a test can answer in their place.
var serviceQuery = execStdout

// serviceState is what the service manager says about the service.
type serviceState struct {
	down    bool   // it is not running and is not about to be, or it keeps exiting
	summary string // what happened to it, when down
}

// onlineWatch waits for the control plane to hear from a runner its service just started.
type onlineWatch struct {
	server string
	me     func() (*MeResponse, error)
	// state reads the service manager; ok is false when it could not be read.
	state func() (serviceState, bool)
	sleep func(time.Duration)
	now   func() time.Time
	wait  time.Duration
	poll  time.Duration
}

// notOnline is why a started service was not heard from.
type notOnline struct{ reason string }

func (e *notOnline) Error() string { return e.reason }

// until waits until the control plane reports a heartbeat later than before's: a runner it had never
// heard from (before.LastHeartbeatAt nil) is online at its first beat. before is nil when it could not
// be read; then the first answer to arrive stands in for it, and only a beat after that one counts.
// It returns nil once the runner is heard from, and the reason it was not otherwise: the service went
// down, the control plane refused the credential, or the wait ran out.
func (w onlineWatch) until(before *MeResponse) error {
	known := before != nil
	var last *string
	if known {
		last = before.LastHeartbeatAt
	}
	var askErr error
	deadline := w.now().Add(w.wait)
	for {
		w.sleep(w.poll)
		me, err := w.me()
		switch {
		case err == nil && !known:
			known, last = true, me.LastHeartbeatAt
		case err == nil && beatAfter(me.LastHeartbeatAt, last):
			return nil
		case isTransportHTTPStatus(err, 401):
			return &notOnline{fmt.Sprintf("%s no longer accepts its credential", w.server)}
		case err != nil:
			askErr = err
		}
		if st, ok := w.state(); ok && st.down {
			return &notOnline{fmt.Sprintf("%s, and %s has not heard from it", st.summary, w.server)}
		}
		if w.now().After(deadline) {
			if askErr != nil && !known {
				return &notOnline{fmt.Sprintf("%s could not be asked whether it has heard from it (%s)", w.server, firstLine(askErr.Error()))}
			}
			return &notOnline{fmt.Sprintf("%s has not heard from it in %s", w.server, w.wait.Round(time.Second))}
		}
	}
}

// beatAfter reports whether the control plane's last-heartbeat reading moved past before: from never
// to a beat, or to a later one.
func beatAfter(after, before *string) bool {
	if after == nil {
		return false
	}
	if before == nil {
		return true
	}
	a, errA := time.Parse(time.RFC3339Nano, *after)
	b, errB := time.Parse(time.RFC3339Nano, *before)
	if errA != nil || errB != nil {
		return *after != *before
	}
	return a.After(b)
}

// systemdState reads unit from systemd. restartsBefore is its restart count when it was started, so
// that only the restarts since count. A unit that is gone, failed or stopped is down, and so is one
// restarted twice since: the runner exits within moments when it cannot start, and its unit restarts
// it every 5 s.
func systemdState(unit string, userUnit bool, restartsBefore int) (serviceState, bool) {
	props, ok := systemdProps(unit, userUnit)
	if !ok {
		return serviceState{}, false
	}
	restarts := atoiOr(props["NRestarts"], 0) - restartsBefore
	how := systemdExitText(props)
	switch {
	case props["LoadState"] == "not-found":
		return serviceState{down: true, summary: unit + " is no longer installed"}, true
	case props["ActiveState"] == "failed", props["ActiveState"] == "inactive":
		summary := unit + " is " + props["ActiveState"]
		if how != "" {
			summary = unit + " " + how + " and is " + props["ActiveState"]
		}
		return serviceState{down: true, summary: summary}, true
	case restarts >= 2:
		if how == "" {
			how = "keeps exiting"
		}
		return serviceState{down: true, summary: fmt.Sprintf("%s %s and was restarted %d times", unit, how, restarts)}, true
	}
	return serviceState{}, true
}

// systemdExitText is how a unit's main process ended, from the properties systemctl
// reports: "" when it did not exit by itself.
func systemdExitText(props map[string]string) string {
	switch props["ExecMainCode"] {
	case "1": // CLD_EXITED
		return "exited with status " + props["ExecMainStatus"]
	case "2", "3": // CLD_KILLED, CLD_DUMPED
		return "was killed by signal " + props["ExecMainStatus"]
	}
	return ""
}

// systemdRestarts is unit's restart count now, for systemdState to count from.
func systemdRestarts(unit string, userUnit bool) int {
	props, _ := systemdProps(unit, userUnit)
	return atoiOr(props["NRestarts"], 0)
}

// systemdShow asks systemd about unit and returns what it said, even for a unit it does
// not know (LoadState=not-found). The error is systemctl's own, so a host without
// systemd is told apart from a host that has no such unit. userUnit asks the account's
// own service manager (systemctl --user) instead of the system's.
func systemdShow(unit string, userUnit bool) (map[string]string, error) {
	args := []string{"show", unit, "--property=LoadState,ActiveState,SubState,NRestarts,ExecMainCode,ExecMainStatus,UnitFileState,InvocationID"}
	if userUnit {
		args = append([]string{"--user"}, args...)
	}
	out, err := serviceQuery("systemctl", args...)
	if err != nil {
		return nil, err
	}
	props := map[string]string{}
	for _, line := range strings.Split(out, "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
			props[k] = v
		}
	}
	return props, nil
}

func systemdProps(unit string, userUnit bool) (map[string]string, bool) {
	props, err := systemdShow(unit, userUnit)
	return props, err == nil && props["ActiveState"] != ""
}

// launchdExitGaps is how many polls may find the agent not running after a failed exit before that is a
// verdict: KeepAlive starts it again, at most every 10 s, so one exit shows as up to 10 of them at a poll a
// second, and more mean it exited again.
const launchdExitGaps = 12

// launchdState reads the agent from launchd: not loaded is down, and so is an agent that keeps exiting.
// gaps counts the polls so far that found it not running after a failed exit.
func launchdState(label string, gaps *int) (serviceState, bool) {
	out, err := serviceQuery("launchctl", "list", label)
	if err != nil {
		return serviceState{down: true, summary: label + " is not loaded"}, true
	}
	pid, exit := plistValue(out, "PID"), plistValue(out, "LastExitStatus")
	if pid != "" || exit == "" || exit == "0" {
		return serviceState{}, true
	}
	if *gaps++; *gaps <= launchdExitGaps {
		return serviceState{}, true
	}
	return serviceState{down: true, summary: fmt.Sprintf("%s %s and keeps being started again", label, waitStatusText(exit))}, true
}

// waitStatusText says what launchd's LastExitStatus, a wait status, means: 256 is exit status 1.
func waitStatusText(status string) string {
	n, err := strconv.Atoi(status)
	switch {
	case err != nil:
		return "exited (status " + status + ")"
	case n&0x7f != 0:
		return fmt.Sprintf("was killed by signal %d", n&0x7f)
	}
	return fmt.Sprintf("exited with status %d", n>>8)
}

// plistValue is key's value in `launchctl list <label>` output, whose lines read `"PID" = 501;`.
func plistValue(out, key string) string {
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), "=")
		if ok && strings.Trim(strings.TrimSpace(k), `"`) == key {
			return strings.Trim(strings.TrimSuffix(strings.TrimSpace(v), ";"), `"`)
		}
	}
	return ""
}

// serviceLog is the end of what the service has logged since it started, at most n lines, or nothing
// when it cannot be read: for a unit, its journal since started, which journalctl shows an account for
// its own runner only when the journal is persistent; for a LaunchAgent, its file from logFrom on.
func serviceLog(svc *runnerService, started time.Time, n int) []string {
	var text string
	switch {
	case svc.unit != "":
		args := []string{"-u", svc.unit}
		if svc.userUnit {
			args = []string{"--user-unit", svc.unit}
		}
		out, err := serviceQuery("journalctl", append(args, "--since", "@"+strconv.FormatInt(started.Unix(), 10),
			"--no-pager", "--output=cat", "-n", strconv.Itoa(n))...)
		if err != nil {
			return nil
		}
		text = out
	case svc.logPath != "":
		b, err := os.ReadFile(svc.logPath)
		if err != nil {
			return nil
		}
		if svc.logFrom <= int64(len(b)) { // a shorter file was started anew: all of it is this start's
			b = b[svc.logFrom:]
		}
		text = string(b)
	}
	var lines []string
	for _, line := range strings.Split(text, "\n") {
		if line = strings.TrimRight(line, " \r"); line != "" && !strings.HasPrefix(line, "-- ") {
			lines = append(lines, line)
		}
	}
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines
}

// whereToLook is the commands that show the service's state and its whole log.
func (svc *runnerService) whereToLook() []string {
	if svc.userUnit {
		return []string{"systemctl --user status " + svc.unit, "journalctl --user-unit " + svc.unit + " -e"}
	}
	if svc.unit != "" {
		return []string{"systemctl status " + svc.unit, "journalctl -u " + svc.unit + " -e"}
	}
	if svc.task != "" {
		return []string{`schtasks /Query /TN "` + svc.task + `" /V /FO LIST`, `Get-Content -Tail 100 "` + svc.logPath + `"`}
	}
	return []string{"launchctl list " + svc.label, "tail -n 100 " + svc.logPath}
}

// printNotOnline says that the service started for name was not heard from, why, what it logged and
// where to look further.
func printNotOnline(w io.Writer, name string, svc *runnerService, err error, logLines []string) {
	var why *notOnline
	reason := err.Error()
	if errors.As(err, &why) {
		reason = why.reason
	}
	fmt.Fprintf(w, "\n✗ %s did not come online: %s.\n", name, reason)
	if len(logLines) > 0 {
		fmt.Fprintln(w, "  Its log ends:")
		for _, line := range logLines {
			fmt.Fprintf(w, "    %s\n", line)
		}
	}
	fmt.Fprintln(w, "  Look further with:")
	for _, cmd := range svc.whereToLook() {
		fmt.Fprintf(w, "    %s\n", cmd)
	}
}

func atoiOr(s string, fallback int) int {
	if n, err := strconv.Atoi(strings.TrimSpace(s)); err == nil {
		return n
	}
	return fallback
}
