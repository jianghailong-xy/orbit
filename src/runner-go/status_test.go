package main

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func statusTestNow() time.Time { return time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC) }

func statusTestBeat(ago time.Duration) *string {
	return strPtr(statusTestNow().Add(-ago).Format(time.RFC3339))
}

func statusTestConfig() *RunnerConfig {
	return &RunnerConfig{ServerURL: "https://orbit.example/", RunnerID: "runner-1", Name: "box"}
}

func statusTestOnlineMe() *MeResponse {
	return &MeResponse{
		ID: "runner-1", Name: "box", Online: true, LastHeartbeatAt: statusTestBeat(4 * time.Second), MaxConcurrent: 16,
		Agents: []RunnerAgent{{ID: "ws-1", Name: "orbit", WorkDir: "/srv/orbit"}},
	}
}

func statusTestOfflineMe(ago time.Duration) *MeResponse {
	me := statusTestOnlineMe()
	me.Online = false
	me.LastHeartbeatAt = statusTestBeat(ago)
	return me
}

var (
	statusRunning    = localServiceStatus{State: "running", Manager: "systemd", Name: "orbit-runner-alice.service"}
	statusStopped    = localServiceStatus{State: "not-running", Manager: "systemd", Name: "orbit-runner-alice.service", Summary: "inactive", start: "sudo systemctl start orbit-runner-alice.service"}
	statusNotInstall = localServiceStatus{State: "not-installed", Manager: "systemd"}
)

func statusTestReport(me *MeResponse, meErr error, svc localServiceStatus) *statusReport {
	return buildStatusReport(statusTestConfig(), me, meErr, svc, statusTestNow())
}

func statusKinds(r *statusReport) []string {
	var kinds []string
	for _, c := range r.Health.Checks {
		kinds = append(kinds, c.Kind)
	}
	return kinds
}

func statusHuman(r *statusReport, opts statusOptions) string {
	var out strings.Builder
	renderStatusHuman(&out, r, opts)
	return out.String()
}

func wantContains(t *testing.T, text string, wants ...string) {
	t.Helper()
	for _, want := range wants {
		if !strings.Contains(text, want) {
			t.Errorf("does not contain %q:\n%s", want, text)
		}
	}
}

func TestHumanAgo(t *testing.T) {
	for seconds, want := range map[int64]string{0: "just now", 1: "1s ago", 59: "59s ago", 60: "1m ago", 3599: "59m ago", 3600: "1h ago", 39705: "11h ago", 86400: "1d ago"} {
		if got := humanAgo(seconds); got != want {
			t.Errorf("humanAgo(%d) = %q, want %q", seconds, got, want)
		}
	}
}

func TestHeartbeatAgeSeconds(t *testing.T) {
	now := statusTestNow()
	if got := heartbeatAgeSeconds(statusTestBeat(11*time.Hour), now); got == nil || *got != 11*3600 {
		t.Errorf("11h ago = %v", got)
	}
	if heartbeatAgeSeconds(nil, now) != nil || heartbeatAgeSeconds(strPtr("not a time"), now) != nil {
		t.Error("a missing or unreadable heartbeat has an age")
	}
	if got := heartbeatAgeSeconds(statusTestBeat(-time.Hour), now); got == nil || *got != 0 {
		t.Errorf("a heartbeat in the future = %v, want 0", got)
	}
}

func TestStatusOnlineIsOK(t *testing.T) {
	r := statusTestReport(statusTestOnlineMe(), nil, statusRunning)
	if r.Health.State != "ok" || len(r.Health.Checks) != 0 || len(r.Next) != 0 {
		t.Fatalf("health = %+v, next = %v, want ok with nothing to do", r.Health, r.Next)
	}
	// scripts/hostd-e2e.sh reads these lines, and the help center's articles the first.
	text := statusHuman(r, statusOptions{})
	wantContains(t, text, "orbit "+version+" (", "\nrunner:  box (runner-1)\n", "\nserver:  https://orbit.example\n",
		"\nstatus:  online (last heartbeat 4s ago)\n", "\nhealth:  OK\n",
		"\nservice: systemd orbit-runner-alice.service, running\n", "\nwork:    1 workspace · 0 open projects · 16 slots")
	if strings.Contains(text, "config") || strings.Contains(text, "next:") {
		t.Errorf("an OK report shows the config path or a next step:\n%s", text)
	}
	if text := statusHuman(r, statusOptions{agents: true}); strings.Contains(text, "--agents lists them") || !strings.Contains(text, "\nworkspaces:\n") {
		t.Errorf("--agents points at itself or lists nothing:\n%s", text)
	}
}

func TestStatusOffline(t *testing.T) {
	cases := []struct {
		name  string
		me    *MeResponse
		svc   localServiceStatus
		kind  string
		short string
		next  []string
	}{
		{"service running", statusTestOfflineMe(11 * time.Hour), statusRunning, "runner.offline",
			"no heartbeat for 11h — its service is running here, but the control plane does not hear it",
			[]string{"check this machine's network, VPN or proxy, then run orbit doctor", "journalctl -u orbit-runner-alice.service -e"}},
		{"service stopped", statusTestOfflineMe(11 * time.Hour), statusStopped, "runner.offline",
			"no heartbeat for 11h — its service is not running (inactive)",
			[]string{"sudo systemctl start orbit-runner-alice.service", "journalctl -u orbit-runner-alice.service -e"}},
		{"no service", statusTestOfflineMe(3 * time.Minute), statusNotInstall, "runner.offline",
			"no heartbeat for 3m — no service runs it on this machine",
			[]string{"orbit run    # in the foreground, now", "orbit register --force    # installs the service; issues a new credential"}},
		{"never checked in", &MeResponse{Online: false}, statusRunning, "runner.never-checked-in",
			"has never checked in — its service is running here", nil},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := statusTestReport(c.me, nil, c.svc)
			if r.Health.State != "err" || len(r.Health.Checks) != 1 || r.Health.Checks[0].Kind != c.kind {
				t.Fatalf("health = %+v, want one err %s", r.Health, c.kind)
			}
			if !strings.HasPrefix(r.Health.Checks[0].Short, c.short) {
				t.Errorf("short = %q, want %q", r.Health.Checks[0].Short, c.short)
			}
			if c.next != nil && strings.Join(r.Next, "\n") != strings.Join(c.next, "\n") {
				t.Errorf("next = %q, want %q", r.Next, c.next)
			}
		})
	}
}

func TestStatusOnlineWithoutItsService(t *testing.T) {
	r := statusTestReport(statusTestOnlineMe(), nil, statusNotInstall)
	if r.Health.State != "warn" || strings.Join(statusKinds(r), ",") != "runner.no-service" {
		t.Fatalf("health = %+v", r.Health)
	}
	// orbit register on a registered machine issues a new credential: the next step says what that costs.
	if len(r.Next) != 1 || !strings.Contains(r.Next[0], "orbit register --force") || !strings.Contains(r.Next[0], "the runner running now stops") {
		t.Errorf("next = %q", r.Next)
	}

	r = statusTestReport(statusTestOnlineMe(), nil, statusStopped)
	if strings.Join(statusKinds(r), ",") != "runner.service-down" {
		t.Fatalf("health = %+v", r.Health)
	}
	if len(r.Next) != 1 || r.Next[0] != "stop that process, then: sudo systemctl start orbit-runner-alice.service" {
		t.Errorf("next = %q", r.Next)
	}
}

func TestStatusRefusedStarts(t *testing.T) {
	me := statusTestOnlineMe()
	me.Agents = []RunnerAgent{{
		ID: "ws-keyed", Name: "tea-cli @ Keyed",
		Projects: []RunsWithProject{{ID: "p1", Title: "Keyed", RunsWith: RunsWith{
			Source: "PROJECT_COORDINATOR", Refusal: strPtr(`the project's coordinator session "Keyed" runs on a credential that is no longer available (disabled).`),
		}}},
	}}
	r := statusTestReport(me, nil, statusRunning)
	if r.Health.State != "warn" || len(r.Health.Checks) != 1 {
		t.Fatalf("health = %+v", r.Health)
	}
	c := r.Health.Checks[0]
	if c.Kind != "workspace.refused" || c.Short != `1 start would be refused: "Keyed"` || !strings.Contains(c.Detail, "no longer available") {
		t.Errorf("check = %+v", c)
	}
	if len(r.Next) != 1 || r.Next[0] != "fix what the refusal names: https://orbit.example/settings/machines/runner-1" {
		t.Errorf("next = %q", r.Next)
	}
	if r.Workspaces.Refused != 1 || r.Workspaces.OpenProjects != 1 {
		t.Errorf("workspaces = %+v", r.Workspaces)
	}
}

func TestStatusNoWorkspaces(t *testing.T) {
	me := statusTestOnlineMe()
	me.Agents = nil
	r := statusTestReport(me, nil, statusRunning)
	if r.Health.State != "warn" || strings.Join(statusKinds(r), ",") != "workspace.none" {
		t.Fatalf("health = %+v", r.Health)
	}
	if r.Workspaces.Items == nil {
		t.Error("workspaces.items is null, want []")
	}
}

func TestStatusVersionDrift(t *testing.T) {
	old := version
	defer func() { version = old }()
	t.Setenv("ORBIT_HOME", "/home/alice/.orbit")

	version = "0.1.261-beta.108"
	me := statusTestOnlineMe()
	me.Version = strPtr("0.1.262")
	r := statusTestReport(me, nil, statusRunning)
	if strings.Join(statusKinds(r), ",") != "runner.version-drift" || r.Health.State != "warn" {
		t.Fatalf("health = %+v", r.Health)
	}
	if len(r.Next) != 1 || !strings.Contains(r.Next[0], "/home/alice/.orbit/bin/orbit status") {
		t.Errorf("an older binary: next = %q, want the runner's own binary", r.Next)
	}

	me.Version = strPtr("0.1.259")
	r = statusTestReport(me, nil, statusRunning)
	if len(r.Next) != 0 || !strings.Contains(r.Health.Checks[0].Detail, "updates itself") {
		t.Errorf("an older runner: check = %+v, next = %q; want it to update itself and nothing to do", r.Health.Checks[0], r.Next)
	}

	version = "dev"
	if r = statusTestReport(me, nil, statusRunning); len(r.Health.Checks) != 0 {
		t.Errorf("a dev build reports drift: %+v", r.Health)
	}
}

func TestStatusServerFailures(t *testing.T) {
	cases := []struct {
		name  string
		err   error
		code  string
		state string
		next  string
	}{
		{"401", &transportHTTPError{statusCode: 401}, "runner.credential-invalid", "err", "orbit register --server https://orbit.example --force"},
		{"403 disabled", &transportHTTPError{statusCode: 403, body: `{"code":"ACCOUNT_DISABLED","requiredAction":"ask an administrator to re-enable it"}`},
			"runner.account-disabled", "err", "ask an administrator to re-enable it"},
		{"403 other", &transportHTTPError{statusCode: 403, body: `{"code":"RUNNER_REVOKED"}`}, "runner.refused", "err", "ask the account's owner about this runner"},
		{"404", &transportHTTPError{statusCode: 404}, "runner.not-found", "err", "orbit register --server https://orbit.example --force"},
		{"503", &transportHTTPError{statusCode: 503}, "runner.server-error", "warn", "try again in a minute"},
		{"network", errors.New(`Get "https://orbit.example/api/runner/me": connection refused`), "runner.unreachable", "warn", "curl -fsS https://orbit.example/healthz"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := statusTestReport(nil, c.err, statusRunning)
			if r.Error == nil || r.Error.Code != c.code || r.Health.State != c.state {
				t.Fatalf("error = %+v, health = %s; want %s, %s", r.Error, r.Health.State, c.code, c.state)
			}
			if len(r.Next) == 0 || r.Next[0] != c.next {
				t.Errorf("next = %q, want %q first", r.Next, c.next)
			}
			if r.Runner.Online != nil || r.Workspaces != nil {
				t.Error("a report without an answer claims presence or workspaces")
			}
		})
	}
	r := statusTestReport(nil, &transportHTTPError{statusCode: 403, body: `{"code":"RUNNER_REVOKED"}`}, statusRunning)
	if r.Error.ServerCode != "RUNNER_REVOKED" || !strings.Contains(r.Error.Message, "RUNNER_REVOKED") || strings.Contains(r.Error.Message, "disabled") {
		t.Errorf("a 403 that is not ACCOUNT_DISABLED = %+v", r.Error)
	}
}

func TestStatusServerFailureShowsLocalFacts(t *testing.T) {
	r := statusTestReport(nil, &transportHTTPError{statusCode: 401}, statusStopped)
	wantContains(t, statusHuman(r, statusOptions{}),
		"health:  ERR", "[runner.credential-invalid]", "[runner.service-down]",
		"status:  unknown (the control plane refused this runner's credential)",
		"service: systemd orbit-runner-alice.service, not running (inactive)",
		"work:    unknown — the control plane did not answer",
		"next:    orbit register --server https://orbit.example --force")
}

func TestSystemdServiceFrom(t *testing.T) {
	cases := []struct {
		name, state, summary string
		props                map[string]string
	}{
		{"running", "running", "", map[string]string{"LoadState": "loaded", "ActiveState": "active"}},
		{"inactive", "not-running", "inactive", map[string]string{"LoadState": "loaded", "ActiveState": "inactive"}},
		{"failed", "not-running", "failed: exited with status 1", map[string]string{"LoadState": "loaded", "ActiveState": "failed", "ExecMainCode": "1", "ExecMainStatus": "1"}},
		{"masked", "not-running", "masked", map[string]string{"LoadState": "masked", "ActiveState": "inactive"}},
		{"starting", "not-running", "starting", map[string]string{"LoadState": "loaded", "ActiveState": "activating"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := systemdServiceFrom("orbit-runner-alice.service", c.props)
			if got.State != c.state || got.Summary != c.summary {
				t.Errorf("state/summary = %q/%q, want %q/%q", got.State, got.Summary, c.state, c.summary)
			}
		})
	}
}

// statusUnits is a host's units: the files in serviceUnitDir, and what systemctl show answers.
type statusUnits map[string]map[string]string

func (u statusUnits) show(unit string) (map[string]string, error) {
	if p, ok := u[unit]; ok {
		return p, nil
	}
	return map[string]string{"LoadState": "not-found", "ActiveState": "inactive"}, nil
}

func statusTestHost(t *testing.T, home string, files map[string]string) *user.User {
	t.Helper()
	dir := t.TempDir()
	prev := serviceUnitDir
	serviceUnitDir = dir
	t.Cleanup(func() { serviceUnitDir = prev })
	t.Setenv("ORBIT_HOME", home)
	for name, body := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return &user.User{Username: "alice", Uid: "1000", HomeDir: "/home/alice"}
}

const statusTemplate = "[Service]\nUser=%I\n"

func TestReadSystemdServicePicksThisRunnersUnit(t *testing.T) {
	enabled := map[string]string{"LoadState": "loaded", "ActiveState": "active", "UnitFileState": "enabled", "InvocationID": "abc"}
	neverSetUp := map[string]string{"LoadState": "loaded", "ActiveState": "inactive", "UnitFileState": "disabled"}
	stoppedEnabled := map[string]string{"LoadState": "loaded", "ActiveState": "inactive", "UnitFileState": "enabled"}
	ownUnit := "orbit-runner-alice.service"
	instance := "orbit-runner@alice.service"
	unitNaming := func(home string) string {
		return "[Service]\nEnvironment=HOME=/home/alice\nEnvironment=ORBIT_HOME=" + home + "\nEnvironment=PATH=/bin\n"
	}

	cases := []struct {
		name  string
		home  string
		files map[string]string
		units statusUnits
		state string
		unit  string
	}{
		{"the account's own unit", "/home/alice/.orbit", map[string]string{ownUnit: unitNaming("/home/alice/.orbit")},
			statusUnits{ownUnit: enabled}, "running", ownUnit},
		{"the account's unit runs another home", "/tmp/iso", map[string]string{ownUnit: unitNaming("/home/alice/.orbit")},
			statusUnits{ownUnit: enabled}, "not-installed", ""},
		{"the account's instance", "/home/alice/.orbit", map[string]string{"orbit-runner@.service": statusTemplate},
			statusUnits{instance: enabled}, "running", instance},
		// An instance runs the account's ~/.orbit: a runner in another home is not the one it runs.
		{"an instance for another home", "/tmp/iso", map[string]string{"orbit-runner@.service": statusTemplate},
			statusUnits{instance: enabled}, "not-installed", ""},
		// Every instance of an installed template loads: one never set up is not installed.
		{"an instance never set up", "/home/alice/.orbit", map[string]string{"orbit-runner@.service": statusTemplate},
			statusUnits{instance: neverSetUp}, "not-installed", ""},
		{"an instance stopped", "/home/alice/.orbit", map[string]string{"orbit-runner@.service": statusTemplate},
			statusUnits{instance: stoppedEnabled}, "not-running", instance},
		{"the legacy unit", "/home/alice/.orbit", map[string]string{"orbit-runner.service": unitNaming("/home/alice/.orbit")},
			statusUnits{"orbit-runner.service": enabled}, "running", "orbit-runner.service"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			u := statusTestHost(t, c.home, c.files)
			got := readSystemdService(u, c.units.show)
			if got.State != c.state || got.Name != c.unit {
				t.Errorf("service = %+v, want %s %q", got, c.state, c.unit)
			}
		})
	}

	u := statusTestHost(t, "/home/alice/.orbit", nil)
	got := readSystemdService(u, func(string) (map[string]string, error) { return nil, errors.New("systemctl: not found") })
	if got.State != "unknown" {
		t.Errorf("without systemd = %+v, want unknown", got)
	}
}

// A runner register installed as the account's user unit is read from the account's own service
// manager, and what starts it again needs no sudo; a user unit for another home is not this runner's.
func TestReadUserSystemdServiceReadsTheAccountsUserUnit(t *testing.T) {
	home := t.TempDir()
	u := &user.User{Username: "alice", Uid: "1000", HomeDir: home}
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("ORBIT_HOME", filepath.Join(home, ".orbit"))
	dir := userUnitDir(home)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	unit := renderRunnerUnit("alice", "", "default.target", "/x/orbit", home, filepath.Join(home, ".orbit"), "/bin", nil)
	if err := os.WriteFile(filepath.Join(dir, "orbit-runner-alice.service"), []byte(unit), 0o644); err != nil {
		t.Fatal(err)
	}
	failed := statusUnits{"orbit-runner-alice.service": {"LoadState": "loaded", "ActiveState": "failed"}}
	got, ok := readUserSystemdService(u, failed.show)
	if !ok || got.State != "not-running" || got.Manager != "systemd-user" || got.start != "systemctl --user start orbit-runner-alice.service" {
		t.Errorf("service = %+v, ok = %v", got, ok)
	}
	if hint := statusLogHint(&statusService{Manager: got.Manager, Name: got.Name}); hint != "journalctl --user-unit orbit-runner-alice.service -e" {
		t.Errorf("log hint = %q", hint)
	}
	t.Setenv("ORBIT_HOME", "/tmp/iso")
	if _, ok := readUserSystemdService(u, failed.show); ok {
		t.Error("a user unit for another home was read as this runner's")
	}
}

// The Mac's own agent (installed 2026-11-24) puts the key and its string on separate lines, which a
// one-line match read as no service at all.
func TestPlistNamesHome(t *testing.T) {
	split := "<dict>\n\t\t<key>ORBIT_HOME</key>\n\t\t<string>/Users/long/.orbit</string>\n\t</dict>"
	oneLine := "<key>ORBIT_HOME</key><string>/Users/long/.orbit</string>"
	for _, plist := range []string{split, oneLine} {
		if !plistNamesHome(plist, "/Users/long/.orbit") {
			t.Errorf("%q does not name /Users/long/.orbit", plist)
		}
		if plistNamesHome(plist, "/tmp/iso") || plistNamesHome(plist, "/Users/long/.orbit/x") {
			t.Errorf("%q names another home", plist)
		}
	}
}

func TestLaunchdServiceFrom(t *testing.T) {
	const domain, plist = "gui/501", "/Users/alice/Library/LaunchAgents/com.orbit.runner.plist"
	cases := []struct {
		name      string
		out       string
		err       error
		installed bool
		state     string
		summary   string
		start     string
	}{
		{"running", `"PID" = 501;`, nil, true, "running", "", ""},
		{"loaded, not running", `"LastExitStatus" = 0;`, nil, true, "not-running", "loaded, not running", "launchctl kickstart gui/501/com.orbit.runner"},
		{"crashed", `"LastExitStatus" = 256;`, nil, true, "not-running", "exited with status 1", "launchctl kickstart gui/501/com.orbit.runner"},
		{"not loaded", "", errors.New("exit status 113"), true, "not-running", "not loaded", "launchctl bootstrap gui/501 " + plist},
		{"not installed", "", errors.New("exit status 113"), false, "not-installed", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := launchdServiceFrom(c.out, c.err, c.installed, domain, plist)
			if got.State != c.state || got.Summary != c.summary || got.start != c.start {
				t.Errorf("service = %+v, want %s %q %q", got, c.state, c.summary, c.start)
			}
		})
	}
}

func TestStatusShortAndCheckLines(t *testing.T) {
	online := statusTestReport(statusTestOnlineMe(), nil, statusRunning)
	if got := statusShortLine(online); got != "box · ok · online, last heartbeat 4s ago · 1 workspace" {
		t.Errorf("short = %q", got)
	}
	if got := statusCheckLine(online); got != "online" {
		t.Errorf("check = %q", got)
	}
	offline := statusTestReport(statusTestOfflineMe(11*time.Hour), nil, statusRunning)
	if got := statusCheckLine(offline); got != "offline: last heartbeat 11h ago" {
		t.Errorf("check = %q", got)
	}
	missing := statusConfigFailure(os.ErrNotExist, statusTestNow())
	if statusShortLine(missing) != "not registered" || statusCheckLine(missing) != "not registered" {
		t.Errorf("no runner: short %q, check %q", statusShortLine(missing), statusCheckLine(missing))
	}
}

func TestStatusExitCodes(t *testing.T) {
	cases := []struct {
		name         string
		r            *statusReport
		plain, check int
	}{
		{"online", statusTestReport(statusTestOnlineMe(), nil, statusRunning), 0, 0},
		{"offline", statusTestReport(statusTestOfflineMe(time.Hour), nil, statusRunning), 0, 3},
		{"no runner", statusConfigFailure(os.ErrNotExist, statusTestNow()), 0, 3},
		{"credential refused", statusTestReport(nil, &transportHTTPError{statusCode: 401}, statusRunning), 1, 3},
		{"unreachable", statusTestReport(nil, errors.New("connection refused"), statusRunning), 1, 4},
		{"invalid config", statusConfigFailure(errRunnerConfigInvalid, statusTestNow()), 1, 4},
	}
	code := func(err error) int {
		var exit *cliExitError
		if errors.As(err, &exit) {
			return exit.code
		}
		return 0
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := code(statusExitFor(c.r, statusOptions{})); got != c.plain {
				t.Errorf("exit = %d, want %d", got, c.plain)
			}
			if got := code(statusExitFor(c.r, statusOptions{check: true})); got != c.check {
				t.Errorf("--check exit = %d, want %d", got, c.check)
			}
		})
	}
}

func TestStatusJSON(t *testing.T) {
	var out strings.Builder
	writeStatusReport(&out, statusTestReport(statusTestOnlineMe(), nil, statusRunning), statusOptions{json: true, check: true})
	var doc map[string]any
	if err := json.Unmarshal([]byte(out.String()), &doc); err != nil {
		t.Fatalf("--json is not JSON: %v\n%s", err, out.String())
	}
	runner, _ := doc["runner"].(map[string]any)
	health, _ := doc["health"].(map[string]any)
	workspaces, _ := doc["workspaces"].(map[string]any)
	if doc["schemaVersion"] != float64(1) || runner["online"] != true || health["state"] != "ok" || workspaces["count"] != float64(1) {
		t.Errorf("--json = %s", out.String())
	}
	if next, ok := doc["next"].([]any); !ok || len(next) != 0 {
		t.Errorf("next = %v, want []", doc["next"])
	}
	if strings.Contains(out.String(), "config") {
		t.Errorf("--json carries the config: %s", out.String())
	}
}

func TestStatusWithoutConfig(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	var out strings.Builder
	if err := cmdStatus(nil, &out, io.Discard); err != nil {
		t.Fatalf("status without a config = %v, want exit 0", err)
	}
	wantContains(t, out.String(), "health:  ERR", "no runner registered on this machine", "next:    orbit register")

	out.Reset()
	var exit *cliExitError
	if err := cmdStatus([]string{"--check"}, &out, io.Discard); !errors.As(err, &exit) || exit.code != statusExitNotOnline {
		t.Errorf("--check without a runner = %v, want exit 3", err)
	}
	if out.String() != "not registered\n" {
		t.Errorf("--check output = %q", out.String())
	}
}

func TestStatusConfigProblems(t *testing.T) {
	cases := []struct {
		name, code string
		write      func(path string) error
	}{
		{"invalid JSON", "runner.config-invalid", func(p string) error { return os.WriteFile(p, []byte("{"), 0o600) }},
		{"incomplete", "runner.config-incomplete", func(p string) error { return os.WriteFile(p, []byte("{}"), 0o600) }},
		{"unreadable", "runner.config-unreadable", func(p string) error { return os.Mkdir(p, 0o755) }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			dir := t.TempDir()
			t.Setenv("ORBIT_HOME", dir)
			if err := c.write(filepath.Join(dir, "config.json")); err != nil {
				t.Fatal(err)
			}
			var out strings.Builder
			err := cmdStatus([]string{"--json"}, &out, io.Discard)
			var exit *cliExitError
			if !errors.As(err, &exit) || exit.code != statusExitCannotAnswer {
				t.Fatalf("exit = %v, want 1", err)
			}
			var doc struct {
				Error struct{ Code string } `json:"error"`
			}
			if err := json.Unmarshal([]byte(out.String()), &doc); err != nil || doc.Error.Code != c.code {
				t.Errorf("error.code = %q (%v), want %q", doc.Error.Code, err, c.code)
			}
		})
	}
}

func TestStatusUsage(t *testing.T) {
	for _, args := range [][]string{{"--nope"}, {"extra"}, {"--json", "--short"}, {"--short", "--agents"}} {
		var exit *cliExitError
		if err := cmdStatus(args, io.Discard, io.Discard); !errors.As(err, &exit) || exit.code != statusExitUsage {
			t.Errorf("orbit status %v = %v, want exit 2", args, err)
		}
	}
}
