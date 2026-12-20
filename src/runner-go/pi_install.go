package main

import (
	"context"
	_ "embed"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// PI (@earendil-works/pi-coding-agent) is installed like DeepSeek Harness: Orbit's own npm ci of a frozen
// lock into an immutable version directory, run on a Node the runner chose (docs/pi-runtime-contract.md §1).
// The package needs Node >= 22.19.0 and no install scripts, so the install runs with --ignore-scripts.

const (
	piSupportedVersion = "1.9.1"
	piPackageName      = "@earendil-works/pi-coding-agent"
	// piPackageBin is the package's bin.pi, run on node (never through npm's .bin shim).
	piPackageBin         = "dist/bundle/cli.js"
	piInstallDescription = "npm ci --prefix <Orbit-managed staging directory> --ignore-scripts --no-audit --no-fund (" + piPackageName + "@" + piSupportedVersion + "), " +
		"after fetching Node " + dshNodeVersion + " from nodejs.org when the runner's service PATH has no Node 22.19 or later"
)

// The P0 lock (121 packages, no optional platform packages, no native builds).
//
//go:embed pi-install/package.json
var piPackageJSON []byte

//go:embed pi-install/package-lock.json
var piPackageLock []byte

// Tests replace only tool discovery, so no Node or npm on their host turns a unit test into an install.
var piServicePath = serviceLoginPath

var piNodeVersionPattern = regexp.MustCompile(`^v([0-9]+)\.([0-9]+)\.([0-9]+)$`)

var errPiNodeMissing = errors.New("PI_NOT_INSTALLED: Pi runs on Node 22.19 or later, which this runner's service PATH does not have, " +
	"and Orbit has not installed its own Node here yet; install Pi from Orbit, which fetches it, or run `orbit doctor` on this runner")

func piVersionDir() string {
	return filepath.Join(engineStore(), "engines", providerPi, piSupportedVersion)
}

// piNodeAdmitted is PI's engines.node range, >=22.19.0, read from `node --version`.
func piNodeAdmitted(version string) bool {
	m := piNodeVersionPattern.FindStringSubmatch(strings.TrimSpace(version))
	if m == nil {
		return false
	}
	major, _ := strconv.Atoi(m[1])
	minor, _ := strconv.Atoi(m[2])
	return major > 22 || major == 22 && minor >= 19
}

// piNode is the absolute node PI runs on: the service PATH's own when it is new enough, else Orbit's
// managed Node (the one DeepSeek Harness uses, dsh_node.go), which is never put on a session's PATH.
func piNode() (string, error) {
	if path, ok := lookPathIn("node", piServicePath()); ok {
		version, known := manifestEngineVersion("node", path)
		if !known {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			cmd := exec.CommandContext(ctx, path, "--version")
			cmd.Env = append(windowsProcessEnv(), "PATH="+piServicePath(), "HOME="+userHome())
			out, err := cmd.Output()
			cancel()
			if err == nil {
				version = string(out)
			}
		}
		if piNodeAdmitted(version) {
			if abs, err := filepath.Abs(path); err == nil {
				return abs, nil
			}
		}
	}
	if _, ok := dshNodeBuilds[runtime.GOOS+"/"+runtime.GOARCH]; !ok {
		return "", fmt.Errorf("PI_PLATFORM_UNSUPPORTED: Pi %s needs Node 22.19 or later on the runner's service PATH; Orbit has no Node build for %s/%s", piSupportedVersion, runtime.GOOS, runtime.GOARCH)
	}
	node, err := dshManagedNode()
	if errors.Is(err, errDshNodeMissing) {
		return "", errPiNodeMissing
	}
	return node, err
}

// piProbeEnv never lets a probe read a user's PI configuration: HOME and PI_CODING_AGENT_DIR are the probe's own.
func piProbeEnv(path, home string) []string {
	env := append(windowsProcessEnv(), "PATH="+path, "HOME="+home, "PI_CODING_AGENT_DIR="+filepath.Join(home, "agent"), "PI_OFFLINE=1")
	if runtime.GOOS == "windows" {
		env = append(env, "USERPROFILE="+home)
		for _, key := range []string{"APPDATA", "LOCALAPPDATA"} {
			if v := os.Getenv(key); v != "" {
				env = append(env, key+"="+v)
			}
		}
	}
	return env
}

func piProbeVersion(node, entry string) (string, error) {
	home, err := os.MkdirTemp("", "orbit-pi-version-")
	if err != nil {
		return "", fmt.Errorf("PI_INSTALL_FAILED: Pi could not create an isolated version probe: %w", err)
	}
	defer os.RemoveAll(home)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, entry, "--version")
	cmd.Dir = home
	cmd.Env = piProbeEnv(piServicePath(), home)
	configureEngineCommandTree(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "", errors.New("PI_INSTALL_FAILED: Pi version probe failed to start or exited unsuccessfully")
	}
	version := strings.TrimSpace(string(out))
	if !dshCLIVersionPattern.MatchString(version) {
		return "", errors.New("PI_VERSION_INCOMPATIBLE: Pi version probe returned no valid CLI version")
	}
	return version, nil
}

// piExecutableIn is the package's entry point inside dir: a regular file that resolves inside the
// version directory, which is a directory Orbit published rather than a link to one.
func piExecutableIn(dir string) (string, error) {
	info, err := os.Lstat(dir)
	if err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("PI_INSTALL_FAILED: published version directory cannot be a symlink")
	}
	path := filepath.Join(dir, "node_modules", filepath.FromSlash(piPackageName), filepath.FromSlash(piPackageBin))
	stat, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("PI_NOT_INSTALLED: Pi %s is not installed in Orbit's version directory: %w", piSupportedVersion, err)
	}
	if !stat.Mode().IsRegular() {
		return "", errors.New("PI_INSTALL_FAILED: Pi's installed entry point is not a file")
	}
	real, err := filepath.EvalSymlinks(path)
	if err == nil {
		real, err = filepath.Abs(real)
	}
	if err != nil {
		return "", fmt.Errorf("PI_INSTALL_FAILED: Pi's entry point cannot be resolved: %w", err)
	}
	root, err := filepath.EvalSymlinks(dir)
	if err == nil {
		root, err = filepath.Abs(root)
	}
	if err != nil {
		return "", fmt.Errorf("PI_INSTALL_FAILED: Pi's version directory cannot be resolved: %w", err)
	}
	if !strings.HasPrefix(real, root+string(os.PathSeparator)) {
		return "", errors.New("PI_INSTALL_FAILED: Pi's entry point escapes Orbit's immutable version directory")
	}
	return real, nil
}

// piRuntime is the node and entry point every PI process starts as (`<node> <entry> ...`), checked to
// answer exactly the pinned version. Existing sessions keep the paths they started with. A test replaces it.
var piRuntime = piInstalledRuntime

func piInstalledRuntime() (node, entry string, err error) {
	node, err = piNode()
	if err != nil {
		return "", "", err
	}
	entry, err = piExecutableIn(piVersionDir())
	if err != nil {
		return "", "", err
	}
	version, err := piProbeVersion(node, entry)
	if err != nil {
		return "", "", err
	}
	if version != piSupportedVersion {
		return "", "", fmt.Errorf("PI_VERSION_INCOMPATIBLE: Pi version incompatible: supported version is exactly %s; repair Orbit's version directory", piSupportedVersion)
	}
	return node, entry, nil
}

func piExecutablePath() (string, error) {
	_, entry, err := piRuntime()
	return entry, err
}

// installPi publishes the pinned version directory. The caller holds engineInstall.mu; a published
// directory is never rewritten, even when its contents are broken.
func installPi(ctx context.Context, proxyVars []envVar) (err error) {
	defer func() {
		if err != nil && !strings.HasPrefix(err.Error(), "PI_") {
			err = fmt.Errorf("PI_INSTALL_FAILED: Pi fixed-version install failed: %w", err)
		}
	}()
	node, err := piNode()
	if errors.Is(err, errPiNodeMissing) {
		if err = installDshNode(ctx, proxyVars); err == nil {
			node, err = dshManagedNode()
		}
	}
	if err != nil {
		return err
	}
	target := piVersionDir()
	if _, err := os.Stat(target); err == nil {
		_, _, err = piRuntime()
		return err
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	parent := filepath.Dir(target)
	if err := os.MkdirAll(parent, machineHomePerm); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(parent, ".install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	for name, data := range map[string][]byte{"package.json": piPackageJSON, "package-lock.json": piPackageLock} {
		if err := os.WriteFile(filepath.Join(stage, name), data, configFilePerm); err != nil {
			return err
		}
	}
	// npm starts `node` by name: the node PI runs on comes first.
	searchPath := filepath.Dir(node) + string(os.PathListSeparator) + piServicePath()
	npm, ok := lookPathIn("npm", searchPath)
	if !ok {
		return errors.New("PI_INSTALL_FAILED: Pi install requires npm on the runner's service PATH")
	}
	npmArgs := []string{"ci", "--prefix", stage, "--cache", filepath.Join(parent, "npm-cache"), "--ignore-scripts", "--no-audit", "--no-fund"}
	if cli := dshNpmCLI(node, npm); cli != "" {
		npm, npmArgs = node, append([]string{cli}, npmArgs...)
	}
	probeHome := filepath.Join(stage, ".pi-install-home")
	if err := os.MkdirAll(probeHome, machineHomePerm); err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, npm, npmArgs...)
	cmd.Dir = stage
	cmd.Env = piProbeEnv(searchPath, probeHome)
	for _, v := range proxyVars {
		cmd.Env = append(cmd.Env, v.K+"="+v.V)
	}
	configureEngineCommandTree(cmd)
	// npm output can include registry credentials; expose only the exit failure.
	if _, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("PI_INSTALL_FAILED: Pi installing the fixed %s package failed (%s)", piSupportedVersion, firstLine(err.Error()))
	}
	if err := os.RemoveAll(probeHome); err != nil {
		return err
	}
	entry, err := piExecutableIn(stage)
	if err != nil {
		return err
	}
	version, err := piProbeVersion(node, entry)
	if err != nil {
		return err
	}
	if version != piSupportedVersion {
		return fmt.Errorf("PI_VERSION_INCOMPATIBLE: Pi version incompatible after install: supported version is exactly %s", piSupportedVersion)
	}
	return os.Rename(stage, target)
}

// piHasPublishedInstall: the updater only installs a newly supported version where PI is installed already.
func piHasPublishedInstall() bool {
	parent := filepath.Dir(piVersionDir())
	entries, err := os.ReadDir(parent)
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
			if _, err := piExecutableIn(filepath.Join(parent, entry.Name())); err == nil {
				return true
			}
		}
	}
	return false
}

func ensurePi(ctx context.Context, notify func(string)) string {
	engineInstall.mu.Lock()
	defer engineInstall.mu.Unlock()
	_, _, probeErr := piRuntime()
	if probeErr == nil {
		return ""
	}
	nodeMissing := errors.Is(probeErr, errPiNodeMissing)
	_, statErr := os.Stat(piVersionDir())
	if !nodeMissing && (statErr == nil || strings.HasPrefix(probeErr.Error(), "PI_PLATFORM_UNSUPPORTED")) {
		return probeErr.Error()
	}
	if !engineInstall.allowed {
		if statErr == nil {
			return probeErr.Error()
		}
		return "PI_NOT_INSTALLED: Pi " + piSupportedVersion + " is not installed in Orbit's version directory; automatic engine installation is not authorized — install it from Orbit or run `orbit doctor` on this runner"
	}
	if notify != nil {
		notify("Installing Pi " + piSupportedVersion + " with the frozen package lock.")
	}
	cmdCtx, cancel := context.WithTimeout(ctx, engineInstallTimeout)
	defer cancel()
	if err := installPi(cmdCtx, engineInstall.proxyVars); err != nil {
		return err.Error()
	}
	if notify != nil {
		notify("Pi installed. Continuing…")
	}
	return ""
}

// checkPi is checkEngine's answer for PI: installed means Orbit's pinned version directory holds the entry
// point. Auth stays unknown: a session's key is Orbit's, and the runner's own ~/.pi/agent is PI's to resolve; what
// is reported of it is only that it holds no credential at all (piOwnKeyless).
func checkPi(h *engineHealth) {
	node, nodeErr := piNode()
	entry, err := piExecutableIn(piVersionDir())
	if err != nil {
		if nodeErr != nil && !errors.Is(nodeErr, errPiNodeMissing) {
			err = nodeErr
		}
		h.installError = err.Error()
		return
	}
	if nodeErr != nil {
		h.installError = nodeErr.Error()
		return
	}
	h.installed, h.path, h.onServicePath = true, entry, true
	h.version, err = piProbeVersion(node, entry)
	if err == nil && h.version != piSupportedVersion {
		err = fmt.Errorf("PI_VERSION_INCOMPATIBLE: Pi version incompatible: supported version is exactly %s", piSupportedVersion)
	}
	if err != nil {
		h.installError = err.Error()
		return
	}
	h.piNoKey = piOwnKeyless()
}
