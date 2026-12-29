package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Hosted service supervisor (docs/cloud-services-design.md §3.4, §4.2, §9.9).
//
// After proveEgress succeeds, ctl configure-service streams a serviceConfig (the App's components, each with its
// command, port, health check, environment and secrets) over stdin into PID 1. Secrets live strictly in PID 1's
// non-dumpable memory and the child's environment: they are never written to the volume or Pod spec, and child
// stdout/stderr are scrubbed by streamRedactor before hitting the rotated ring files outside the chroots.
//
// Each component is one process tree with its own root filesystem, user, environment and log. It starts once every
// component it depends on has been healthy, is restarted on its own, and stops before the ones it depends on.

const (
	maxServiceConfigBytes     = 1 << 20 // 1 MiB max stdin spec for configure-service
	serviceBackoffInitial     = 1 * time.Second
	serviceBackoffMax         = 60 * time.Second
	serviceBackoffResetAfter  = 60 * time.Second
	serviceHealthInterval     = 1 * time.Second
	serviceHealthTimeout      = 1 * time.Second
	serviceStopGrace          = 5 * time.Second
	serviceLastStopGrace      = 15 * time.Second // for a component that others depend on, such as a database
	serviceKillWait           = 5 * time.Second
	serviceOutputDrainTimeout = time.Second

	// The Pod has 30 s to stop. A component that depends on another leaves the rest of the time to it.
	serviceDependentStopLimit = 8 * time.Second
	serviceStopLimit          = 20 * time.Second

	maxServiceComponents   = 8
	legacyServiceComponent = "web" // the one component of a service from before components
	healthPostgres         = "postgres"
)

var serviceComponentRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)

// serviceStopSignals are the signals a component may ask to be stopped with.
var serviceStopSignals = map[string]unix.Signal{
	"SIGTERM": unix.SIGTERM, "SIGINT": unix.SIGINT, "SIGQUIT": unix.SIGQUIT,
	"SIGHUP": unix.SIGHUP, "SIGUSR1": unix.SIGUSR1, "SIGUSR2": unix.SIGUSR2, "SIGWINCH": unix.SIGWINCH,
}

type componentConfig struct {
	Name string `json:"name,omitempty"`
	// User is NAME[:GROUP] or UID[:GID], looked up in the component's own root. Empty is root.
	User       string   `json:"user,omitempty"`
	Command    []string `json:"command,omitempty"`
	Cwd        string   `json:"cwd,omitempty"`
	Port       int      `json:"port,omitempty"`
	HealthPath string   `json:"healthPath,omitempty"`
	// Health is "postgres" for a server that speaks its protocol. Otherwise it is HTTP with HealthPath, or TCP.
	Health string `json:"health,omitempty"`
	// StopSignal goes to the main process only. Without one, SIGTERM goes to every process of the component.
	StopSignal string   `json:"stopSignal,omitempty"`
	DependsOn  []string `json:"dependsOn,omitempty"`
	// Env is the image's environment, Environment the App's variables. Later wins: Env, Environment, Secrets.
	Env         []string          `json:"env,omitempty"`
	Environment map[string]string `json:"environment,omitempty"`
	Secrets     map[string]string `json:"secrets,omitempty"`
}

type serviceConfig struct {
	Release    string `json:"release,omitempty"`
	Generation int64  `json:"generation,omitempty"`
	EdgeKey    string `json:"edgeKey,omitempty"`
	// Public names the component the ingress may reach. Without one, no port is reachable from outside the Pod.
	Public     string            `json:"public,omitempty"`
	Components []componentConfig `json:"components,omitempty"`
	// The form from before components: one, at the top level.
	componentConfig
}

type configureServiceResult struct {
	Port       int           `json:"port,omitempty"`
	HealthPath string        `json:"healthPath,omitempty"`
	State      string        `json:"state"`
	Ingress    *exposeResult `json:"ingress,omitempty"`
	// Roots are the release root filesystems on the volume.
	Roots []string `json:"roots,omitempty"`
}

type serviceExit struct {
	Code   *int   `json:"code,omitempty"`
	Signal int    `json:"signal,omitempty"`
	At     string `json:"at"`
}

type processStatus struct {
	State               string       `json:"state"` // waiting, starting, running, backoff, stopped
	Pid                 int          `json:"pid,omitempty"`
	Port                int          `json:"port"`
	HealthPath          string       `json:"healthPath,omitempty"`
	Health              string       `json:"health"` // starting, healthy, unhealthy
	HealthDetail        string       `json:"healthDetail,omitempty"`
	LastHealthCheckAt   string       `json:"lastHealthCheckAt,omitempty"`
	HealthySince        string       `json:"healthySince,omitempty"`
	StartedAt           string       `json:"startedAt,omitempty"`
	Restarts            int          `json:"restarts"`
	ConsecutiveFailures int          `json:"consecutiveFailures"`
	BackoffMs           int64        `json:"backoffMs,omitempty"`
	NextRestartAt       string       `json:"nextRestartAt,omitempty"`
	LastExit            *serviceExit `json:"lastExit,omitempty"`
	LogBytes            int64        `json:"logBytes"`
	LogOldestOffset     int64        `json:"logOldestOffset"`
	LogEndOffset        int64        `json:"logEndOffset"`
}

type componentStatus struct {
	Name string `json:"name"`
	processStatus
}

// serviceStatus is the App's: the process fields are the public component's (or the first one's), and health is
// healthy only when every component is.
type serviceStatus struct {
	Configured bool   `json:"configured"`
	Release    string `json:"release,omitempty"`
	processStatus
	Components []componentStatus `json:"components,omitempty"`
}

type serviceManager struct {
	sup    *supervisor
	logDir string

	// Tunable hooks/durations (production defaults set in newServiceManager; tests shorten them).
	logCap            int64
	logSegSize        int64
	backoffInitial    time.Duration
	backoffMax        time.Duration
	backoffResetAfter time.Duration
	healthInterval    time.Duration
	healthTimeout     time.Duration
	stopGrace         time.Duration
	lastStopGrace     time.Duration
	drainTimeout      time.Duration
	now               func() time.Time
	onBackoff         func(delay time.Duration) // optional test observer

	opMu sync.Mutex // serializes configure/close transitions

	mu         sync.Mutex
	release    string
	generation int64
	closed     bool
	publicPort int
	components []*serviceComponent        // the public one first, then as configured
	rings      map[string]*serviceLogRing // by component
}

// serviceComponent supervises one component's process.
type serviceComponent struct {
	m    *serviceManager
	cfg  componentConfig
	root string
	user processUser
	env  []string

	volume     *serviceVolume // nil outside a hosted service's Pod
	dependsOn  []*serviceComponent
	dependents []*serviceComponent
	matcher    *secretMatcher
	ring       *serviceLogRing

	wasHealthy  chan struct{} // closed at the first healthy probe
	healthyOnce sync.Once
	cancel      context.CancelFunc
	loopEnd     chan struct{}
	stopBy      time.Time // set before cancel

	mu                  sync.Mutex
	state               string
	pid                 int
	health              string
	healthDetail        string
	lastHealthCheckAt   time.Time
	healthySince        time.Time
	startedAt           time.Time
	restarts            int
	consecutiveFailures int
	backoffMs           int64
	nextRestartAt       time.Time
	lastExit            *serviceExit
}

func newServiceManager(sup *supervisor) *serviceManager {
	return &serviceManager{
		sup:               sup,
		logDir:            filepath.Join(sup.vol, "orbit", "service-logs"),
		logCap:            defaultServiceLogCap,
		backoffInitial:    serviceBackoffInitial,
		backoffMax:        serviceBackoffMax,
		backoffResetAfter: serviceBackoffResetAfter,
		healthInterval:    serviceHealthInterval,
		healthTimeout:     serviceHealthTimeout,
		stopGrace:         serviceStopGrace,
		lastStopGrace:     serviceLastStopGrace,
		drainTimeout:      serviceOutputDrainTimeout,
		now:               time.Now,
		rings:             map[string]*serviceLogRing{},
	}
}

// normalize turns the form from before components into one component, and checks what holds across components.
func (cfg *serviceConfig) normalize() error {
	if len(cfg.Components) == 0 {
		one := cfg.componentConfig
		if one.Name == "" {
			one.Name = legacyServiceComponent
		}
		cfg.Components, cfg.Public = []componentConfig{one}, one.Name
	}
	if len(cfg.Components) > maxServiceComponents {
		return fmt.Errorf("an App has at most %d components", maxServiceComponents)
	}
	byName, ports := map[string]*componentConfig{}, map[int]string{}
	for i := range cfg.Components {
		c := &cfg.Components[i]
		if !serviceComponentRe.MatchString(c.Name) || c.Name == "localhost" {
			return fmt.Errorf("%q cannot be a component's name", c.Name)
		}
		if byName[c.Name] != nil {
			return fmt.Errorf("two components are named %s", c.Name)
		}
		byName[c.Name] = c
		if err := validateComponentConfig(c); err != nil {
			if len(cfg.Components) > 1 {
				return fmt.Errorf("component %s: %w", c.Name, err)
			}
			return err
		}
		if other := ports[c.Port]; other != "" {
			return fmt.Errorf("components %s and %s both use port %d", other, c.Name, c.Port)
		}
		ports[c.Port] = c.Name
	}
	if cfg.Public != "" && byName[cfg.Public] == nil {
		return fmt.Errorf("no component is named %s", cfg.Public)
	}
	// Depth first; a component met again while its own dependencies are being followed closes a circle.
	seen := map[string]int{}
	var follow func(name string) error
	follow = func(name string) error {
		if seen[name] == 1 {
			return fmt.Errorf("component %s depends on itself", name)
		}
		if seen[name] == 2 {
			return nil
		}
		seen[name] = 1
		for _, on := range byName[name].DependsOn {
			if byName[on] == nil {
				return fmt.Errorf("component %s depends on %s, which is not a component", name, on)
			}
			if err := follow(on); err != nil {
				return err
			}
		}
		seen[name] = 2
		return nil
	}
	for name := range byName {
		if err := follow(name); err != nil {
			return err
		}
	}
	return nil
}

func validateComponentConfig(cfg *componentConfig) error {
	if len(cfg.Command) == 0 || strings.TrimSpace(cfg.Command[0]) == "" {
		return errors.New("configure-service needs a command")
	}
	if cfg.Cwd != "" && !filepath.IsAbs(cfg.Cwd) {
		return errors.New("the working directory must be an absolute path")
	}
	if cfg.Port < 1 || cfg.Port > 65535 {
		return fmt.Errorf("invalid port %d: must be 1..65535", cfg.Port)
	}
	if cfg.Port == ingressPort {
		return fmt.Errorf("port %d is reserved for the ingress forwarder", ingressPort)
	}
	if cfg.HealthPath != "" {
		if !strings.HasPrefix(cfg.HealthPath, "/") {
			return errors.New("healthPath must start with /")
		}
		if strings.ContainsAny(cfg.HealthPath, " \t\r\n") {
			return errors.New("healthPath must not contain whitespace")
		}
	}
	if cfg.Health != "" && cfg.Health != healthPostgres {
		return fmt.Errorf("unknown health check %q", cfg.Health)
	}
	if cfg.StopSignal != "" && serviceStopSignals[cfg.StopSignal] == 0 {
		return fmt.Errorf("unknown stop signal %q", cfg.StopSignal)
	}
	for _, kv := range cfg.Env {
		k, v, ok := strings.Cut(kv, "=")
		if !ok || k == "" || strings.ContainsRune(k, '\x00') || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid env entry: expected KEY=VALUE without NUL bytes")
		}
	}
	for k, v := range cfg.Environment {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid environment variable name or value")
		}
	}
	for k, v := range cfg.Secrets {
		if k == "" || strings.ContainsAny(k, "=\x00") || strings.ContainsRune(v, '\x00') {
			return errors.New("invalid secret name or value")
		}
	}
	return nil
}

// buildServiceEnv merges image Env, the component's Environment, and in-memory Secrets with
// Secrets taking highest precedence. home and a default PATH are used where none of them says.
func buildServiceEnv(envList []string, environment, secrets map[string]string, home string) []string {

	merged := map[string]string{"HOME": home, "PATH": defaultPath}
	for _, kv := range envList {
		if k, v, ok := strings.Cut(kv, "="); ok && k != "" {
			merged[k] = v
		}
	}
	for k, v := range environment {
		merged[k] = v
	}
	for k, v := range secrets {
		merged[k] = v
	}
	keys := make([]string, 0, len(merged))
	for k := range merged {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, k+"="+merged[k])
	}
	return out
}

func nextBackoffDelay(prev, initial, max time.Duration) time.Duration {
	if initial <= 0 {
		initial = serviceBackoffInitial
	}
	if max < initial {
		max = initial
	}
	if prev <= 0 {
		return initial
	}
	if prev >= max/2 {
		return max
	}
	return prev * 2
}

// ringLocked opens one component's log. The components share the App's log space.
func (m *serviceManager) ringLocked(name string, share int) (*serviceLogRing, error) {
	if ring := m.rings[name]; ring != nil {
		return ring, nil
	}
	ring, err := openServiceLogRing(filepath.Join(m.logDir, name), m.logCap/int64(share), m.logSegSize)
	if err != nil {
		return nil, err
	}
	m.rings[name] = ring
	return ring, nil
}

// adoptLegacyLog moves the log of a service from before components under its one component.
func (m *serviceManager) adoptLegacyLog(name string) error {
	old, err := filepath.Glob(filepath.Join(m.logDir, "*.log"))
	if err != nil || len(old) == 0 {
		return err
	}
	dir := filepath.Join(m.logDir, name)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	for _, path := range old {
		if err := os.Rename(path, filepath.Join(dir, filepath.Base(path))); err != nil {
			return err
		}
	}
	return nil
}

// newComponents resolves each component's root, user and environment. Nothing has started yet, so a configuration
// that cannot run is refused as a whole.
func (m *serviceManager) newComponents(cfg *serviceConfig) ([]*serviceComponent, error) {
	values := map[string]string{}
	for _, c := range cfg.Components {
		for k, v := range c.Secrets {
			values[c.Name+"/"+k] = v
		}
	}
	// Every component's output is scrubbed of every component's secrets.
	matcher := newSecretMatcher(values)
	volumes := map[string]*serviceVolume{}
	for _, v := range m.sup.volumes {
		volumes[v.component] = v
	}
	byName, uids := map[string]*serviceComponent{}, map[int]string{}
	var all []*serviceComponent
	for _, cc := range cfg.Components {
		c := &serviceComponent{
			m: m, cfg: cc, root: m.sup.rootfs, matcher: matcher, volume: volumes[cc.Name],
			wasHealthy: make(chan struct{}), loopEnd: make(chan struct{}),
			state: "starting", health: "starting",
		}
		if len(volumes) > 0 {
			if c.volume == nil {
				return nil, fmt.Errorf("this Pod has no root filesystem for component %s", cc.Name)
			}
			c.root = c.volume.rootfs()
		}
		user, err := resolveUser(c.root, cc.User)
		if err != nil {
			return nil, fmt.Errorf("component %s: %w", cc.Name, err)
		}
		if len(cfg.Components) > 1 {
			if user.uid == 0 {
				return nil, fmt.Errorf("component %s runs as root. In an App with more than one component each needs a user of its own", cc.Name)
			}
			if other := uids[user.uid]; other != "" {
				return nil, fmt.Errorf("components %s and %s both run as user %d. Each needs a user of its own", other, cc.Name, user.uid)
			}
			uids[user.uid] = cc.Name
		}
		c.user, c.env = user, buildServiceEnv(cc.Env, cc.Environment, cc.Secrets, user.home)
		if len(cc.DependsOn) > 0 {
			c.state = "waiting"
		}
		byName[cc.Name] = c
		all = append(all, c)
	}
	for _, c := range all {
		for _, on := range c.cfg.DependsOn {
			c.dependsOn = append(c.dependsOn, byName[on])
			byName[on].dependents = append(byName[on].dependents, c)
		}
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].cfg.Name == cfg.Public && all[j].cfg.Name != cfg.Public })
	return all, nil
}

func (m *serviceManager) configure(cfg serviceConfig) (*configureServiceResult, error) {
	if err := m.sup.acceptingCommands(); err != nil {
		return nil, err
	}
	if err := cfg.normalize(); err != nil {
		return nil, err
	}
	// Keep PID 1 non-dumpable before storing any secrets in memory.
	if err := unix.Prctl(unix.PR_SET_DUMPABLE, 0, 0, 0, 0); err != nil {
		return nil, fmt.Errorf("marking supervisor non-dumpable: %w", err)
	}

	m.opMu.Lock()
	defer m.opMu.Unlock()

	if err := m.sup.acceptingCommands(); err != nil {
		return nil, err
	}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, errors.New("the sandbox is stopping")
	}
	if cfg.Generation > 0 && m.generation > cfg.Generation {
		m.mu.Unlock()
		return nil, errors.New("superseded by a newer service configuration")
	}
	alreadyConfigured := cfg.Release != "" && m.release == cfg.Release
	oldPort := m.publicPort
	m.mu.Unlock()

	var components []*serviceComponent
	if !alreadyConfigured {
		var err error
		if components, err = m.newComponents(&cfg); err != nil {
			return nil, err
		}
	}
	result := &configureServiceResult{State: "starting"}
	for _, c := range cfg.Components {
		if c.Name == cfg.Public {
			result.Port, result.HealthPath = c.Port, c.HealthPath
		}
	}

	// Allow the TCP 7421 ingress forwarder for the public component's port before launching, and no other port.
	if m.sup.ingress != nil && result.Port != 0 {
		if strings.TrimSpace(cfg.EdgeKey) != "" || m.sup.ingress.hasEdgeKey() {
			res, err := m.sup.ingress.expose(result.Port, cfg.EdgeKey)
			if err != nil {
				return nil, err
			}
			result.Ingress = res
		} else if err := m.sup.ingress.allowPort(result.Port); err != nil {
			return nil, err
		}
	}
	if alreadyConfigured {
		if cfg.Generation > 0 {
			m.mu.Lock()
			if cfg.Generation > m.generation {
				m.generation = cfg.Generation
			}
			m.mu.Unlock()
		}
		return result, nil
	}

	// Stop what ran before, then open the rotated logs outside the chroots.
	m.stopComponents()
	if oldPort != 0 && oldPort != result.Port && m.sup.ingress != nil {
		_, _ = m.sup.ingress.unexpose(oldPort)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	m.closeRingsLocked()
	for _, c := range components {
		if c.cfg.Name == legacyServiceComponent {
			if err := m.adoptLegacyLog(c.cfg.Name); err != nil {
				return nil, fmt.Errorf("keeping the App's earlier log: %w", err)
			}
		}
		ring, err := m.ringLocked(c.cfg.Name, len(components))
		if err != nil {
			return nil, err
		}
		c.ring = ring
	}
	if cfg.Generation > m.generation {
		m.generation = cfg.Generation
	}
	m.release, m.publicPort, m.components = cfg.Release, result.Port, components
	for _, c := range components {
		ctx, cancel := context.WithCancel(context.Background())
		c.cancel = cancel
		go c.runLoop(ctx)
	}
	return result, nil
}

// stopComponents stops each component once every one that depends on it has stopped.
func (m *serviceManager) stopComponents() {
	m.mu.Lock()
	components := m.components
	m.components, m.release = nil, ""
	m.mu.Unlock()
	start := time.Now()
	var stopping sync.WaitGroup
	for _, c := range components {
		stopping.Go(func() {
			for _, d := range c.dependents {
				<-d.loopEnd
			}
			grace, limit := m.stopGrace, serviceStopLimit
			if len(c.dependsOn) > 0 {
				limit = serviceDependentStopLimit
			} else if len(c.dependents) > 0 {
				grace = m.lastStopGrace
			}
			c.stopBy = start.Add(limit)
			if by := time.Now().Add(grace); by.Before(c.stopBy) {
				c.stopBy = by
			}
			c.cancel()
			<-c.loopEnd
		})
	}
	stopping.Wait()
}

func (m *serviceManager) closeRingsLocked() {
	for name, ring := range m.rings {
		_ = ring.Close()
		delete(m.rings, name)
	}
}

func (m *serviceManager) close() {
	m.opMu.Lock()
	defer m.opMu.Unlock()

	m.mu.Lock()
	m.closed = true
	m.mu.Unlock()

	m.stopComponents()

	m.mu.Lock()
	m.closeRingsLocked()
	m.mu.Unlock()
}

// unexposePort stops the supervised components when they serve port and closes port on the forwarder.
// When release is non-empty, it acts only if that exact release is still active, leaving any newer
// release and its ingress port untouched.
func (m *serviceManager) unexposePort(port int, release string) (*unexposeResult, error) {
	m.opMu.Lock()
	defer m.opMu.Unlock()

	m.mu.Lock()
	if release != "" && m.release != release {
		m.mu.Unlock()
		var ports []int
		if snap, _ := m.sup.ingress.snapshot(); snap != nil {
			ports = snap.Ports
		}
		return &unexposeResult{Port: port, Ports: ports}, nil
	}
	stopService := port > 0 && !m.closed && len(m.components) > 0 && m.publicPort == port
	if stopService {
		m.publicPort = 0
	}
	m.mu.Unlock()

	if stopService {
		m.stopComponents()
		m.mu.Lock()
		m.closeRingsLocked()
		m.mu.Unlock()
	}
	return m.sup.ingress.unexpose(port)
}

func (m *serviceManager) snapshot() *serviceStatus {
	m.mu.Lock()
	components, release := m.components, m.release
	m.mu.Unlock()
	if len(components) == 0 {
		return nil
	}
	st := &serviceStatus{Configured: true, Release: release}
	for i, c := range components {
		one := c.snapshot()
		if i == 0 {
			st.processStatus = one
		} else {
			if one.Health != "healthy" && (st.Health == "healthy" || (st.Health == "starting" && one.Health == "unhealthy")) {
				st.Health, st.HealthDetail = one.Health, c.cfg.Name+": "+one.HealthDetail
			}
			if one.HealthySince > st.HealthySince {
				st.HealthySince = one.HealthySince
			}
		}
		st.Components = append(st.Components, componentStatus{Name: c.cfg.Name, processStatus: one})
	}
	if st.Health != "healthy" {
		st.HealthySince = ""
	}
	return st
}

func (c *serviceComponent) snapshot() processStatus {
	c.mu.Lock()
	defer c.mu.Unlock()
	st := processStatus{
		State:               c.state,
		Pid:                 c.pid,
		Port:                c.cfg.Port,
		HealthPath:          c.cfg.HealthPath,
		Health:              c.health,
		HealthDetail:        c.healthDetail,
		Restarts:            c.restarts,
		ConsecutiveFailures: c.consecutiveFailures,
		BackoffMs:           c.backoffMs,
	}
	if !c.lastHealthCheckAt.IsZero() {
		st.LastHealthCheckAt = c.lastHealthCheckAt.UTC().Format(time.RFC3339Nano)
	}
	if !c.healthySince.IsZero() {
		st.HealthySince = c.healthySince.UTC().Format(time.RFC3339Nano)
	}
	if !c.startedAt.IsZero() {
		st.StartedAt = c.startedAt.UTC().Format(time.RFC3339Nano)
	}
	if !c.nextRestartAt.IsZero() {
		st.NextRestartAt = c.nextRestartAt.UTC().Format(time.RFC3339Nano)
	}
	if c.lastExit != nil {
		cp := *c.lastExit
		st.LastExit = &cp
	}
	st.LogBytes, st.LogOldestOffset, st.LogEndOffset = c.ring.stats()
	return st
}

// readLogs reads one component's log: the named one, or the public one (the first, where none is public).
func (m *serviceManager) readLogs(req serviceLogsRequest) ([]byte, serviceLogsResult, error) {
	m.mu.Lock()
	name, share := req.Component, max(len(m.components), len(m.sup.volumes), 1)
	if name == "" {
		switch {
		case len(m.components) > 0:
			name = m.components[0].cfg.Name
		case len(m.sup.volumes) > 0:
			name = m.sup.volumes[0].component
		default:
			name = legacyServiceComponent
		}
	}
	ring := m.rings[name]
	var err error
	if ring == nil {
		if !serviceComponentRe.MatchString(name) {
			err = fmt.Errorf("%q cannot be a component's name", name)
		} else if len(m.components) > 0 {
			err = fmt.Errorf("this App has no component named %s", name)
		} else {
			// Nothing was configured yet in this run. Read what an earlier run left, without creating an empty dir.
			if name == legacyServiceComponent {
				err = m.adoptLegacyLog(name)
			}
			if _, serr := os.Stat(filepath.Join(m.logDir, name)); err == nil && os.IsNotExist(serr) {
				m.mu.Unlock()
				return nil, serviceLogsResult{}, nil
			}
			if err == nil {
				ring, err = m.ringLocked(name, share)
			}
		}
	}
	m.mu.Unlock()
	if err != nil {
		return nil, serviceLogsResult{}, err
	}
	return ring.Read(req)
}

func (c *serviceComponent) runLoop(ctx context.Context) {
	defer close(c.loopEnd)
	m := c.m

	for _, on := range c.dependsOn {
		c.setHealthDetail("waiting for " + on.cfg.Name)
		select {
		case <-on.wasHealthy:
		case <-ctx.Done():
			c.markStopped("service stopped")
			return
		}
	}
	c.mu.Lock()
	c.state, c.healthDetail = "starting", ""
	c.mu.Unlock()

	backoff := m.backoffInitial
	if backoff <= 0 {
		backoff = serviceBackoffInitial
	}
	owned := false

	for {
		if ctx.Err() != nil {
			c.markStopped("service stopped")
			return
		}

		spawnAt := m.now().UTC()
		var pid int
		var exitCh chan unix.WaitStatus
		var readers []*os.File
		var err error
		if !owned && c.volume != nil {
			if err = c.volume.ownFolders(c.user); err != nil {
				err = fmt.Errorf("giving the kept folders to the component's user: %w", err)
			}
		}
		if err == nil {
			owned = true
			pid, exitCh, readers, err = c.spawnChild()
		}
		if err != nil {
			if ctx.Err() != nil {
				c.markStopped("service stopped")
				return
			}
			delay := backoff
			backoff = nextBackoffDelay(backoff, m.backoffInitial, m.backoffMax)
			c.recordBackoff(nil, delay, "spawn failed: "+err.Error())
			if !c.waitBackoff(ctx, delay) {
				c.markStopped("service stopped")
				return
			}
			continue
		}

		c.mu.Lock()
		c.state = "running"
		c.pid = pid
		c.startedAt = spawnAt
		c.health = "starting"
		c.healthDetail = ""
		c.healthySince = time.Time{}
		c.backoffMs = 0
		c.nextRestartAt = time.Time{}
		c.mu.Unlock()

		// Stream stdout and stderr independently through exact-value redactors into the ring.
		var pumps sync.WaitGroup
		for _, r := range readers {
			pumps.Add(1)
			go func(pipeR *os.File) {
				defer pumps.Done()
				red := newStreamRedactor(c.matcher, c.ring)
				buf := make([]byte, maxChunk)
				for {
					n, rerr := pipeR.Read(buf)
					if n > 0 {
						_, _ = red.Write(buf[:n])
					}
					if rerr != nil {
						_ = red.Flush()
						return
					}
				}
			}(r)
		}

		// Probe 127.0.0.1:<port> by HTTP path or TCP while this child instance is alive.
		probeCtx, probeCancel := context.WithCancel(ctx)
		var probeWg sync.WaitGroup
		probeWg.Add(1)
		go func() {
			defer probeWg.Done()
			c.probeLoop(probeCtx)
		}()

		var ws unix.WaitStatus
		stoppedByCtx := false
		select {
		case ws = <-exitCh:
			probeCancel()
			probeWg.Wait()
			// Kill any orphaned descendants left in the child's process group so they cannot
			// keep holding the service port or log pipes across the restart.
			c.killGroup(pid)
		case <-ctx.Done():
			stoppedByCtx = true
			probeCancel()
			probeWg.Wait()
			ws = c.terminateChild(pid, exitCh)
		}

		// Drain remaining bytes from the pipes and flush both redactors.
		drained := make(chan struct{})
		go func() {
			pumps.Wait()
			close(drained)
		}()
		drainWait := c.m.drainTimeout
		if drainWait <= 0 {
			drainWait = serviceOutputDrainTimeout
		}
		select {
		case <-drained:
		case <-time.After(drainWait):
		}
		for _, r := range readers {
			_ = r.Close()
		}
		<-drained

		ex := buildServiceExit(ws, c.m.now().UTC())
		if stoppedByCtx || ctx.Err() != nil {
			c.mu.Lock()
			c.lastExit = ex
			c.mu.Unlock()
			c.markStopped("service stopped")
			return
		}

		uptime := c.m.now().UTC().Sub(spawnAt)
		resetAfter := c.m.backoffResetAfter
		if resetAfter <= 0 {
			resetAfter = serviceBackoffResetAfter
		}
		var delay time.Duration
		if uptime >= resetAfter {
			c.mu.Lock()
			c.consecutiveFailures = 0
			c.mu.Unlock()
			delay = c.m.backoffInitial
			if delay <= 0 {
				delay = serviceBackoffInitial
			}
			backoff = nextBackoffDelay(delay, c.m.backoffInitial, c.m.backoffMax)
		} else {
			delay = backoff
			backoff = nextBackoffDelay(backoff, c.m.backoffInitial, c.m.backoffMax)
		}

		c.recordBackoff(ex, delay, "process exited")
		if !c.waitBackoff(ctx, delay) {
			c.markStopped("service stopped")
			return
		}
	}
}

func (c *serviceComponent) spawnChild() (int, chan unix.WaitStatus, []*os.File, error) {
	devNull, err := os.OpenFile(os.DevNull, os.O_RDONLY, 0)
	if err != nil {
		return 0, nil, nil, err
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		_ = devNull.Close()
		return 0, nil, nil, err
	}
	errR, errW, err := os.Pipe()
	if err != nil {
		_ = devNull.Close()
		_ = outR.Close()
		_ = outW.Close()
		return 0, nil, nil, err
	}

	cwd := c.cfg.Cwd
	if cwd == "" {
		cwd = "/"
	}
	if c.user.uid != 0 {
		// So that a program may open /dev/stdout by name, as many images set up for their logs.
		_ = outW.Chown(c.user.uid, c.user.gid)
		_ = errW.Chown(c.user.uid, c.user.gid)
	}
	path, dir := c.m.sup.exe, ""
	execArgv := append([]string{"orbit-sandbox-init", execHelperArg, c.root, cwd, c.user.ids(), "--"}, c.cfg.Command...)
	if c.m.sup.direct {
		path, execArgv, dir = "/usr/bin/env", append([]string{"env", "--"}, c.cfg.Command...), cwd
	}

	done := make(chan unix.WaitStatus, 1)
	c.m.sup.mu.Lock()
	pid, err := syscall.ForkExec(path, execArgv, &syscall.ProcAttr{
		Dir:   dir,
		Env:   c.env,
		Files: []uintptr{devNull.Fd(), outW.Fd(), errW.Fd()},
		Sys:   &syscall.SysProcAttr{Setpgid: true},
	})
	if err != nil {
		c.m.sup.mu.Unlock()
		_ = devNull.Close()
		_ = outR.Close()
		_ = outW.Close()
		_ = errR.Close()
		_ = errW.Close()
		return 0, nil, nil, err
	}
	c.m.sup.running[pid] = done
	if c.m.sup.servicePids == nil {
		c.m.sup.servicePids = map[int]struct{}{}
	}
	c.m.sup.servicePids[pid] = struct{}{}
	c.m.sup.mu.Unlock()

	_ = devNull.Close()
	_ = outW.Close()
	_ = errW.Close()
	return pid, done, []*os.File{outR, errR}, nil
}

func (c *serviceComponent) terminateChild(pid int, exitCh chan unix.WaitStatus) unix.WaitStatus {
	if sig := serviceStopSignals[c.cfg.StopSignal]; sig != 0 {
		_ = unix.Kill(pid, sig)
	} else {
		_ = unix.Kill(-pid, unix.SIGTERM)
		for _, p := range groupAndDescendants(pid) {
			_ = unix.Kill(p, unix.SIGTERM)
		}
	}
	select {
	case ws := <-exitCh:
		c.killGroup(pid)
		return ws
	case <-time.After(time.Until(c.stopBy)):
	}
	c.killGroup(pid)
	select {
	case ws := <-exitCh:
		return ws
	case <-time.After(serviceKillWait):
		return 0
	}
}

func (c *serviceComponent) killGroup(pgid int) {
	if pgid <= 0 {
		return
	}
	deadline := time.Now().Add(serviceKillWait)
	for {
		targets := groupAndDescendants(pgid)
		if c.user.uid != 0 && !c.m.sup.direct {
			// The user is the component's alone, so what left its process group is found by it.
			targets = append(targets, processesOf(c.user.uid)...)
		}
		if len(targets) == 0 {
			return
		}
		if time.Now().After(deadline) {
			return
		}
		_ = unix.Kill(-pgid, unix.SIGKILL)
		for _, p := range targets {
			_ = unix.Kill(p, unix.SIGKILL)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func buildServiceExit(ws unix.WaitStatus, at time.Time) *serviceExit {
	ex := &serviceExit{At: at.Format(time.RFC3339Nano)}
	switch {
	case ws.Exited():
		code := ws.ExitStatus()
		ex.Code = &code
	case ws.Signaled():
		ex.Signal = int(ws.Signal())
	}
	return ex
}

func (c *serviceComponent) recordBackoff(ex *serviceExit, delay time.Duration, detail string) {
	now := c.m.now().UTC()
	c.mu.Lock()
	c.state = "backoff"
	c.pid = 0
	c.health = "unhealthy"
	c.healthDetail = detail
	c.healthySince = time.Time{}
	c.restarts++
	c.consecutiveFailures++
	c.backoffMs = delay.Milliseconds()
	c.nextRestartAt = now.Add(delay)
	if ex != nil {
		c.lastExit = ex
	}
	c.mu.Unlock()
}

func (c *serviceComponent) waitBackoff(ctx context.Context, delay time.Duration) bool {
	if c.m.onBackoff != nil {
		c.m.onBackoff(delay)
	}
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (c *serviceComponent) setHealthDetail(detail string) {
	c.mu.Lock()
	c.healthDetail = detail
	c.mu.Unlock()
}

func (c *serviceComponent) markStopped(detail string) {
	c.mu.Lock()
	c.state = "stopped"
	c.pid = 0
	c.health = "unhealthy"
	c.healthDetail = detail
	c.healthySince = time.Time{}
	c.backoffMs = 0
	c.nextRestartAt = time.Time{}
	c.mu.Unlock()
}

func (c *serviceComponent) probeLoop(ctx context.Context) {
	interval := c.m.healthInterval
	if interval <= 0 {
		interval = serviceHealthInterval
	}
	timeout := c.m.healthTimeout
	if timeout <= 0 {
		timeout = serviceHealthTimeout
	}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DisableKeepAlives: true,
		},
		// Never follow redirects off 127.0.0.1:<port>.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	defer client.CloseIdleConnections()

	runOne := func() {
		if ctx.Err() != nil {
			return
		}
		ok, detail := probeServiceOnce(ctx, client, c.cfg, timeout, c.volume == nil)
		if ctx.Err() != nil {
			return
		}
		now := c.m.now().UTC()
		c.mu.Lock()
		c.lastHealthCheckAt = now
		if ok {
			if c.health != "healthy" {
				c.healthySince = now
			}
			c.health = "healthy"
			c.healthDetail = detail
			c.healthyOnce.Do(func() { close(c.wasHealthy) })
		} else {
			c.health = "unhealthy"
			c.healthDetail = detail
			c.healthySince = time.Time{}
		}
		c.mu.Unlock()
	}

	runOne()
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			runOne()
		}
	}
}

// probeServiceOnce tries 127.0.0.1, where a hosted service's components reach each other. orIPv6 also takes a TCP
// listener on [::1] alone, for a sandbox's preview app.
func probeServiceOnce(ctx context.Context, client *http.Client, cfg componentConfig, timeout time.Duration, orIPv6 bool) (bool, string) {
	port, healthPath := cfg.Port, cfg.HealthPath
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	if cfg.Health == healthPostgres {
		return probePostgres(ctx, addr, timeout)
	}
	if healthPath == "" {
		d := net.Dialer{Timeout: timeout}
		c, err := d.DialContext(ctx, "tcp", addr)
		if err != nil {
			if orIPv6 {
				if c6, err6 := d.DialContext(ctx, "tcp", fmt.Sprintf("[::1]:%d", port)); err6 == nil {
					_ = c6.Close()
					return true, "tcp ok"
				}
			}
			return false, "tcp probe failed: " + err.Error()
		}
		_ = c.Close()
		return true, "tcp ok"
	}

	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "http://"+addr+healthPath, nil)
	if err != nil {
		return false, "http probe failed: " + err.Error()
	}
	resp, err := client.Do(req)
	if err != nil {
		return false, "http probe failed: " + err.Error()
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	_ = resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return true, fmt.Sprintf("http %d", resp.StatusCode)
	}
	return false, fmt.Sprintf("http %d", resp.StatusCode)
}

// handleConfigureService reads the JSON serviceConfig streamed from ctl configure-service over
// kindStdin packets and starts (or reconfigures) the hosted service supervisor.
func (s *supervisor) handleConfigureService(c *net.UnixConn, req ctlRequest) {
	if s.service == nil {
		send(c, control{Error: "service supervisor is not initialized"})
		return
	}
	var payload bytes.Buffer
	buf := make([]byte, maxRequest)
	for {
		n, err := c.Read(buf)
		if err != nil || n == 0 {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service input ended unexpectedly"})
			return
		}
		if buf[0] != kindStdin {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service expected stdin payload"})
			return
		}
		chunk := buf[1:n]
		if len(chunk) == 0 {
			break
		}
		if payload.Len()+len(chunk) > maxServiceConfigBytes {
			clear(payload.Bytes())
			send(c, control{Error: "configure-service payload exceeds 1 MiB limit"})
			return
		}
		payload.Write(chunk)
	}

	raw := payload.Bytes()
	var cfg serviceConfig
	err := json.Unmarshal(raw, &cfg)
	clear(raw)
	if err != nil {
		send(c, control{Error: "bad configure-service JSON: " + err.Error()})
		return
	}
	if strings.TrimSpace(req.EdgeKey) != "" && strings.TrimSpace(cfg.EdgeKey) == "" {
		cfg.EdgeKey = req.EdgeKey
	}

	res, err := s.service.configure(cfg)
	if err != nil {
		send(c, control{Error: err.Error()})
		return
	}
	if len(s.volumes) > 0 {
		res.Roots = s.volumes[0].roots()
	}
	if cfg.Release != "" {
		// A retry of the same release polls the same process, including after an ambiguous exec result.
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) {
			st := s.service.snapshot()
			if st == nil || (st.Release != "" && st.Release != cfg.Release) {
				break
			}
			if st.Health == "healthy" {
				res.State = "healthy"
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	send(c, control{ConfigureService: res})
}

// handleServiceLogs streams the requested slice of redacted ring log bytes as kindStdout packets,
// followed by a kindControl metadata packet.
func (s *supervisor) handleServiceLogs(c *net.UnixConn, req ctlRequest) {
	if s.service == nil {
		send(c, control{Error: "service supervisor is not initialized"})
		return
	}
	var lreq serviceLogsRequest
	if req.ServiceLogs != nil {
		lreq = *req.ServiceLogs
	}
	data, meta, err := s.service.readLogs(lreq)
	if err != nil {
		send(c, control{Error: err.Error()})
		return
	}
	for len(data) > 0 {
		n := len(data)
		if n > maxChunk {
			n = maxChunk
		}
		pkt := make([]byte, 1+n)
		pkt[0] = kindStdout
		copy(pkt[1:], data[:n])
		if _, err := c.Write(pkt); err != nil {
			return
		}
		data = data[n:]
	}
	send(c, control{ServiceLogs: &meta})
}
