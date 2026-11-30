package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

// `orbit status` says where this machine stands: what the control plane last heard from its
// runner, whether the runner's service is running here, and whether work started on it would be
// refused. It only reads. The report leads with a verdict — OK, WARN (something needs a person,
// but the machine can work) or ERR (it cannot take work now) — names only what needs a person,
// and ends with the next step. What it cannot know it calls unknown.
const (
	statusExitOK           = 0
	statusExitCannotAnswer = 1
	statusExitUsage        = 2
	statusExitNotOnline    = 3
	statusExitUnknown      = 4
)

// cliExitError is the exit status a command chose, for main to apply once its report is written.
// err, when set, is printed to stderr.
type cliExitError struct {
	code int
	err  error
}

func (e *cliExitError) Error() string {
	if e.err != nil {
		return e.err.Error()
	}
	return fmt.Sprintf("exit status %d", e.code)
}

func (e *cliExitError) Unwrap() error { return e.err }

type statusOptions struct{ json, short, check, agents bool }

// statusReport is `orbit status --json`, schemaVersion 1.
type statusReport struct {
	SchemaVersion int               `json:"schemaVersion"`
	CheckedAt     string            `json:"checkedAt"`
	CLI           statusCLI         `json:"cli"`
	Runner        *statusRunner     `json:"runner"`  // nil: no usable config
	Service       *statusService    `json:"service"` // nil: no usable config
	Health        statusHealth      `json:"health"`
	Workspaces    *statusWorkspaces `json:"workspaces"` // nil: the control plane did not answer
	Error         *statusError      `json:"error"`
	Next          []string          `json:"next"`
}

type statusCLI struct {
	Version   string `json:"version"`
	SourceSHA string `json:"sourceSha"`
}

type statusRunner struct {
	ID                  string   `json:"id"`
	Name                string   `json:"name"`
	Server              string   `json:"server"`
	Labels              []string `json:"labels"`
	Online              *bool    `json:"online"` // nil: unknown
	LastHeartbeatAt     *string  `json:"lastHeartbeatAt"`
	HeartbeatAgeSeconds *int64   `json:"heartbeatAgeSeconds"`
	Version             *string  `json:"version"`
	MaxConcurrent       *int     `json:"maxConcurrent"`
}

type statusService struct {
	State   string `json:"state"` // running | not-running | not-installed | unknown
	Manager string `json:"manager,omitempty"`
	Name    string `json:"name,omitempty"`
	Summary string `json:"summary,omitempty"`
	// start is the command that starts it again; not part of the JSON, which carries it in next.
	start string
}

type statusHealth struct {
	State  string        `json:"state"` // ok | warn | err: the worst check
	Checks []statusCheck `json:"checks"`
}

type statusCheck struct {
	Kind   string `json:"kind"`
	Level  string `json:"level"` // warn | err
	Short  string `json:"short"`
	Detail string `json:"detail,omitempty"`
}

type statusWorkspaces struct {
	Count        int           `json:"count"`
	OpenProjects int           `json:"openProjects"`
	Refused      int           `json:"refused"`
	Items        []RunnerAgent `json:"items"`
}

type statusError struct {
	Code       string `json:"code"`
	Message    string `json:"message"`
	StatusCode int    `json:"statusCode,omitempty"`
	ServerCode string `json:"serverCode,omitempty"`
}

func cmdStatus(args []string, out, errW io.Writer) error {
	flags := newCLIFlagSet("orbit status")
	jsonOut := flags.Bool("json", false, "")
	short := flags.Bool("short", false, "")
	check := flags.Bool("check", false, "")
	agents := flags.Bool("agents", false, "")
	usage := func(err error) error {
		return &cliExitError{code: statusExitUsage, err: fmt.Errorf("orbit status: %w (see orbit status --help)", err)}
	}
	if err := flags.Parse(args); err != nil {
		return usage(err)
	}
	if err := rejectTrailing(flags); err != nil {
		return usage(err)
	}
	if n := countTrue(*jsonOut, *short, *agents); n > 1 {
		return usage(errors.New("--json, --short and --agents cannot be combined"))
	}
	opts := statusOptions{json: *jsonOut, short: *short, check: *check, agents: *agents}

	now := time.Now()
	var r *statusReport
	cfg, err := readRunnerConfig()
	if err == nil && (cfg.ServerURL == "" || cfg.RunnerID == "") {
		err = errRunnerConfigIncomplete
	}
	if err != nil {
		r = statusConfigFailure(err, now)
	} else {
		svc := readLocalService()
		me, meErr := newCallerTransport(cfg.ServerURL, cfg.RunnerToken, runnerCallerCLI).me()
		r = buildStatusReport(cfg, me, meErr, svc, now)
	}
	writeStatusReport(out, r, opts)
	return statusExitFor(r, opts)
}

func countTrue(bs ...bool) int {
	n := 0
	for _, b := range bs {
		if b {
			n++
		}
	}
	return n
}

func writeStatusReport(w io.Writer, r *statusReport, opts statusOptions) {
	switch {
	case opts.json:
		enc := json.NewEncoder(w)
		enc.SetEscapeHTML(false)
		_ = enc.Encode(r)
	case opts.short:
		fmt.Fprintln(w, statusShortLine(r))
	case opts.check && !opts.agents:
		fmt.Fprintln(w, statusCheckLine(r))
	default:
		renderStatusHuman(w, r, opts)
	}
}

// statusExitFor is 0 whenever a report could be given, whatever it says; --check instead answers
// "is it online": 0 yes, 3 known not to be, 4 cannot tell.
func statusExitFor(r *statusReport, opts statusOptions) error {
	code := statusExitOK
	switch {
	case opts.check:
		code = statusCheckExitCode(r)
	case r.Error != nil && r.Error.Code != "runner.not-registered":
		code = statusExitCannotAnswer
	}
	if code == statusExitOK {
		return nil
	}
	return &cliExitError{code: code}
}

// statusNotOnlineErrors are the failures that settle the runner is not online: there is none, or
// the control plane will not take its credential.
var statusNotOnlineErrors = map[string]bool{
	"runner.not-registered":     true,
	"runner.credential-invalid": true,
	"runner.account-disabled":   true,
	"runner.refused":            true,
	"runner.not-found":          true,
}

func statusCheckExitCode(r *statusReport) int {
	switch {
	case r.Error != nil && statusNotOnlineErrors[r.Error.Code]:
		return statusExitNotOnline
	case r.Error != nil || r.Runner == nil || r.Runner.Online == nil:
		return statusExitUnknown
	case *r.Runner.Online:
		return statusExitOK
	}
	return statusExitNotOnline
}

func newStatusReport(now time.Time) *statusReport {
	return &statusReport{
		SchemaVersion: 1,
		CheckedAt:     now.UTC().Format(time.RFC3339),
		CLI:           statusCLI{Version: version, SourceSHA: sourceSHA},
		Health:        statusHealth{Checks: []statusCheck{}},
		Next:          []string{},
	}
}

// add records a check and the steps that put it right.
func (r *statusReport) add(c statusCheck, next ...string) {
	r.Health.Checks = append(r.Health.Checks, c)
	r.Next = append(r.Next, next...)
}

func (r *statusReport) settle() {
	r.Health.State = "ok"
	for _, c := range r.Health.Checks {
		if c.Level == "err" {
			r.Health.State = "err"
			return
		}
		r.Health.State = "warn"
	}
}

func statusConfigFailure(err error, now time.Time) *statusReport {
	r := newStatusReport(now)
	var c statusCheck
	var next []string
	switch {
	case errors.Is(err, fs.ErrNotExist):
		c = statusCheck{Kind: "runner.not-registered", Level: "err", Short: "no runner registered on this machine"}
		next = []string{"orbit register"}
	case errors.Is(err, errRunnerConfigInvalid), errors.Is(err, errRunnerConfigIncomplete):
		kind := "runner.config-invalid"
		if errors.Is(err, errRunnerConfigIncomplete) {
			kind = "runner.config-incomplete"
		}
		c = statusCheck{Kind: kind, Level: "err", Short: firstLine(err.Error())}
		next = []string{"orbit register --force", "this replaces the runner config and issues a new credential"}
	default:
		short := "cannot read the runner config: " + firstLine(err.Error())
		if errors.Is(err, fs.ErrPermission) {
			short = "cannot read the runner config: permission denied"
		}
		c = statusCheck{Kind: "runner.config-unreadable", Level: "warn", Short: short}
		next = []string{"run this as the account that registered the runner"}
	}
	r.add(c, next...)
	r.Error = &statusError{Code: c.Kind, Message: c.Short}
	r.settle()
	return r
}

func buildStatusReport(cfg *RunnerConfig, me *MeResponse, meErr error, svc localServiceStatus, now time.Time) *statusReport {
	r := newStatusReport(now)
	r.Service = &statusService{State: svc.State, Manager: svc.Manager, Name: svc.Name, Summary: svc.Summary, start: svc.start}
	r.Runner = &statusRunner{ID: cfg.RunnerID, Name: cfg.Name, Server: strings.TrimRight(cfg.ServerURL, "/"), Labels: cfg.Labels}
	if meErr == nil && me == nil {
		meErr = errors.New("the control plane gave no answer")
	}
	if meErr != nil {
		statusServerFailure(r, meErr)
	} else {
		statusFromMe(r, me, now)
	}
	if r.Runner.Name == "" {
		r.Runner.Name = hostnameOr()
	}
	if r.Runner.Labels == nil {
		r.Runner.Labels = []string{}
	}
	r.settle()
	return r
}

func statusFromMe(r *statusReport, me *MeResponse, now time.Time) {
	rn := r.Runner
	if me.ID != "" {
		rn.ID = me.ID
	}
	if me.Name != "" {
		rn.Name = me.Name
	}
	if me.Labels != nil {
		rn.Labels = me.Labels
	}
	online := me.Online
	rn.Online = &online
	rn.LastHeartbeatAt = me.LastHeartbeatAt
	rn.HeartbeatAgeSeconds = heartbeatAgeSeconds(me.LastHeartbeatAt, now)
	rn.Version = me.Version
	if me.MaxConcurrent > 0 {
		n := me.MaxConcurrent
		rn.MaxConcurrent = &n
	}
	r.Workspaces = statusWorkspacesFor(me.Agents)
	svc := r.Service
	page := statusMachinePage(rn)

	if !me.Online {
		c := statusCheck{Kind: "runner.offline", Level: "err"}
		quiet := "no heartbeat for " + statusQuietFor(rn.HeartbeatAgeSeconds)
		if me.LastHeartbeatAt == nil {
			c.Kind, quiet = "runner.never-checked-in", "has never checked in"
		}
		var next []string
		switch svc.State {
		case "running":
			c.Short = quiet + " — its service is running here, but the control plane does not hear it"
			next = []string{"check this machine's network, VPN or proxy, then run orbit doctor"}
			if log := statusLogHint(svc); log != "" {
				next = append(next, log)
			}
		case "not-running":
			c.Short = quiet + " — its service is not running (" + svc.Summary + ")"
			next = []string{svc.start}
			if log := statusLogHint(svc); log != "" {
				next = append(next, log)
			}
		case "not-installed":
			c.Short = quiet + " — no service runs it on this machine"
			next = []string{"orbit run    # in the foreground, now", "orbit register --force    # installs the service; issues a new credential"}
		default:
			c.Short = quiet + " — this machine cannot take work"
			next = []string{"orbit doctor"}
		}
		r.add(c, next...)
		return
	}

	if len(me.Agents) == 0 {
		r.add(statusCheck{Kind: "workspace.none", Level: "warn", Short: "no workspaces — this machine takes no work until one is added"},
			"add a workspace: "+page)
	} else if refusals := statusRefusals(me.Agents); len(refusals) > 0 {
		names := []string{}
		for _, f := range refusals[:min(len(refusals), 3)] {
			names = append(names, `"`+f.where+`"`)
		}
		short := pluralCount(len(refusals), "start", "starts") + " would be refused: " + strings.Join(names, ", ")
		if len(refusals) > 3 {
			short += fmt.Sprintf(" and %d more", len(refusals)-3)
		}
		detail := refusals[0].text
		if len(refusals) > 1 {
			detail += " (each one: orbit status --agents)"
		}
		r.add(statusCheck{Kind: "workspace.refused", Level: "warn", Short: short, Detail: detail},
			"fix what the refusal names: "+page)
	}

	switch svc.State {
	case "not-installed":
		r.add(statusCheck{Kind: "runner.no-service", Level: "warn",
			Short:  "online, but no service runs it on this machine",
			Detail: "the runner stops with the process that started it, and does not come back after a reboot"},
			"orbit register --force    # installs the service; issues a new credential, so the runner running now stops")
	case "not-running":
		r.add(statusCheck{Kind: "runner.service-down", Level: "warn",
			Short:  "online, but its service " + svc.Name + " is not running (" + svc.Summary + ")",
			Detail: "another process runs this runner; it does not come back after a reboot"},
			"stop that process, then: "+svc.start)
	}

	if v := statusVersionDrift(me.Version); v != nil {
		r.add(*v.check, v.next...)
	}
}

type statusDrift struct {
	check *statusCheck
	next  []string
}

// statusVersionDrift compares the build the runner reports with this binary's, which an agent shell
// or an old PATH entry can make differ.
func statusVersionDrift(runner *string) *statusDrift {
	if runner == nil || *runner == "" || *runner == "dev" || version == "" || version == "dev" || *runner == version {
		return nil
	}
	c := &statusCheck{Kind: "runner.version-drift", Level: "warn", Short: "the runner runs " + *runner + "; this binary is " + version}
	switch {
	case isNewer(*runner, version):
		c.Detail = "this command ran an older binary than the runner's"
		return &statusDrift{c, []string{"run " + filepath.Join(machineHome(), "bin", "orbit") + " status, or put that directory first on PATH"}}
	case isNewer(version, *runner):
		c.Detail = fmt.Sprintf("the runner updates itself when it next checks, every %s", humanSpan(int64(selfUpdateCheckInterval.Seconds())))
	}
	return &statusDrift{c, nil}
}

func statusServerFailure(r *statusReport, err error) {
	var c statusCheck
	var next []string
	e := &statusError{}
	register := "orbit register --server " + r.Runner.Server + " --force"
	var he *transportHTTPError
	switch {
	case !errors.As(err, &he):
		c = statusCheck{Kind: "runner.unreachable", Level: "warn", Short: "the control plane could not be reached", Detail: firstLine(err.Error())}
		next = []string{"curl -fsS " + r.Runner.Server + "/healthz", "check this machine's network, VPN or proxy, then run orbit doctor"}
	case he.statusCode == 401:
		c = statusCheck{Kind: "runner.credential-invalid", Level: "err", Short: "the control plane refused this runner's credential"}
		next = []string{register, "this issues a new credential and installs the runner's service"}
	case he.statusCode == 403:
		e.ServerCode = he.code()
		c = statusCheck{Kind: "runner.refused", Level: "err", Short: "the control plane refused this runner"}
		if e.ServerCode != "" {
			c.Short += " (" + e.ServerCode + ")"
		}
		if e.ServerCode == "ACCOUNT_DISABLED" {
			c = statusCheck{Kind: "runner.account-disabled", Level: "err", Short: "this runner's account is disabled"}
		}
		if action := he.requiredAction(); action != "" {
			next = []string{action}
		} else {
			next = []string{"ask the account's owner about this runner"}
		}
	case he.statusCode == 404 || he.statusCode == 410:
		c = statusCheck{Kind: "runner.not-found", Level: "err", Short: "the control plane does not know this runner"}
		next = []string{register, "this registers the machine again"}
	case he.statusCode >= 500:
		c = statusCheck{Kind: "runner.server-error", Level: "warn", Short: fmt.Sprintf("the control plane failed (%d)", he.statusCode)}
		next = []string{"try again in a minute"}
	default:
		e.ServerCode = he.code()
		c = statusCheck{Kind: "runner.request-refused", Level: "warn", Short: fmt.Sprintf("the control plane refused the request (%d)", he.statusCode)}
		next = []string{"try again in a minute"}
	}
	if he != nil {
		e.StatusCode = he.statusCode
	}
	e.Code, e.Message = c.Kind, c.Short
	r.Error = e
	r.add(c, next...)
	switch r.Service.State {
	case "not-running":
		r.add(statusCheck{Kind: "runner.service-down", Level: "warn", Short: "its service " + r.Service.Name + " is not running (" + r.Service.Summary + ")"})
	case "not-installed":
		r.add(statusCheck{Kind: "runner.no-service", Level: "warn", Short: "no service runs it on this machine"})
	}
}

func statusWorkspacesFor(agents []RunnerAgent) *statusWorkspaces {
	if agents == nil {
		agents = []RunnerAgent{}
	}
	open := map[string]bool{}
	for _, a := range agents {
		for _, p := range a.Projects {
			open[p.ID] = true
		}
	}
	return &statusWorkspaces{Count: len(agents), OpenProjects: len(open), Refused: len(statusRefusals(agents)), Items: agents}
}

type statusRefusal struct{ where, text string }

// statusRefusals are the starts the server's dispatch would refuse: a workspace's, or one of its
// open projects', unattended work.
func statusRefusals(agents []RunnerAgent) []statusRefusal {
	var out []statusRefusal
	for _, a := range agents {
		if a.RunsWith != nil && a.RunsWith.Refusal != nil && *a.RunsWith.Refusal != "" {
			out = append(out, statusRefusal{a.Name, *a.RunsWith.Refusal})
		}
		for _, p := range a.Projects {
			if p.RunsWith.Refusal != nil && *p.RunsWith.Refusal != "" {
				out = append(out, statusRefusal{p.Title, *p.RunsWith.Refusal})
			}
		}
	}
	return out
}

func statusMachinePage(r *statusRunner) string {
	return r.Server + "/settings/machines/" + publicID(r.ID)
}

func heartbeatAgeSeconds(ts *string, now time.Time) *int64 {
	if ts == nil {
		return nil
	}
	t, err := time.Parse(time.RFC3339, *ts)
	if err != nil {
		return nil
	}
	s := max(int64(now.Sub(t).Seconds()), 0)
	return &s
}

func humanSpan(seconds int64) string {
	switch {
	case seconds < 60:
		return fmt.Sprintf("%ds", seconds)
	case seconds < 3600:
		return fmt.Sprintf("%dm", seconds/60)
	case seconds < 86400:
		return fmt.Sprintf("%dh", seconds/3600)
	}
	return fmt.Sprintf("%dd", seconds/86400)
}

func humanAgo(seconds int64) string {
	if seconds < 1 {
		return "just now"
	}
	return humanSpan(seconds) + " ago"
}

// statusQuietFor reads after "for": "no heartbeat for 11h".
func statusQuietFor(age *int64) string {
	if age == nil {
		return "an unknown time"
	}
	return humanSpan(*age)
}

func pluralCount(n int, one, many string) string {
	if n == 1 {
		return fmt.Sprintf("%d %s", n, one)
	}
	return fmt.Sprintf("%d %s", n, many)
}

// statusPresence is "online (last heartbeat 7s ago)", or why it is unknown.
func statusPresence(r *statusReport) string {
	rn := r.Runner
	if rn.Online == nil {
		if r.Error != nil {
			return "unknown (" + r.Error.Message + ")"
		}
		return "unknown"
	}
	state := "offline"
	if *rn.Online {
		state = "online"
	}
	switch {
	case rn.LastHeartbeatAt == nil:
		return state + " (never checked in)"
	case rn.HeartbeatAgeSeconds == nil:
		return state + " (last heartbeat at an unknown time)"
	}
	return state + " (last heartbeat " + humanAgo(*rn.HeartbeatAgeSeconds) + ")"
}

func renderStatusHuman(w io.Writer, r *statusReport, opts statusOptions) {
	fmt.Fprintf(w, "orbit %s (%s)\n\n", version, sourceSHA)
	if rn := r.Runner; rn != nil {
		fmt.Fprintf(w, "runner:  %s (%s)\n", rn.Name, rn.ID)
		fmt.Fprintf(w, "server:  %s\n", rn.Server)
		if len(rn.Labels) > 0 {
			fmt.Fprintf(w, "labels:  %s\n", strings.Join(rn.Labels, ", "))
		}
		fmt.Fprintln(w)
	}
	fmt.Fprintf(w, "health:  %s\n", strings.ToUpper(r.Health.State))
	for _, c := range r.Health.Checks {
		fmt.Fprintf(w, "         [%s] %s\n", c.Kind, c.Short)
		if c.Detail != "" {
			fmt.Fprintf(w, "           %s\n", c.Detail)
		}
	}
	if r.Runner != nil {
		fmt.Fprintf(w, "status:  %s\n", statusPresence(r))
		fmt.Fprintf(w, "service: %s\n", statusServiceLine(r.Service))
		fmt.Fprintf(w, "work:    %s\n", statusWorkLine(r, !opts.agents))
	}
	for i, line := range r.Next {
		label := "         "
		if i == 0 {
			fmt.Fprintln(w)
			label = "next:    "
		}
		fmt.Fprintf(w, "%s%s\n", label, line)
	}
	if opts.agents && r.Workspaces != nil {
		fmt.Fprintln(w)
		printStatusAgents(w, r.Workspaces.Items)
	}
}

func statusServiceLine(s *statusService) string {
	name := strings.TrimSpace(s.Manager + " " + s.Name)
	switch s.State {
	case "running":
		return name + ", running"
	case "not-running":
		return name + ", not running (" + s.Summary + ")"
	case "not-installed":
		return "none installed"
	}
	if s.Summary != "" {
		return "unknown (" + s.Summary + ")"
	}
	return "unknown"
}

func statusWorkLine(r *statusReport, hint bool) string {
	ws := r.Workspaces
	if ws == nil {
		return "unknown — the control plane did not answer"
	}
	parts := []string{pluralCount(ws.Count, "workspace", "workspaces"), pluralCount(ws.OpenProjects, "open project", "open projects")}
	if r.Runner.MaxConcurrent != nil {
		parts = append(parts, pluralCount(*r.Runner.MaxConcurrent, "slot", "slots"))
	}
	line := strings.Join(parts, " · ")
	if hint && ws.Count > 0 {
		line += " (orbit status --agents lists them)"
	}
	return line
}

func statusShortLine(r *statusReport) string {
	if r.Runner == nil {
		if r.Error.Code == "runner.not-registered" {
			return "not registered"
		}
		return r.Health.State + ": " + r.Error.Message
	}
	parts := []string{r.Runner.Name, r.Health.State, strings.Replace(statusPresence(r), " (", ", ", 1)}
	parts[2] = strings.TrimSuffix(parts[2], ")")
	if ws := r.Workspaces; ws != nil {
		parts = append(parts, pluralCount(ws.Count, "workspace", "workspaces"))
		if ws.Refused > 0 {
			parts = append(parts, fmt.Sprintf("%d refused", ws.Refused))
		}
	}
	return strings.Join(parts, " · ")
}

func statusCheckLine(r *statusReport) string {
	switch statusCheckExitCode(r) {
	case statusExitOK:
		return "online"
	case statusExitNotOnline:
		if r.Error != nil {
			if r.Error.Code == "runner.not-registered" {
				return "not registered"
			}
			return "offline: " + r.Error.Message
		}
		presence := statusPresence(r) // "offline (…)"
		return "offline: " + strings.TrimSuffix(strings.TrimPrefix(presence, "offline ("), ")")
	}
	if r.Error != nil {
		return "unknown: " + r.Error.Message
	}
	return "unknown"
}

// localServiceStatus is what this machine's service manager says about this runner's service, read
// without changing anything. unknown: the manager could not be read here (another OS, a container
// without systemd).
type localServiceStatus struct {
	State   string // running | not-running | not-installed | unknown
	Manager string // systemd | systemd-user | launchd
	Name    string // unit or label
	Summary string // why it is not running, or why it is unknown
	start   string // the command that starts it
}

func readLocalService() localServiceStatus {
	u, err := currentUser()
	if err != nil {
		return localServiceStatus{State: "unknown", Summary: "cannot read the current user"}
	}
	switch runtime.GOOS {
	case "linux":
		if st, ok := readUserSystemdService(u, func(unit string) (map[string]string, error) { return systemdShow(unit, true) }); ok {
			return st
		}
		return readSystemdService(u, func(unit string) (map[string]string, error) { return systemdShow(unit, false) })
	case "darwin":
		return readLaunchdService(u)
	}
	return localServiceStatus{State: "unknown", Summary: "the service runs on Linux and macOS only"}
}

// readSystemdService finds the unit that runs this runner — this process's machineHome — among the
// three an account's runner can have: its own unit (orbit register), its instance of the machine's
// template (orbit host setup), and the single unit from before units were named per account. A unit
// that runs another home runs another runner, and does not count.
func readSystemdService(u *user.User, show func(string) (map[string]string, error)) localServiceStatus {
	home := filepath.Clean(machineHome())
	instance := unitForUid(uint32(os.Getuid()))
	if (hostdSystem{unitDir: serviceUnitDir}).namesInstances() {
		instance = unitForAccount(u.Username)
	}
	candidates := []struct {
		unit   string
		ours   func() bool
		active func(map[string]string) bool
	}{
		{systemdServiceFor(u.Username) + ".service", func() bool { return systemdUnitNamesHome(systemdServiceFor(u.Username)+".service", home) }, nil},
		// The template bakes no ORBIT_HOME: an instance runs its account's ~/.orbit. And every
		// instance of an installed template loads, set up or not, so only an enabled one, or one
		// that has run, is this account's.
		{instance, func() bool { return u.HomeDir != "" && filepath.Join(u.HomeDir, ".orbit") == home }, func(p map[string]string) bool {
			return strings.HasPrefix(p["UnitFileState"], "enabled") || p["ActiveState"] != "inactive" || p["InvocationID"] != ""
		}},
		{systemdService + ".service", func() bool { return systemdUnitNamesHome(systemdService+".service", home) }, nil},
	}
	reached := false
	for _, c := range candidates {
		props, err := show(c.unit)
		if err != nil {
			continue
		}
		reached = true
		if props["LoadState"] == "not-found" || !c.ours() || c.active != nil && !c.active(props) {
			continue
		}
		return systemdServiceFrom(c.unit, props)
	}
	if !reached {
		return localServiceStatus{State: "unknown", Manager: "systemd", Summary: "systemd cannot be read here"}
	}
	return localServiceStatus{State: "not-installed", Manager: "systemd"}
}

// readUserSystemdService reads the account's user unit, the one register installs when it has no
// root for a system unit (installUserSystemd), when its file names this runner's home. ok is false
// when there is none, and the system's units are read instead.
func readUserSystemdService(u *user.User, show func(string) (map[string]string, error)) (localServiceStatus, bool) {
	unit := systemdServiceFor(u.Username) + ".service"
	b, err := os.ReadFile(filepath.Join(userUnitDir(u.HomeDir), unit))
	if err != nil || !strings.Contains(string(b), "\nEnvironment=ORBIT_HOME="+filepath.Clean(machineHome())+"\n") {
		return localServiceStatus{}, false
	}
	props, err := show(unit)
	if err != nil {
		return localServiceStatus{State: "unknown", Manager: "systemd-user", Name: unit, Summary: "this account's service manager cannot be read here"}, true
	}
	st := systemdServiceFrom(unit, props)
	st.Manager = "systemd-user"
	st.start = strings.ReplaceAll(st.start, "sudo systemctl", "systemctl --user")
	return st, true
}

// systemdUnitNamesHome reports whether unit's file names home as its ORBIT_HOME, as
// serviceNamesMachineHome reads the account's unit.
func systemdUnitNamesHome(unit, home string) bool {
	b, err := os.ReadFile(filepath.Join(serviceUnitDir, unit))
	return err == nil && strings.Contains(string(b), "\nEnvironment=ORBIT_HOME="+home+"\n")
}

func systemdServiceFrom(unit string, props map[string]string) localServiceStatus {
	st := localServiceStatus{State: "not-running", Manager: "systemd", Name: unit, start: "sudo systemctl start " + unit}
	switch {
	case props["LoadState"] == "masked":
		st.Summary = "masked"
		st.start = "sudo systemctl unmask " + unit + " && sudo systemctl start " + unit
	case props["ActiveState"] == "active":
		st.State = "running"
	case props["ActiveState"] == "failed":
		st.Summary = "failed"
		if how := systemdExitText(props); how != "" {
			st.Summary = "failed: " + how
		}
	case props["ActiveState"] == "activating":
		st.Summary = "starting"
	case props["ActiveState"] == "deactivating":
		st.Summary = "stopping"
	case props["ActiveState"] == "":
		st.State, st.Summary, st.start = "unknown", "systemd reported no state", ""
	default:
		st.Summary = props["ActiveState"]
	}
	return st
}

func readLaunchdService(u *user.User) localServiceStatus {
	plistPath := launchAgentPath(u.HomeDir)
	plist, err := os.ReadFile(plistPath)
	installed := err == nil && plistNamesHome(string(plist), machineHome())
	out, listErr := serviceQuery("launchctl", "list", launchdLabel)
	return launchdServiceFrom(out, listErr, installed, launchdDomain(string(plist), u.Uid), plistPath)
}

// plistNamesHome reports whether a LaunchAgent plist sets ORBIT_HOME to home, however it is laid
// out: agents installed by earlier releases put the key and its string on separate lines.
func plistNamesHome(plist, home string) bool {
	squeeze := func(s string) string { return strings.Join(strings.Fields(s), "") }
	return strings.Contains(squeeze(plist), squeeze("<key>ORBIT_HOME</key><string>"+home+"</string>"))
}

func launchdServiceFrom(out string, listErr error, installed bool, domain, plistPath string) localServiceStatus {
	st := localServiceStatus{State: "not-running", Manager: "launchd", Name: launchdLabel}
	switch {
	case !installed:
		return localServiceStatus{State: "not-installed", Manager: "launchd"}
	case listErr != nil:
		st.Summary, st.start = "not loaded", "launchctl bootstrap "+domain+" "+plistPath
	case plistValue(out, "PID") != "":
		st.State = "running"
	case plistValue(out, "LastExitStatus") != "" && plistValue(out, "LastExitStatus") != "0":
		st.Summary, st.start = waitStatusText(plistValue(out, "LastExitStatus")), "launchctl kickstart "+domain+"/"+launchdLabel
	default:
		st.Summary, st.start = "loaded, not running", "launchctl kickstart "+domain+"/"+launchdLabel
	}
	return st
}

// statusLogHint is where the service's log is read.
func statusLogHint(s *statusService) string {
	switch {
	case s.Manager == "systemd" && s.Name != "":
		return "journalctl -u " + s.Name + " -e"
	case s.Manager == "systemd-user" && s.Name != "":
		return "journalctl --user-unit " + s.Name + " -e"
	case s.Manager == "launchd":
		return "tail -n 100 " + filepath.Join(machineHome(), "runner.log")
	}
	return ""
}
