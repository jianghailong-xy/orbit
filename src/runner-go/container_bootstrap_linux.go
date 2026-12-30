//go:build linux

package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
)

const (
	containerCommand       = "container"
	containerCompatCommand = "orbit-container"

	// containerDefaultRoot is where the user's persistent volume is mounted as the home directory itself.
	containerDefaultRoot = "/home/orbit"
	// containerTmpName is the volume's directory mounted at /tmp (managed-runner-resources.ts TMP_SUBPATH,
	// docker-channel/channel.py TMP_SUBPATH): filled, it gives the writer ENOSPC like the rest of the volume.
	// The runner empties it (managed_tmp.go).
	containerTmpName = ".orbit-tmp"

	containerDefaultUID = 10001
	containerDefaultGID = 10001

	// containerEarlierHome is where an image before a944a7f362 (2026-11-17) kept home: the volume was
	// mounted at /var/lib/orbit with home in its `home` folder. A volume it ran on is moved to today's
	// layout on the next start (moveEarlierHome); the image keeps /var/lib/orbit/home -> /home/orbit.
	containerEarlierHome = "/var/lib/orbit/home"
	// containerMovingHome is the earlier home set aside at the volume root while its entries are moved out.
	containerMovingHome = ".orbit-earlier-home"
	// containerSettingAside is an unused root home being moved aside before renaming to containerEmptyHome + UTC time.
	containerSettingAside = ".orbit-setting-aside-home"
	containerEmptyHome    = ".orbit-empty-home-"

	// envManagedRunnerInstanceFile is the Docker backend's read-only bootstrap file stating
	// {"runnerId", "generation", "instanceUid"} (deploy/managed-runner/docker-channel).
	envManagedRunnerInstanceFile = "ORBIT_MANAGED_RUNNER_INSTANCE_FILE"
)

var (
	containerBootstrapFiles = map[string]bool{
		"config.json":             true,
		"container-identity.json": true,
		"container.lock":          true,
		"managed-instance.json":   true,
	}
	containerSignInPatterns = []string{
		".claude/.credentials.json",
		".orbit/claude-accounts/*/.credentials.json",
		".codex/auth.json",
		".orbit/codex-accounts/*/auth.json",
		".kimi-code/credentials/*",
		".orbit/kimi-accounts/*/credentials/*",
		".orbit/antigravity/google/antigravity-cli/antigravity-oauth-token*",
		".orbit/antigravity-accounts/*/antigravity-cli/antigravity-oauth-token*",
		".gemini/antigravity-cli/antigravity-oauth-token*",
		".orbit/cursor/*/xdg-config/cursor/auth.json",
		".orbit/cursor-accounts/*/xdg-config/cursor/auth.json",
		".config/cursor/auth.json",
		".cursor/auth.json",
	}
	containerSingleLabelHost = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	containerNonAlnumPattern = regexp.MustCompile(`[^A-Za-z0-9]`)
)

type containerIdentity struct {
	LayoutVersion int    `json:"layoutVersion"`
	RunnerID      string `json:"runnerId"`
	ServerURL     string `json:"serverUrl"`
	WorkDir       string `json:"workDir"`
}

type managedInstanceMarker struct {
	Generation int    `json:"generation"`
	PodUID     string `json:"podUid"`
	RunnerID   string `json:"runnerId"`
}

// containerExitError carries an explicit process exit status (e.g. 128 + signal during enrollment).
type containerExitError struct {
	code int
}

func (e *containerExitError) Error() string {
	return fmt.Sprintf("exit status %d", e.code)
}

// containerBootstrap holds the paths and OS hooks for `orbit container {init-volume|check|run}`.
// Production uses defaultContainerBootstrap(); tests inject scratch roots, UID/GID, mountinfo, and hooks.
type containerBootstrap struct {
	root          string
	uid           int
	gid           int
	mountinfoPath string
	orbitBin      string
	stdout        io.Writer
	stderr        io.Writer

	requireMountFn func() error
	geteuid        func() int
	environ        func() []string
	lookupEnv      func(string) (string, bool)
	rename         func(oldpath, newpath string) error
	now            func() time.Time
	runRegister    func(argv []string, env map[string]string) error
	handoff        func(env map[string]string) error
}

func defaultContainerBootstrap() *containerBootstrap {
	b := &containerBootstrap{
		root:          containerDefaultRoot,
		uid:           containerDefaultUID,
		gid:           containerDefaultGID,
		mountinfoPath: "/proc/self/mountinfo",
		orbitBin:      "/usr/local/bin/orbit",
		stdout:        os.Stdout,
		stderr:        os.Stderr,
		geteuid:       os.Geteuid,
		environ:       os.Environ,
		lookupEnv:     os.LookupEnv,
		rename:        os.Rename,
		now:           time.Now,
	}
	b.requireMountFn = b.defaultRequireMount
	b.runRegister = b.defaultRunRegister
	b.handoff = b.defaultHandoff
	return b
}

// runContainerBootstrap is the entrypoint for `orbit container <action>` and `/usr/local/bin/orbit-container <action>`.
func runContainerBootstrap(args []string) int {
	b := defaultContainerBootstrap()
	if err := b.dispatch(args); err != nil {
		var exitErr *containerExitError
		if errors.As(err, &exitErr) {
			return exitErr.code
		}
		fmt.Fprintf(b.stderr, "orbit-container: %v\n", err)
		return 1
	}
	return 0
}

func (b *containerBootstrap) dispatch(args []string) error {
	if len(args) != 1 {
		return errors.New("usage: orbit-container {init-volume|check|run}")
	}
	switch args[0] {
	case "init-volume":
		return b.initVolume()
	case "check":
		return b.check()
	case "run":
		return b.run()
	default:
		return errors.New("usage: orbit-container {init-volume|check|run}")
	}
}

func (b *containerBootstrap) getenv(key string) string {
	v, _ := b.lookupEnv(key)
	return v
}

func (b *containerBootstrap) hasEnv(key string) bool {
	_, ok := b.lookupEnv(key)
	return ok
}

// paths returns home, the runner's state dir (.orbit), and the runner's own work directory (home itself).
func (b *containerBootstrap) paths() (home, orbit, workspace string) {
	home = b.root
	orbit = filepath.Join(home, ".orbit")
	return home, orbit, home
}

// legacyWorkdirs returns the work directories earlier images named: orbit-repos/default and orbit-repos.
func (b *containerBootstrap) legacyWorkdirs() (oldDefault, repos string) {
	home, _, _ := b.paths()
	repos = filepath.Join(home, "orbit-repos")
	return filepath.Join(repos, "default"), repos
}

func (b *containerBootstrap) sameWorkdir(value string) bool {
	_, _, workspace := b.paths()
	oldDefault, repos := b.legacyWorkdirs()
	return value == workspace || value == oldDefault || value == repos
}

func (b *containerBootstrap) directories() []string {
	home, orbit, _ := b.paths()
	return []string{
		home,
		orbit,
		filepath.Join(home, ".codex"),
		filepath.Join(home, ".claude"),
		filepath.Join(orbit, "runs"),
		filepath.Join(orbit, "worktrees"),
		filepath.Join(orbit, "uploads"),
		filepath.Join(orbit, "codex-state"),
	}
}

func (b *containerBootstrap) requireMount() error {
	return b.requireMountFn()
}

func (b *containerBootstrap) defaultRequireMount() error {
	data, err := os.ReadFile(b.mountinfoPath)
	if err != nil {
		return err
	}
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 4 && fields[4] == b.root {
			return nil
		}
	}
	return errors.New("mount the user's persistent volume at /home/orbit")
}

func (b *containerBootstrap) privatePath(path string, directory, initialize bool) error {
	var st unix.Stat_t
	if err := unix.Lstat(path, &st); err != nil {
		return err
	}
	fileType := st.Mode & unix.S_IFMT
	correctType := (directory && fileType == unix.S_IFDIR) || (!directory && fileType == unix.S_IFREG)
	ownerOK := int(st.Uid) == b.uid || (initialize && st.Uid == 0)
	if !correctType || !ownerOK {
		return fmt.Errorf("unexpected type or owner: %s", path)
	}
	if initialize {
		if err := unix.Lchown(path, b.uid, b.gid); err != nil {
			return err
		}
	}
	mode := uint32(0o600)
	if directory {
		mode = 0o700
	}
	return unix.Chmod(path, mode)
}

func (b *containerBootstrap) prepare(initialize bool) error {
	if err := b.requireMount(); err != nil {
		return err
	}
	euid := b.geteuid()
	if (initialize && euid != 0) || (!initialize && euid != b.uid) {
		return errors.New("init-volume requires root; run/check require UID 10001")
	}
	unix.Umask(0o077)
	for _, dir := range b.directories() {
		// Check every ancestor before descending; never follow retained symlinks.
		if _, err := os.Lstat(dir); os.IsNotExist(err) {
			if err := os.Mkdir(dir, 0o700); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		if err := b.privatePath(dir, true, initialize); err != nil {
			return err
		}
	}
	_, orbit, _ := b.paths()
	for _, name := range []string{
		"config.json",
		"container-identity.json",
		"registration-pending.json",
		"container.lock",
		"managed-instance.json",
	} {
		path := filepath.Join(orbit, name)
		if _, err := os.Lstat(path); err == nil {
			if err := b.privatePath(path, false, initialize); err != nil {
				return err
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

func (b *containerBootstrap) initVolume() error {
	// Scoped one-shot init: no recursive chown, credentials, network, or runner start.
	if err := b.prepare(true); err != nil {
		return err
	}
	return b.prepareTmp()
}

// prepareTmp opens the volume's /tmp directory (.orbit-tmp) with mode 01777 like /tmp.
// The kubelet makes a subPath it does not find root-owned with the volume root's mode (0700),
// which UID 10001 cannot write. Anything else in its place (a symlink or non-directory) is replaced.
// Absent, it is left absent: the template that mounts it makes it, and an earlier one has its own /tmp.
func (b *containerBootstrap) prepareTmp() error {
	home, _, _ := b.paths()
	path := filepath.Join(home, containerTmpName)
	var st unix.Stat_t
	err := unix.Lstat(path, &st)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	if err != nil {
		return err
	}
	if (st.Mode & unix.S_IFMT) != unix.S_IFDIR {
		if err := os.Remove(path); err != nil {
			return err
		}
		if err := os.Mkdir(path, 0o700); err != nil {
			return err
		}
	}
	return unix.Chmod(path, 0o1777)
}

// verifyTmp confirms at non-root startup (e.g. a waking Pod that omitted init-volume under Phase 3A)
// that .orbit-tmp, if present, is a real directory writable by UID 10001 with sticky mode 01777.
// If root-owned with mode 0700 or replaced by a non-directory/symlink, run fails cleanly so the
// manager clears volumeInitializedAt and retries with init-volume.
func (b *containerBootstrap) verifyTmp() error {
	home, _, _ := b.paths()
	path := filepath.Join(home, containerTmpName)
	var st unix.Stat_t
	err := unix.Lstat(path, &st)
	if errors.Is(err, unix.ENOENT) {
		return nil
	}
	if err != nil {
		return err
	}
	if (st.Mode & unix.S_IFMT) != unix.S_IFDIR {
		return fmt.Errorf("unexpected type for %s (requires init-volume)", path)
	}
	if (st.Mode & 0o7777) == 0o1777 {
		return nil
	}
	if int(st.Uid) != b.uid {
		return fmt.Errorf("unexpected owner or mode for %s (requires init-volume)", path)
	}
	return unix.Chmod(path, 0o1777)
}

func (b *containerBootstrap) cleanEnv() map[string]string {
	home, orbit, _ := b.paths()
	env := make(map[string]string)
	for _, entry := range b.environ() {
		key, val, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		if strings.HasPrefix(key, "ORBIT_") || key == "KUBECONFIG" || key == "DOCKER_HOST" {
			continue
		}
		env[key] = val
	}
	env["HOME"] = home
	env["ORBIT_HOME"] = orbit
	env["CODEX_HOME"] = filepath.Join(home, ".codex")
	env["CLAUDE_CONFIG_DIR"] = filepath.Join(home, ".claude")
	env["ORBIT_ENGINE_STORE"] = "/opt/orbit-engines"
	env["ORBIT_NO_SELFUPDATE"] = "1"
	env["ORBIT_NO_ENGINE_UPDATE"] = "1"
	env["PATH"] = strings.Join([]string{
		"/usr/local/go/bin",
		"/usr/local/bin",
		"/usr/bin",
		"/bin",
		filepath.Join(home, ".local/bin"),
		filepath.Join(home, ".opencode/bin"),
		filepath.Join(home, ".kimi-code/bin"),
	}, ":")
	return env
}

// containerPrivateHost reports whether hostname is a private, loopback, or link-local IP literal,
// or a single-label name (a Compose service).
func containerPrivateHost(hostname string) bool {
	if addr, err := netip.ParseAddr(hostname); err == nil {
		addr = addr.Unmap()
		return addr.IsPrivate() || addr.IsLoopback() || addr.IsLinkLocalUnicast()
	}
	return containerSingleLabelHost.MatchString(hostname)
}

func (b *containerBootstrap) serverURL() (string, error) {
	value := strings.TrimRight(b.getenv("ORBIT_RUNNER_SERVER_URL"), "/")
	parsed, err := url.Parse(value)
	if err != nil {
		return "", errors.New("ORBIT_RUNNER_SERVER_URL must explicitly name the approved HTTPS test server")
	}
	hostname := strings.ToLower(parsed.Hostname())
	scheme := strings.ToLower(parsed.Scheme)
	// A Docker backend container (identity in bootstrap file, beside the manager's credential) reaches
	// the server over the host's container network: plain HTTP is accepted there to a private address only.
	// Without the credential file it is an enrollment, whose one-time token never travels in plain HTTP beyond loopback.
	dockerPrivate := b.getenv(envManagedRunnerInstanceFile) != "" &&
		b.getenv("ORBIT_RUNNER_CREDENTIAL_FILE") != "" &&
		containerPrivateHost(hostname)
	allowedScheme := scheme == "https" ||
		(scheme == "http" && (hostname == "127.0.0.1" || hostname == "localhost" || hostname == "::1" || dockerPrivate))
	if hostname == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery ||
		parsed.Fragment != "" || strings.Contains(value, "#") || !allowedScheme {
		return "", errors.New("ORBIT_RUNNER_SERVER_URL must explicitly name the approved HTTPS test server")
	}
	return value, nil
}

func decodeJSONObject(data []byte, path string) (map[string]any, error) {
	if !utf8.Valid(data) {
		return nil, fmt.Errorf("invalid retained JSON: %s", path)
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var raw any
	if err := dec.Decode(&raw); err != nil {
		return nil, fmt.Errorf("invalid retained JSON: %s", path)
	}
	var trailing any
	if err := dec.Decode(&trailing); err != io.EOF {
		return nil, fmt.Errorf("invalid retained JSON: %s", path)
	}
	obj, ok := raw.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("invalid retained object: %s", path)
	}
	return obj, nil
}

func (b *containerBootstrap) readJSON(path string) (map[string]any, error) {
	if err := b.privatePath(path, false, false); err != nil {
		return nil, err
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return decodeJSONObject(data, path)
}

func fsyncDirectory(path string) error {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if err != nil {
		return err
	}
	syncErr := unix.Fsync(fd)
	closeErr := unix.Close(fd)
	if syncErr != nil {
		return syncErr
	}
	return closeErr
}

func (b *containerBootstrap) durableJSON(path string, value any) error {
	encoded, err := json.Marshal(value)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".container-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(encoded); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := b.rename(tmpPath, path); err != nil {
		return err
	}
	cleanup = false
	return fsyncDirectory(dir)
}

func (b *containerBootstrap) lockVolume(orbitDir string) (int, error) {
	if orbitDir == "" {
		_, orbitDir, _ = b.paths()
	}
	lockPath := filepath.Join(orbitDir, "container.lock")
	fd, err := unix.Open(lockPath, unix.O_RDWR|unix.O_CREAT|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0o600)
	if err != nil {
		return -1, err
	}
	if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		_ = unix.Close(fd)
		return -1, errors.New("another local runner process holds this volume")
	}
	return fd, nil
}

func jsonExactInt(v any) (int, bool) {
	num, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	s := string(num)
	if s == "" {
		return 0, false
	}
	start := 0
	if s[0] == '-' {
		start = 1
	}
	if start >= len(s) {
		return 0, false
	}
	for i := start; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return 0, false
	}
	return n, true
}

func jsonNonEmptyString(m map[string]any, key string) (string, bool) {
	v, ok := m[key].(string)
	if !ok || strings.TrimSpace(v) == "" {
		return "", false
	}
	return v, true
}

func jsonAutoInstallEnginesDisabled(m map[string]any) bool {
	raw, exists := m["autoInstallEngines"]
	if !exists {
		return true
	}
	b, ok := raw.(bool)
	return ok && !b
}

func isASCIIDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func pathExistsOrSymlink(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func isRealDir(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSymlink == 0 && info.IsDir()
}

func isRealRegularFile(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSymlink == 0 && info.Mode().IsRegular()
}

func (b *containerBootstrap) loadIdentity() (containerIdentity, error) {
	_, orbit, workspace := b.paths()
	config, err := b.readJSON(filepath.Join(orbit, "config.json"))
	if err != nil {
		return containerIdentity{}, err
	}
	server, err := b.serverURL()
	if err != nil {
		return containerIdentity{}, err
	}
	runnerID, okID := jsonNonEmptyString(config, "runnerId")
	_, okTok := jsonNonEmptyString(config, "runnerToken")
	cfgServer, okSrv := jsonNonEmptyString(config, "serverUrl")
	workDir, okWD := config["workDir"].(string)
	if !okID || !okTok || !okSrv || cfgServer != server || !okWD || !b.sameWorkdir(workDir) ||
		!jsonAutoInstallEnginesDisabled(config) {
		return containerIdentity{}, errors.New("retained config does not match the fixed runner contract")
	}
	if expected := b.getenv("ORBIT_RUNNER_EXPECTED_ID"); expected != "" && runnerID != expected {
		// config.json keeps the UUID `orbit register` prints; the owner API's public id spells
		// the same runner differently and does not match here.
		return containerIdentity{}, errors.New(
			"retained runner ID does not match the expected user's volume " +
				"(ORBIT_RUNNER_EXPECTED_ID is the runner UUID that `orbit-container check` prints)",
		)
	}
	identity := containerIdentity{
		LayoutVersion: 1,
		RunnerID:      runnerID,
		ServerURL:     cfgServer,
		WorkDir:       workspace,
	}
	markerPath := filepath.Join(orbit, "container-identity.json")
	if pathExistsOrSymlink(markerPath) {
		retained, err := b.readJSON(markerPath)
		if err != nil {
			return containerIdentity{}, err
		}
		layoutVer, okVer := jsonExactInt(retained["layoutVersion"])
		retID, okRetID := retained["runnerId"].(string)
		retSrv, okRetSrv := retained["serverUrl"].(string)
		retWD, okRetWD := retained["workDir"].(string)
		if len(retained) != 4 || !okVer || layoutVer != identity.LayoutVersion ||
			!okRetID || retID != identity.RunnerID ||
			!okRetSrv || retSrv != identity.ServerURL ||
			!okRetWD || !b.sameWorkdir(retWD) {
			return containerIdentity{}, errors.New("retained volume identity mismatch")
		}
	}
	return identity, nil
}

func dirHasEntries(path string) (bool, error) {
	entries, err := os.ReadDir(path)
	if err != nil {
		return false, err
	}
	return len(entries) > 0, nil
}

func (b *containerBootstrap) register() error {
	home, orbit, workspace := b.paths()
	repos := filepath.Join(home, "orbit-repos")
	pending := filepath.Join(orbit, "registration-pending.json")
	if pathExistsOrSymlink(pending) || pathExistsOrSymlink(filepath.Join(orbit, "container-identity.json")) {
		return errors.New("registration result is uncertain; reconcile it without re-enrolling")
	}
	stateDirs := map[string]bool{
		"runs":        true,
		"worktrees":   true,
		"uploads":     true,
		"codex-state": true,
	}
	hasRetainedData := false
	for name := range stateDirs {
		nonEmpty, err := dirHasEntries(filepath.Join(orbit, name))
		if err != nil {
			return err
		}
		if nonEmpty {
			hasRetainedData = true
			break
		}
	}
	if !hasRetainedData {
		entries, err := os.ReadDir(orbit)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if !stateDirs[e.Name()] && e.Name() != "container.lock" {
				hasRetainedData = true
				break
			}
		}
	}
	if !hasRetainedData {
		for _, name := range []string{".codex", ".claude"} {
			nonEmpty, err := dirHasEntries(filepath.Join(home, name))
			if err != nil {
				return err
			}
			if nonEmpty {
				hasRetainedData = true
				break
			}
		}
	}
	if !hasRetainedData {
		// An earlier image made orbit-repos, empty, before its first registration.
		if info, err := os.Lstat(repos); err == nil {
			if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
				hasRetainedData = true
			} else if nonEmpty, err := dirHasEntries(repos); err != nil {
				return err
			} else if nonEmpty {
				hasRetainedData = true
			}
		} else if !os.IsNotExist(err) {
			return err
		}
	}
	if !hasRetainedData {
		// lost+found: an ext4 volume's own, at its root, which is home.
		// containerTmpName: the template's /tmp, made by the kubelet before any container starts.
		allowedRoot := map[string]bool{
			".orbit":         true,
			".codex":         true,
			".claude":        true,
			"orbit-repos":    true,
			"lost+found":     true,
			containerTmpName: true,
		}
		entries, err := os.ReadDir(home)
		if err != nil {
			return err
		}
		for _, e := range entries {
			if !allowedRoot[e.Name()] {
				hasRetainedData = true
				break
			}
		}
	}
	if hasRetainedData {
		return errors.New("retained session/repository data has no config; restore the original identity")
	}

	name := strings.TrimSpace(b.getenv("ORBIT_RUNNER_NAME"))
	concurrencyStr := b.getenv("ORBIT_RUNNER_MAX_CONCURRENT")
	tokenPath := b.getenv("ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE")
	concurrency, err := strconv.Atoi(concurrencyStr)
	if name == "" || !isASCIIDigits(concurrencyStr) || err != nil || concurrency < 1 || tokenPath == "" {
		return errors.New("first start requires runner name, positive max concurrency, and enrollment token file")
	}
	tokenBytes, err := os.ReadFile(tokenPath)
	if err != nil {
		return err
	}
	token := strings.TrimSpace(string(tokenBytes))
	if token == "" {
		return errors.New("empty one-time enrollment token")
	}
	server, err := b.serverURL()
	if err != nil {
		return err
	}
	// This marker survives ambiguous HTTP outcomes and process loss. Never retry by registering
	// a new identity: an operator must reconcile the server-side attempt and original credential.
	if err := b.durableJSON(pending, map[string]string{"name": name, "serverUrl": server}); err != nil {
		return err
	}
	argv := []string{
		b.orbitBin, "register",
		"--server", server,
		"--token", token,
		"--name", name,
		"--max-concurrent", concurrencyStr,
		"--workdir", workspace,
		"--no-service",
		"--no-auto-install-engines",
	}
	return b.runRegister(argv, b.cleanEnv())
}

func envMapToSlice(env map[string]string) []string {
	keys := make([]string, 0, len(env))
	for k := range env {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		out = append(out, k+"="+env[k])
	}
	return out
}

func (b *containerBootstrap) defaultRunRegister(argv []string, env map[string]string) error {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = envMapToSlice(env)
	cmd.Stdin = nil // /dev/null
	cmd.Stdout = b.stdout
	cmd.Stderr = b.stderr
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, unix.SIGTERM, unix.SIGINT)
	defer signal.Stop(sigCh)
	var stopped unix.Signal
	handleSignal := func(sig os.Signal) {
		s, ok := sig.(syscall.Signal)
		if !ok {
			return
		}
		if stopped == 0 {
			stopped = unix.Signal(s)
		}
		if cmd.Process != nil {
			_ = cmd.Process.Signal(s)
		}
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	for {
		select {
		case sig := <-sigCh:
			handleSignal(sig)
			continue
		default:
		}
		break
	}
	waitCh := make(chan error, 1)
	go func() {
		waitCh <- cmd.Wait()
	}()
	for {
		select {
		case sig := <-sigCh:
			handleSignal(sig)
		case waitErr := <-waitCh:
			if stopped != 0 {
				return &containerExitError{code: 128 + int(stopped)}
			}
			if waitErr != nil {
				return errors.New("enrollment failed; reconcile the persisted attempt before retrying")
			}
			return nil
		}
	}
}

func (b *containerBootstrap) instanceFileIdentity(expected string) (string, string, error) {
	path := b.getenv(envManagedRunnerInstanceFile)
	data, err := os.ReadFile(path)
	if err != nil {
		return "", "", fmt.Errorf("the instance file %s could not be read", path)
	}
	value, err := decodeJSONObject(data, path)
	if err != nil {
		return "", "", fmt.Errorf("the instance file %s could not be read", path)
	}
	_, hasID := value["runnerId"]
	_, hasGen := value["generation"]
	_, hasUID := value["instanceUid"]
	if len(value) != 3 || !hasID || !hasGen || !hasUID {
		return "", "", errors.New("the instance file must state exactly runnerId, generation and instanceUid")
	}
	if rid, ok := value["runnerId"].(string); !ok || rid != expected {
		return "", "", errors.New("the instance file names another runner than ORBIT_RUNNER_EXPECTED_ID")
	}
	genInt, okGen := jsonExactInt(value["generation"])
	genStr := strconv.Itoa(genInt)
	instanceUID, okUID := value["instanceUid"].(string)
	if !okGen || !managedGenerationPattern.MatchString(genStr) || !okUID || !managedPodUIDPattern.MatchString(instanceUID) {
		return "", "", errors.New("the instance file needs a positive generation and a canonical instance UID")
	}
	return genStr, instanceUID, nil
}

func (b *containerBootstrap) managedInstance() (managedInstanceMarker, string, error) {
	if b.getenv("ORBIT_RUNNER_ENROLLMENT_TOKEN_FILE") != "" {
		return managedInstanceMarker{}, "", errors.New("a managed runner Pod is given a runner credential, never an enrollment token")
	}
	expected := strings.TrimSpace(b.getenv("ORBIT_RUNNER_EXPECTED_ID"))
	if !managedPodUIDPattern.MatchString(expected) {
		return managedInstanceMarker{}, "", errors.New("a managed runner Pod needs ORBIT_RUNNER_EXPECTED_ID, its runner's UUID")
	}
	var generation, podUID string
	if b.getenv(envManagedRunnerInstanceFile) != "" {
		if b.hasEnv(envManagedRunnerGeneration) || b.hasEnv(envManagedRunnerPodUID) {
			return managedInstanceMarker{}, "", errors.New("an instance is stated by its instance file or by the Downward API, never both")
		}
		var err error
		generation, podUID, err = b.instanceFileIdentity(expected)
		if err != nil {
			return managedInstanceMarker{}, "", err
		}
	} else {
		generation = strings.TrimSpace(b.getenv(envManagedRunnerGeneration))
		podUID = strings.ToLower(strings.TrimSpace(b.getenv(envManagedRunnerPodUID)))
	}
	if !managedGenerationPattern.MatchString(generation) || !managedPodUIDPattern.MatchString(podUID) {
		return managedInstanceMarker{}, "", errors.New("a managed runner Pod needs its generation and Pod UID from the Downward API")
	}
	credPath := b.getenv("ORBIT_RUNNER_CREDENTIAL_FILE")
	credBytes, err := os.ReadFile(credPath)
	if err != nil {
		return managedInstanceMarker{}, "", err
	}
	genBytes, err := os.ReadFile(filepath.Join(filepath.Dir(credPath), "generation"))
	if err != nil {
		return managedInstanceMarker{}, "", err
	}
	credential := strings.TrimSpace(string(credBytes))
	issuedFor := strings.TrimSpace(string(genBytes))
	if credential == "" {
		return managedInstanceMarker{}, "", errors.New("empty managed runner credential")
	}
	if issuedFor != generation {
		shown := issuedFor
		if shown == "" {
			shown = "?"
		}
		return managedInstanceMarker{}, "", fmt.Errorf(
			"the bootstrap credential was issued for generation %s, not this Pod's generation %s",
			shown, generation,
		)
	}
	genInt, err := strconv.Atoi(generation)
	if err != nil {
		return managedInstanceMarker{}, "", err
	}
	return managedInstanceMarker{
		Generation: genInt,
		PodUID:     podUID,
		RunnerID:   expected,
	}, credential, nil
}

// adoptManagedCredential checks that instance may run on this volume with credential and returns the writes that record
// both on it: the credential in the runner's config and the instance in its marker, each durably. Nothing is written
// until record runs.
func (b *containerBootstrap) adoptManagedCredential(instance managedInstanceMarker, credential string) (record func() error, err error) {
	_, orbit, workspace := b.paths()
	if pathExistsOrSymlink(filepath.Join(orbit, "registration-pending.json")) {
		return nil, errors.New("this volume holds an uncertain enrollment; reconcile it before a managed start")
	}
	markerPath := filepath.Join(orbit, "managed-instance.json")
	if pathExistsOrSymlink(markerPath) {
		previous, err := b.readJSON(markerPath)
		if err != nil {
			return nil, err
		}
		if prevID, _ := previous["runnerId"].(string); prevID != instance.RunnerID {
			return nil, errors.New("this volume belongs to another managed runner")
		}
		prevGen, okGen := jsonExactInt(previous["generation"])
		if !okGen || prevGen > instance.Generation {
			return nil, errors.New("a later generation of this runner has already run on this volume; this Pod is stale")
		}
		if prevGen == instance.Generation {
			if prevUID, _ := previous["podUid"].(string); prevUID != instance.PodUID {
				return nil, errors.New("another Pod of this generation has already run on this volume")
			}
		}
	}
	server, err := b.serverURL()
	if err != nil {
		return nil, err
	}
	configPath := filepath.Join(orbit, "config.json")
	var config map[string]any
	if pathExistsOrSymlink(configPath) {
		config, err = b.readJSON(configPath)
		if err != nil {
			return nil, err
		}
		cfgID, _ := config["runnerId"].(string)
		cfgSrv, _ := config["serverUrl"].(string)
		cfgWD, _ := config["workDir"].(string)
		if cfgID != instance.RunnerID || cfgSrv != server || !b.sameWorkdir(cfgWD) ||
			!jsonAutoInstallEnginesDisabled(config) {
			return nil, errors.New("retained config does not match this managed runner")
		}
	} else {
		name := strings.TrimSpace(b.getenv("ORBIT_RUNNER_NAME"))
		concurrencyStr := b.getenv("ORBIT_RUNNER_MAX_CONCURRENT")
		concurrency, err := strconv.Atoi(concurrencyStr)
		if name == "" || !isASCIIDigits(concurrencyStr) || err != nil || concurrency < 1 {
			return nil, errors.New("a managed runner needs its name and a positive max concurrency")
		}
		config = map[string]any{
			"serverUrl":          server,
			"runnerId":           instance.RunnerID,
			"name":               name,
			"labels":             []any{},
			"maxConcurrent":      concurrency,
			"workDir":            workspace,
			"autoInstallEngines": false,
		}
	}
	return func() error {
		if curTok, _ := config["runnerToken"].(string); curTok != credential {
			config["runnerToken"] = credential
			if err := b.durableJSON(configPath, config); err != nil {
				return err
			}
		}
		return b.durableJSON(markerPath, instance)
	}, nil
}

func containerClaudeSlug(path string) string {
	return containerNonAlnumPattern.ReplaceAllString(path, "-")
}

func (b *containerBootstrap) earlierHome() (string, error) {
	home := filepath.Join(b.root, "home")
	orbit := filepath.Join(home, ".orbit")
	config := filepath.Join(orbit, "config.json")
	if !isRealDir(home) || !isRealDir(orbit) || !isRealRegularFile(config) {
		return "", nil
	}
	cfg, err := b.readJSON(config)
	if err != nil {
		return "", err
	}
	workDir, _ := cfg["workDir"].(string)
	if strings.HasPrefix(workDir, containerEarlierHome+"/") {
		return home, nil
	}
	return "", nil
}

func (b *containerBootstrap) freshHomeBeside() ([]string, bool) {
	entries, err := os.ReadDir(b.root)
	if err != nil {
		return nil, false
	}
	orbitDir := filepath.Join(b.root, ".orbit")
	var found []string
	for _, entry := range entries {
		name := entry.Name()
		if name == "home" || name == "lost+found" || strings.HasPrefix(name, containerEmptyHome) {
			continue
		}
		if name != ".orbit" && name != ".codex" && name != ".claude" && name != "orbit-repos" {
			return nil, false
		}
		full := filepath.Join(b.root, name)
		if !isRealDir(full) {
			return nil, false
		}
		if !treeHasOnlyBootstrapFiles(full, orbitDir) {
			return nil, false
		}
		found = append(found, full)
	}
	return found, true
}

func treeHasOnlyBootstrapFiles(dir, orbitDir string) bool {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return false
	}
	isOrbitRoot := dir == orbitDir
	for _, entry := range entries {
		name := entry.Name()
		child := filepath.Join(dir, name)
		info, err := os.Lstat(child)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return false
		}
		if info.IsDir() {
			if !treeHasOnlyBootstrapFiles(child, orbitDir) {
				return false
			}
			continue
		}
		if !isOrbitRoot || (!containerBootstrapFiles[name] && !strings.HasPrefix(name, ".container-")) {
			return false
		}
	}
	return true
}

func containerFirstFile(path string) string {
	info, err := os.Lstat(path)
	if err != nil || info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return path
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		return path
	}
	var dirs []string
	for _, entry := range entries {
		child := filepath.Join(path, entry.Name())
		cinfo, err := os.Lstat(child)
		if err != nil || cinfo.Mode()&os.ModeSymlink != 0 || !cinfo.IsDir() {
			return child
		}
		dirs = append(dirs, child)
	}
	for _, d := range dirs {
		if found := containerFirstFile(d); found != "" {
			return found
		}
	}
	return ""
}

func (b *containerBootstrap) rootHomeUse() string {
	for _, pattern := range containerSignInPatterns {
		matches, _ := filepath.Glob(filepath.Join(b.root, pattern))
		if len(matches) > 0 {
			return fmt.Sprintf("a sign-in at %s", matches[0])
		}
	}
	entries, err := os.ReadDir(b.root)
	if err == nil {
		for _, entry := range entries {
			name := entry.Name()
			if name == "home" || name == "lost+found" || strings.HasPrefix(name, ".") {
				continue
			}
			if found := containerFirstFile(filepath.Join(b.root, name)); found != "" {
				return fmt.Sprintf("a workspace file at %s", found)
			}
		}
	}
	worktrees := filepath.Join(b.root, ".orbit", "worktrees")
	if pathExistsOrSymlink(worktrees) {
		if found := containerFirstFile(worktrees); found != "" {
			return fmt.Sprintf("a workspace file at %s", found)
		}
	}
	return ""
}

func sortEntriesOrbitLast(entries []os.DirEntry) {
	sort.Slice(entries, func(i, j int) bool {
		a, b := entries[i].Name(), entries[j].Name()
		aOrbit, bOrbit := a == ".orbit", b == ".orbit"
		if aOrbit != bOrbit {
			return !aOrbit
		}
		return a < b
	})
}

func (b *containerBootstrap) setAsideRootHome(aside string) error {
	entries, err := os.ReadDir(b.root)
	if err != nil {
		return err
	}
	sortEntriesOrbitLast(entries)
	for _, entry := range entries {
		name := entry.Name()
		if name == "home" || name == "lost+found" || name == containerSettingAside ||
			strings.HasPrefix(name, containerEmptyHome) {
			continue
		}
		target := filepath.Join(aside, name)
		if pathExistsOrSymlink(target) {
			return fmt.Errorf(
				"%s is in the way of the root home's %s; move it to finish setting the root home aside in %s",
				target, name, aside,
			)
		}
		if err := b.rename(filepath.Join(b.root, name), target); err != nil {
			return err
		}
		if err := fsyncDirectory(b.root); err != nil {
			return err
		}
		if err := fsyncDirectory(aside); err != nil {
			return err
		}
	}
	named := filepath.Join(b.root, containerEmptyHome+b.now().UTC().Format("20060102T150405Z"))
	if pathExistsOrSymlink(named) {
		return fmt.Errorf("%s is in the way of the root home set aside in %s", named, aside)
	}
	if err := b.rename(aside, named); err != nil {
		return err
	}
	if err := fsyncDirectory(b.root); err != nil {
		return err
	}
	fmt.Fprintf(
		b.stderr,
		"orbit-container: the unused home at the volume root is set aside in %s; the earlier image's home takes its place\n",
		named,
	)
	return nil
}

func (b *containerBootstrap) moveEarlierHome() (int, error) {
	moving := filepath.Join(b.root, containerMovingHome)
	aside := filepath.Join(b.root, containerSettingAside)
	lockFd := -1
	closeLock := func() {
		if lockFd >= 0 {
			_ = unix.Close(lockFd)
			lockFd = -1
		}
	}

	if !pathExistsOrSymlink(moving) {
		home, err := b.earlierHome()
		if err != nil || home == "" {
			return -1, err
		}
		if err := b.privatePath(home, true, false); err != nil {
			return -1, err
		}
		homeOrbit := filepath.Join(home, ".orbit")
		if err := b.privatePath(homeOrbit, true, false); err != nil {
			return -1, err
		}
		lockFd, err = b.lockVolume(homeOrbit)
		if err != nil {
			return -1, err
		}
		settingAside := pathExistsOrSymlink(aside)
		var fresh []string
		isFresh := settingAside
		if !settingAside {
			fresh, isFresh = b.freshHomeBeside()
		}
		if !isFresh {
			if use := b.rootHomeUse(); use != "" {
				fmt.Fprintf(
					b.stderr,
					"orbit-container: this volume holds an earlier image's home in %s and a home this image has run in (%s); it starts on the second and leaves the first as it is\n",
					home, use,
				)
				closeLock()
				return -1, nil
			}
		}
		rootOrbit := filepath.Join(b.root, ".orbit")
		if pathExistsOrSymlink(filepath.Join(rootOrbit, "container.lock")) {
			rootLock, err := b.lockVolume(rootOrbit)
			if err != nil {
				closeLock()
				return -1, err
			}
			_ = unix.Close(rootLock) // Nothing runs on the folders about to go.
		}
		if !isFresh {
			if err := os.Mkdir(aside, 0o700); err != nil {
				closeLock()
				return -1, err
			}
			if err := fsyncDirectory(b.root); err != nil {
				closeLock()
				return -1, err
			}
			settingAside = true
		}
		if settingAside {
			if err := b.privatePath(aside, true, false); err != nil {
				closeLock()
				return -1, err
			}
			if err := b.setAsideRootHome(aside); err != nil {
				closeLock()
				return -1, err
			}
		}
		for _, p := range fresh {
			if err := os.RemoveAll(p); err != nil {
				closeLock()
				return -1, err
			}
		}
		if err := fsyncDirectory(b.root); err != nil {
			closeLock()
			return -1, err
		}
		if err := b.rename(home, moving); err != nil {
			closeLock()
			return -1, err
		}
		if err := fsyncDirectory(b.root); err != nil {
			closeLock()
			return -1, err
		}
	} else {
		if err := b.privatePath(moving, true, false); err != nil {
			return -1, err
		}
		lockDir := ""
		if movingOrbit := filepath.Join(moving, ".orbit"); isRealDir(movingOrbit) {
			lockDir = movingOrbit
		}
		var err error
		lockFd, err = b.lockVolume(lockDir)
		if err != nil {
			return -1, err
		}
	}

	entries, err := os.ReadDir(moving)
	if err != nil {
		closeLock()
		return -1, err
	}
	sortEntriesOrbitLast(entries)
	for _, entry := range entries {
		name := entry.Name()
		target := filepath.Join(b.root, name)
		if pathExistsOrSymlink(target) {
			closeLock()
			return -1, fmt.Errorf(
				"%s is in the way of the earlier home's %s; move it to finish moving %s to the volume root",
				target, name, moving,
			)
		}
		if err := b.rename(filepath.Join(moving, name), target); err != nil {
			closeLock()
			return -1, err
		}
		if err := fsyncDirectory(b.root); err != nil {
			closeLock()
			return -1, err
		}
		if err := fsyncDirectory(moving); err != nil {
			closeLock()
			return -1, err
		}
	}
	if err := b.rewriteEarlierPaths(); err != nil {
		closeLock()
		return -1, err
	}
	if err := os.Remove(moving); err != nil {
		closeLock()
		return -1, err
	}
	if err := fsyncDirectory(b.root); err != nil {
		closeLock()
		return -1, err
	}
	return lockFd, nil
}

func (b *containerBootstrap) rewriteEarlierPaths() error {
	_, orbit, _ := b.paths()
	for _, name := range []string{"config.json", "container-identity.json"} {
		path := filepath.Join(orbit, name)
		if !pathExistsOrSymlink(path) {
			continue
		}
		value, err := b.readJSON(path)
		if err != nil {
			return err
		}
		if workDir, ok := value["workDir"].(string); ok && strings.HasPrefix(workDir, containerEarlierHome+"/") {
			value["workDir"] = b.root + workDir[len(containerEarlierHome):]
			if err := b.durableJSON(path, value); err != nil {
				return err
			}
		}
	}
	projects := filepath.Join(b.root, ".claude", "projects")
	if isRealDir(projects) {
		earlier := containerClaudeSlug(containerEarlierHome)
		today := containerClaudeSlug(b.root)
		entries, err := os.ReadDir(projects)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			name := entry.Name()
			if name == earlier || strings.HasPrefix(name, earlier+"-") {
				target := filepath.Join(projects, today+name[len(earlier):])
				if !pathExistsOrSymlink(target) {
					if err := b.rename(filepath.Join(projects, name), target); err != nil {
						return err
					}
				}
			}
		}
		if err := fsyncDirectory(projects); err != nil {
			return err
		}
	}
	return nil
}

func (b *containerBootstrap) retireLegacyWorkdir() error {
	_, orbit, workspace := b.paths()
	oldDefault, repos := b.legacyWorkdirs()
	for _, name := range []string{"config.json", "container-identity.json"} {
		path := filepath.Join(orbit, name)
		if !pathExistsOrSymlink(path) {
			continue
		}
		value, err := b.readJSON(path)
		if err != nil {
			return err
		}
		if wd, ok := value["workDir"].(string); ok && (wd == oldDefault || wd == repos) {
			value["workDir"] = workspace
			if err := b.durableJSON(path, value); err != nil {
				return err
			}
		}
	}
	if isRealDir(oldDefault) {
		nonEmpty, err := dirHasEntries(oldDefault)
		if err != nil {
			return err
		}
		if !nonEmpty {
			if err := os.Remove(oldDefault); err != nil {
				return err
			}
			if err := fsyncDirectory(repos); err != nil {
				return err
			}
		}
	}
	return nil
}

func (b *containerBootstrap) check() error {
	if err := b.prepare(false); err != nil {
		return err
	}
	identity, err := b.loadIdentity()
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(identity)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(b.stdout, string(encoded))
	return err
}

func (b *containerBootstrap) run() error {
	if err := b.requireMount(); err != nil {
		return err
	}
	if b.geteuid() != b.uid {
		return errors.New("init-volume requires root; run/check require UID 10001")
	}
	unix.Umask(0o077)
	// Each step says how long it took (logStartupStep), so that a slow wake's log shows which of them its time went to.
	stepBegan := time.Now()
	lockFd, err := b.moveEarlierHome()
	if err != nil {
		return err
	}
	defer func() {
		if lockFd >= 0 {
			_ = unix.Close(lockFd)
		}
	}()
	if err := b.prepare(false); err != nil {
		return err
	}
	if err := b.verifyTmp(); err != nil {
		return err
	}
	if lockFd < 0 {
		lockFd, err = b.lockVolume("")
		if err != nil {
			return err
		}
	}
	if err := b.retireLegacyWorkdir(); err != nil {
		return err
	}
	logStartupStep("checking the volume's layout and locking it", stepBegan)
	_, orbit, _ := b.paths()
	configPath := filepath.Join(orbit, "config.json")
	var instance *managedInstanceMarker
	if b.getenv("ORBIT_RUNNER_CREDENTIAL_FILE") != "" {
		stepBegan = time.Now()
		inst, cred, err := b.managedInstance()
		if err != nil {
			return err
		}
		retained := pathExistsOrSymlink(configPath)
		record, err := b.adoptManagedCredential(inst, cred)
		if err != nil {
			return err
		}
		if retained {
			// A wake: the volume's config already names this runner, and only its credential and the instance marker
			// change. Their durable writes took 2.4 s of a 3.1 s start on a volume with 200 ms writes (dm-delay,
			// 2026-12-17); the runner does them beside its link and its first heartbeat, and before anything else uses
			// the volume (managedStartRecord).
			managedStartRecord.token, managedStartRecord.write = cred, record
			logStartupStep("checking the managed runner credential", stepBegan)
		} else {
			// A first start: the identity checks below read the config these write.
			if err := record(); err != nil {
				return err
			}
			logStartupStep("adopting the managed runner credential", stepBegan)
		}
		instance = &inst
	} else if !pathExistsOrSymlink(configPath) {
		if err := b.register(); err != nil {
			return err
		}
	}
	stepBegan = time.Now()
	identity, err := b.loadIdentity()
	if err != nil {
		return err
	}
	markerPath := filepath.Join(orbit, "container-identity.json")
	if !pathExistsOrSymlink(markerPath) {
		if err := b.durableJSON(markerPath, identity); err != nil {
			return err
		}
	}
	pendingPath := filepath.Join(orbit, "registration-pending.json")
	if pathExistsOrSymlink(pendingPath) {
		if err := os.Remove(pendingPath); err != nil {
			return err
		}
	}
	logStartupStep("checking the volume's runner identity", stepBegan)
	env := b.cleanEnv()
	if instance != nil {
		env[envManagedRunnerGeneration] = strconv.Itoa(instance.Generation)
		env[envManagedRunnerPodUID] = instance.PodUID
	}
	return b.handoff(env)
}

// defaultHandoff applies the scrubbed environment to the current process and hands off directly
// into `orbit run` (cmdRun) in-process, keeping container.lock exclusively held (with O_CLOEXEC so
// child engine processes do not inherit it) with zero second-exec overhead.
func (b *containerBootstrap) defaultHandoff(env map[string]string) error {
	os.Clearenv()
	for _, entry := range envMapToSlice(env) {
		k, v, ok := strings.Cut(entry, "=")
		if ok {
			_ = os.Setenv(k, v)
		}
	}
	os.Args = []string{b.orbitBin, "run"}
	cmdRun()
	return nil
}
