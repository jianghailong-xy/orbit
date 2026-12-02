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
	"strings"
	"time"
)

const (
	dshInstallDescription = "npm ci --prefix <Orbit-managed staging directory> --no-audit --no-fund (@deepseek-ai/dsh@" + dshSupportedVersion + "), " +
		"after fetching Node " + dshNodeVersion + " from nodejs.org when the runner's service PATH has no Node 26"
)

// The P0 lock includes native optional dependencies and package integrity. Installing
// from it freezes the whole tested composition, including its transitive dependencies.
//
//go:embed dsh-install/package.json
var dshPackageJSON []byte

//go:embed dsh-install/package-lock.json
var dshPackageLock []byte

// Tests replace only tool discovery, so no installed CLI or updater on their host
// can turn a unit test into an installation or a provider request.
var dshServicePath = serviceLoginPath
var dshCLIVersionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$`)
var dshNodeVersionPattern = regexp.MustCompile(`^v26\.[0-9]+\.[0-9]+$`)

func dshVersionDir() string {
	return filepath.Join(engineStore(), "engines", providerDsh, dshSupportedVersion)
}

func dshVersionCompatible(version string) bool {
	return strings.TrimSpace(version) == dshSupportedVersion
}

func dshPlatformAdmission(goos, arch, nodeVersion string) error {
	if !dshPlatformSupported(goos, arch) {
		return fmt.Errorf("DSH_PLATFORM_UNSUPPORTED: DeepSeek Harness %s is supported only on Linux x64 and Windows x64; this runner is %s/%s", dshSupportedVersion, goos, arch)
	}
	if !dshNodeVersionPattern.MatchString(strings.TrimSpace(nodeVersion)) {
		return fmt.Errorf("DSH_NODE_UNSUPPORTED: DeepSeek Harness %s requires the P0 Node 26 baseline; the service Node version is incompatible", dshSupportedVersion)
	}
	return nil
}

// dshPlatformSupported is where DeepSeek Harness runs: Linux x64, measured by P0, and Windows x64, whose Node
// build Orbit fetches (dsh_node.go) and whose package lock carries the win32-x64 native modules.
func dshPlatformSupported(goos, arch string) bool {
	return arch == "amd64" && (goos == "linux" || goos == "windows")
}

// Probes never inherit a user's Harness configuration, credentials or project .env.
// HOME stays the user's real HOME; only DSH_HOME selects our disposable probe state. On Windows, where node's home
// is USERPROFILE, that is the user's too.
func dshProbeEnv(path, home string) []string {
	env := append(windowsProcessEnv(), "PATH="+path, "HOME="+userHome(), "DSH_HOME="+home, "DSH_TELEMETRY_DISABLED=1")
	if runtime.GOOS == "windows" {
		env = append(env, "USERPROFILE="+userHome())
		// Install scripts keep their caches there: koffi's fails without them ("Missing LOCALAPPDATA and APPDATA").
		for _, key := range []string{"APPDATA", "LOCALAPPDATA"} {
			if v := os.Getenv(key); v != "" {
				env = append(env, key+"="+v)
			}
		}
	}
	return env
}

// dshPlatform admits this runner and names the Node its dsh runs on (dshNode).
func dshPlatform() (string, error) {
	if !dshPlatformSupported(runtime.GOOS, runtime.GOARCH) {
		return "", dshPlatformAdmission(runtime.GOOS, runtime.GOARCH, "")
	}
	return dshNode()
}

func dshProbeVersion(node, path string) (string, error) {
	home, err := os.MkdirTemp("", "orbit-dsh-version-")
	if err != nil {
		return "", fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness could not create isolated version probe: %w", err)
	}
	defer os.RemoveAll(home)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	name, args := dshCommand(node, path, "--version")
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = home
	cmd.Env = dshProbeEnv(dshServicePath(), home)
	configureEngineCommandTree(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "", errors.New("DSH_INSTALL_FAILED: DeepSeek Harness version probe failed to start or exited unsuccessfully")
	}
	version := strings.TrimSpace(string(out))
	if !dshCLIVersionPattern.MatchString(version) {
		return "", errors.New("DSH_VERSION_INCOMPATIBLE: DeepSeek Harness version probe returned no valid CLI version")
	}
	return version, nil
}

func dshExecutableIn(dir string) (string, error) {
	info, err := os.Lstat(dir)
	if err == nil && info.Mode()&os.ModeSymlink != 0 {
		return "", errors.New("DSH_INSTALL_FAILED: published version directory cannot be a symlink")
	}
	path := filepath.Join(dir, "node_modules", ".bin", providerDsh)
	if runtime.GOOS == "windows" {
		// npm's .bin holds shims there, never a link: the entry point is the package's own bin script, which
		// dshCommand runs on node.
		path = filepath.Join(dir, "node_modules", "@deepseek-ai", "dsh", dshPackageBin)
	}
	stat, err := os.Stat(path)
	if err != nil {
		return "", fmt.Errorf("DSH_NOT_INSTALLED: DeepSeek Harness %s is not installed in Orbit's version directory: %w", dshSupportedVersion, err)
	}
	if stat.IsDir() || stat.Mode()&0o111 == 0 && runtime.GOOS != "windows" {
		return "", errors.New("DSH_INSTALL_FAILED: DeepSeek Harness installed entry point is not executable")
	}
	real, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness entry point cannot be resolved: %w", err)
	}
	abs, err := filepath.Abs(real)
	if err != nil {
		return "", fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness entry point cannot be resolved: %w", err)
	}
	root, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return "", fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness version directory cannot be resolved: %w", err)
	}
	root, err = filepath.Abs(root)
	if err != nil {
		return "", fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness version directory cannot be resolved: %w", err)
	}
	if !strings.HasPrefix(abs, root+string(os.PathSeparator)) {
		return "", errors.New("DSH_INSTALL_FAILED: DeepSeek Harness entry point escapes Orbit's immutable version directory")
	}
	return abs, nil
}

// Return an absolute, version-local entry point, never a user's global dsh or a
// mutable current link. Existing sessions keep this path for their whole lifetime.
func dshExecutablePath() (string, error) {
	_, path, err := dshRuntime()
	return path, err
}

// dshRuntime is dshExecutablePath's entry point together with the Node it runs on (dshNode),
// which whatever starts dsh passes to dshCommand.
func dshRuntime() (node, path string, err error) {
	node, err = dshPlatform()
	if err != nil {
		return "", "", err
	}
	path, err = dshExecutableIn(dshVersionDir())
	if err != nil {
		return "", "", err
	}
	version, err := dshProbeVersion(node, path)
	if err != nil {
		return "", "", err
	}
	if !dshVersionCompatible(version) {
		return "", "", fmt.Errorf("DSH_VERSION_INCOMPATIBLE: DeepSeek Harness version incompatible: supported version is exactly %s; repair Orbit's version directory", dshSupportedVersion)
	}
	return node, path, nil
}

// Caller holds engineInstall.mu, shared with every existing install/update path.
// Never rewrite a published version directory, even when its contents are broken.
func installDsh(ctx context.Context, proxyVars []envVar) (err error) {
	defer func() {
		if err != nil && !strings.HasPrefix(err.Error(), "DSH_") {
			err = fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness fixed-version install failed: %w", err)
		}
	}()
	node, err := dshPlatform()
	if errors.Is(err, errDshNodeMissing) {
		// Node 26 is this install's to provide (dsh_node.go).
		if err = installDshNode(ctx, proxyVars); err == nil {
			node, err = dshManagedNode()
		}
	}
	if err != nil {
		return err
	}
	target := dshVersionDir()
	if _, err := os.Stat(target); err == nil {
		_, err = dshExecutablePath()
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
	for name, data := range map[string][]byte{"package.json": dshPackageJSON, "package-lock.json": dshPackageLock} {
		if err := os.WriteFile(filepath.Join(stage, name), data, configFilePerm); err != nil {
			return err
		}
	}
	searchPath := dshServicePath()
	if node != "" {
		// npm, and every install script it runs, starts `node` by name: Orbit's copy comes first.
		searchPath = filepath.Dir(node) + string(os.PathListSeparator) + searchPath
	}
	npm, ok := lookPathIn("npm", searchPath)
	if !ok {
		return errors.New("DSH_INSTALL_FAILED: DeepSeek Harness install requires npm on the runner's service PATH")
	}
	npmArgs := []string{"ci", "--prefix", stage, "--cache", filepath.Join(parent, "npm-cache"), "--no-audit", "--no-fund"}
	if cli := dshNpmCLI(node, npm); cli != "" {
		// npm.cmd on Windows: run npm's own script on the node beside it rather than through cmd.exe.
		npm, npmArgs = node, append([]string{cli}, npmArgs...)
	}
	probeHome := filepath.Join(stage, ".dsh-install-home")
	if err := os.MkdirAll(probeHome, machineHomePerm); err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, npm, npmArgs...)
	cmd.Dir = stage
	cmd.Env = dshProbeEnv(searchPath, probeHome)
	for _, v := range proxyVars {
		cmd.Env = append(cmd.Env, v.K+"="+v.V)
	}
	configureEngineCommandTree(cmd)
	// npm output can include registry credentials; expose only the exit failure.
	if _, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("DSH_INSTALL_FAILED: DeepSeek Harness installing the fixed %s package failed (%s)", dshSupportedVersion, firstLine(err.Error()))
	}
	path, err := dshExecutableIn(stage)
	if err != nil {
		return err
	}
	version, err := dshProbeVersion(node, path)
	if err != nil {
		return err
	}
	if !dshVersionCompatible(version) {
		return fmt.Errorf("DSH_VERSION_INCOMPATIBLE: DeepSeek Harness version incompatible after install: supported version is exactly %s", dshSupportedVersion)
	}
	if err := os.RemoveAll(probeHome); err != nil {
		return err
	}
	return os.Rename(stage, target)
}

// dshPackageBin is @deepseek-ai/dsh's bin script, as its package.json names it (package-lock.json's bin.dsh).
const dshPackageBin = "lib/bin.js"

// dshNpmCLI is npm's own script for an npm on Windows, npm.cmd, when node is the Node beside it: the Node
// installer and zip both keep it at node_modules\npm\bin\npm-cli.js next to node.exe. "" elsewhere, and when it
// is not there, which leaves npm to be run as it is.
func dshNpmCLI(node, npm string) string {
	if runtime.GOOS != "windows" || node == "" || !strings.EqualFold(filepath.Ext(npm), ".cmd") ||
		!strings.EqualFold(filepath.Dir(npm), filepath.Dir(node)) {
		return ""
	}
	cli := filepath.Join(filepath.Dir(node), "node_modules", "npm", "bin", "npm-cli.js")
	if info, err := os.Stat(cli); err != nil || !info.Mode().IsRegular() {
		return ""
	}
	return cli
}

// An older version stays on disk for its sessions and recovery. The updater only
// installs a new supported directory when this runner already has a dsh install.
func dshHasPublishedInstall() bool {
	entries, err := os.ReadDir(filepath.Dir(dshVersionDir()))
	if err != nil {
		return false
	}
	for _, entry := range entries {
		if entry.IsDir() && !strings.HasPrefix(entry.Name(), ".") {
			if _, err := dshExecutableIn(filepath.Join(filepath.Dir(dshVersionDir()), entry.Name())); err == nil {
				return true
			}
		}
	}
	return false
}

func ensureDsh(ctx context.Context, notify func(string)) string {
	engineInstall.mu.Lock()
	defer engineInstall.mu.Unlock()
	_, probeErr := dshExecutablePath()
	if probeErr == nil {
		return ""
	}
	// No Node 26 is the install's to fix too, with or without the CLI already in place.
	nodeMissing := errors.Is(probeErr, errDshNodeMissing)
	_, statErr := os.Stat(dshVersionDir())
	if !nodeMissing {
		if statErr == nil {
			return probeErr.Error()
		}
		if _, err := dshPlatform(); err != nil {
			return err.Error()
		}
	}
	if !engineInstall.allowed {
		if statErr == nil {
			return probeErr.Error()
		}
		return "DSH_NOT_INSTALLED: DeepSeek Harness " + dshSupportedVersion + " is not installed in Orbit's version directory; automatic engine installation is not authorized — install it from Orbit or run `orbit doctor` on this runner"
	}
	if notify != nil {
		notify("Installing DeepSeek Harness " + dshSupportedVersion + " with the frozen P0 package lock.")
	}
	cmdCtx, cancel := context.WithTimeout(ctx, engineInstallTimeout)
	defer cancel()
	if err := installDsh(cmdCtx, engineInstall.proxyVars); err != nil {
		return err.Error()
	}
	if notify != nil {
		notify("DeepSeek Harness installed. Continuing…")
	}
	return ""
}
