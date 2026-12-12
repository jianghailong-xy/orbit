package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// autoSandbox wraps commands in an OS filesystem sandbox (bwrap on Linux,
// sandbox-exec on macOS). Construct it in the runner before handing any command
// to untrusted code; Auto policy and escape grants opt in separately.
type autoSandbox struct {
	binary   string
	platform string
	roots    []string
	sealed   []string
	hidden   []string
	locked   []string
	reopened []string
}

func detectAutoSandbox(ctx context.Context, job *ClaimedSession, workspace string) (*autoSandbox, string) {
	name := ""
	switch runtime.GOOS {
	case "linux":
		name = "bwrap"
	case "darwin":
		name = "sandbox-exec"
	default:
		return nil, "Auto sandbox is unsupported on " + runtime.GOOS
	}
	binary, err := exec.LookPath(name)
	if err != nil {
		return nil, "Auto sandbox binary is unavailable: " + err.Error()
	}
	roots := []string{workspace, "/tmp", os.TempDir(), runnerCacheRoot()}
	if job != nil && job.SessionID != "" {
		uploads := uploadsDir(job.SessionID)
		if filepath.Dir(uploads) != uploadsRootDir() {
			return nil, "Invalid session uploads directory"
		}
		if err := ensurePrivateDir(uploads); err != nil {
			return nil, "Auto sandbox uploads directory is unavailable: " + err.Error()
		}
		roots = append(roots, uploads)
	}
	if driveMounted() {
		// The parent, never the resolved drive/: a bind of the mount itself would keep it after a remount (§7.2).
		roots = append(roots, driveParentPath)
	}
	if job != nil && job.WT != nil && job.WT.RepoDir != "" {
		roots = append(roots, filepath.Join(job.WT.RepoDir, ".git"))
	}
	sandbox := &autoSandbox{binary: binary, platform: runtime.GOOS}
	seen := map[string]bool{}
	for _, root := range roots {
		if root == "" {
			return nil, "Auto sandbox writable root is empty"
		}
		root, err = filepath.Abs(root)
		if err == nil {
			root, err = filepath.EvalSymlinks(root)
		}
		if err != nil {
			return nil, "Auto sandbox writable root is unavailable: " + err.Error()
		}
		// A working directory in the drive is granted through the mount's parent, never by a bind of the mount it
		// resolves to: that bind would keep the dead mount after a remount (§7.2; drive_chat_cwd.go, S7b).
		if driveMounted() && (root == driveMountPath || strings.HasPrefix(root, driveMountPath+string(filepath.Separator))) {
			root = driveParentPath
		}
		if root == string(filepath.Separator) {
			return nil, "Auto sandbox cannot grant writes to the filesystem root"
		}
		if !seen[root] {
			sandbox.roots = append(sandbox.roots, root)
			seen[root] = true
		}
	}
	trialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	trial := exec.CommandContext(trialCtx, "/bin/sh", "-c", "exit 0")
	trial.Dir = workspace
	sandbox.wrap(trial)
	if output, err := trial.CombinedOutput(); err != nil {
		return nil, fmt.Sprintf("Auto sandbox trial failed: %v: %s", err, strings.TrimSpace(string(output)))
	}
	return sandbox, ""
}

// wrap preserves the command's environment, working directory, streams, context,
// and ExtraFiles (Cursor's snapshot, status, and command plumbing). Never fall
// back to an unsandboxed command when the sandbox process fails.
func (s *autoSandbox) wrap(cmd *exec.Cmd) {
	s.wrapWithGrant(cmd, false)
}

// wrapWithGrant wraps cmd in the OS sandbox. When outsideWrites is true (after
// consuming a one-shot owner escape grant), writes outside the workspace roots
// are permitted while sealed and hidden directories (such as control sockets
// and PI_CODING_AGENT_DIR) remain protected.
func (s *autoSandbox) wrapWithGrant(cmd *exec.Cmd, outsideWrites bool) {
	var args []string
	if s.platform == "linux" {
		// Like dshSandboxCacheRootPlugin, add writable binds beside the read-only root.
		// Keep the host network namespace: network access is an owner decision.
		rootBind := "--ro-bind"
		if outsideWrites {
			rootBind = "--bind"
		}
		args = []string{"--die-with-parent", "--new-session", "--unshare-user", "--unshare-pid", "--unshare-ipc", "--unshare-uts", rootBind, "/", "/", "--dev", "/dev", "--proc", "/proc"}
		for _, root := range s.roots {
			args = append(args, "--bind", root, root)
		}
		for _, path := range s.locked {
			args = append(args, "--ro-bind", path, path)
		}
		for _, path := range s.reopened {
			args = append(args, "--bind", path, path)
		}
		for _, path := range s.sealed {
			args = append(args, "--ro-bind", path, path)
		}
		for _, path := range s.hidden {
			args = append(args, "--tmpfs", path, "--remount-ro", path)
		}
		// bwrap inherits the descriptors supplied through cmd.ExtraFiles.
	} else {
		profile := "(version 1)\n(allow default)\n(deny file-write*)\n"
		if outsideWrites {
			profile += "(allow file-write*)\n"
		}
		for _, root := range s.roots {
			profile += "(allow file-write* (subpath " + strconv.Quote(root) + "))\n"
		}
		for _, path := range s.hidden {
			profile += "(deny file-read* (subpath " + strconv.Quote(path) + "))\n"
		}
		for _, path := range append(append([]string{}, s.sealed...), s.hidden...) {
			profile += "(deny file-write* (subpath " + strconv.Quote(path) + "))\n"
			// Denying a subtree does not stop renaming its writable ancestors.
			// Protect the directory entries too, while leaving sibling roots writable.
			for parent := filepath.Dir(path); parent != "/"; parent = filepath.Dir(parent) {
				profile += "(deny file-write* (literal " + strconv.Quote(parent) + "))\n"
			}
		}
		profile += "(allow file-write* (literal \"/dev/null\") (literal \"/dev/zero\") (literal \"/dev/tty\"))\n"
		args = []string{"-p", profile}
	}
	args = append(args, "--", cmd.Path)
	args = append(args, cmd.Args[1:]...)
	cmd.Path = s.binary
	cmd.Args = append([]string{s.binary}, args...)
}

type autoShellConfig struct {
	Binary, Platform, Socket, Helper string
	Roots, Sealed, Hidden            []string
	Locked, Reopened                 []string
}

func (c autoShellConfig) sandbox() *autoSandbox {
	return &autoSandbox{
		binary:   c.Binary,
		platform: c.Platform,
		roots:    c.Roots,
		sealed:   c.Sealed,
		hidden:   c.Hidden,
		locked:   c.Locked,
		reopened: c.Reopened,
	}
}

// autoLauncherOptions configures engine-specific directories sealed read-only or
// completely hidden by prepareAutoLauncher.
type autoLauncherOptions struct {
	// EngineDir is the engine install/CLI directory sealed read-only (optional).
	EngineDir string
	// ExtraSealed lists additional directories sealed read-only (e.g. gate extension dir).
	ExtraSealed []string
	// AgentDir is an engine private state directory (e.g. PI_CODING_AGENT_DIR) hidden from commands (optional).
	AgentDir string
	// ExtraHidden lists additional private directories hidden from commands.
	ExtraHidden []string
}

// prepareAutoLauncher records the trusted sandbox policy before starting the
// engine. dir/bin holds sandbox.json and dir/control holds the grant socket.
func prepareAutoLauncher(sandbox *autoSandbox, cwd, dir string, opts autoLauncherOptions) (configPath, helper string, err error) {
	helper, err = os.Executable()
	if err != nil {
		return "", "", err
	}
	helper, err = filepath.EvalSymlinks(helper)
	if err != nil {
		return "", "", err
	}
	control := filepath.Join(dir, "control")
	if err = ensurePrivateDir(control); err != nil {
		return "", "", err
	}
	bin := filepath.Join(dir, "bin")
	if err = ensurePrivateDir(bin); err != nil {
		return "", "", err
	}
	configPath = filepath.Join(bin, "sandbox.json")
	workspace, err := filepath.EvalSymlinks(cwd)
	if err != nil {
		return "", "", err
	}

	rawSealed := []string{bin, filepath.Dir(helper)}
	if opts.EngineDir != "" {
		rawSealed = append(rawSealed, opts.EngineDir)
	}
	for _, p := range opts.ExtraSealed {
		if p != "" {
			rawSealed = append(rawSealed, p)
		}
	}
	rawHidden := []string{control}
	if opts.AgentDir != "" {
		rawHidden = append(rawHidden, opts.AgentDir)
	}
	for _, p := range opts.ExtraHidden {
		if p != "" {
			rawHidden = append(rawHidden, p)
		}
	}

	// Seal the topmost directory below a writable root too: otherwise a command
	// could rename a writable ancestor and replace the protected launch files.
	sealed := make([]string, 0, len(rawSealed))
	for _, path := range rawSealed {
		resolved, err := sandbox.protectDirectory(workspace, path)
		if err != nil {
			return "", "", err
		}
		if !slices.Contains(sealed, resolved) {
			sealed = append(sealed, resolved)
		}
	}
	hidden := make([]string, 0, len(rawHidden))
	for _, path := range rawHidden {
		resolved, err := sandbox.protectDirectory(workspace, path)
		if err != nil {
			return "", "", err
		}
		if !slices.Contains(hidden, resolved) {
			hidden = append(hidden, resolved)
		}
	}
	sandbox.sealed = sealed
	sandbox.hidden = hidden

	config := autoShellConfig{
		Binary:   sandbox.binary,
		Platform: sandbox.platform,
		Roots:    sandbox.roots,
		Sealed:   sandbox.sealed,
		Hidden:   sandbox.hidden,
		Locked:   sandbox.locked,
		Reopened: sandbox.reopened,
		Socket:   filepath.Join(control, "grants.sock"),
		Helper:   helper,
	}
	data, err := json.Marshal(config)
	if err != nil {
		return "", "", err
	}
	if err = writeFileAtomically(configPath, data, 0600); err != nil {
		return "", "", err
	}
	return configPath, helper, nil
}

func (s *autoSandbox) protectDirectory(workspace, path string) (string, error) {
	if !filepath.IsAbs(path) {
		return "", fmt.Errorf("Auto sandbox protection requires an absolute path: %s", path)
	}
	path, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	if within(workspace, path) || within(path, workspace) {
		return "", fmt.Errorf("Auto sandbox launch files must be outside the workspace")
	}
	locked := path
	for _, root := range s.roots {
		if root != locked && within(root, locked) {
			rel, _ := filepath.Rel(root, locked)
			first, _, _ := strings.Cut(rel, string(filepath.Separator))
			locked = filepath.Join(root, first)
		}
	}
	if !slices.Contains(s.locked, locked) {
		s.locked = append(s.locked, locked)
	}
	for _, root := range s.roots {
		if root != locked && within(locked, root) && !slices.Contains(s.reopened, root) {
			s.reopened = append(s.reopened, root)
		}
	}
	return path, nil
}

const autoBashCommand = "internal-auto-bash"

// autoBashArgs builds the direct argv invocation for engines (such as PI's
// BashOperations hook) that run commands through the shared Auto sandbox and
// escape grant broker without Cursor's FD-5 $SHELL loader.
func autoBashArgs(configPath, conversation, command string) []string {
	return []string{autoBashCommand, configPath, conversation, command}
}

// PI's BashOperations spawns this helper directly with its scrubbed environment
// and cwd. Its pinned engine process (cliPID and cliStart) must be the direct
// parent. A consumed escape grant expands writable roots while retaining all
// sealed and hidden directory masks.
func init() {
	if len(os.Args) > 1 && os.Args[1] == autoBashCommand {
		if len(os.Args) != 5 {
			os.Exit(126)
		}
		os.Exit(runAutoBash(os.Args[2], os.Args[3], os.Args[4]))
	}
}

func runAutoBash(configPath, conversation, command string) int {
	var config autoShellConfig
	data, err := os.ReadFile(configPath)
	if err != nil || json.Unmarshal(data, &config) != nil || config.Platform != runtime.GOOS || !filepath.IsAbs(config.Binary) {
		return 126
	}
	cwd, err := os.Getwd()
	if err != nil {
		return 126
	}
	if resolved, err := filepath.EvalSymlinks(cwd); err == nil {
		cwd = resolved
	}
	allowed := autoEscapeAllowed(config.Socket, autoGrantKey{conversation, cwd, command})
	cmd := exec.Command(autoBash(), "--noprofile", "--norc", "-c", command)
	cmd.Env = autoFreshShellEnv()
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	config.sandbox().wrapWithGrant(cmd, allowed)
	return autoShellExit(cmd.Run())
}

func autoBash() string {
	if runtime.GOOS == "windows" {
		return agentBash()
	}
	if info, err := os.Stat("/bin/bash"); err == nil && !info.IsDir() {
		return "/bin/bash"
	}
	if path, ok := lookPathIn("bash", serviceLoginPath()); ok {
		return path
	}
	return "/bin/bash"
}

// autoFreshShellEnv strips shell startup hooks and inherited function exports so
// an executed command cannot be hijacked by previously planted shell state.
func autoFreshShellEnv() []string {
	env := []string{}
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		if key == "BASH_ENV" || key == "ENV" || key == "SHELLOPTS" || key == "BASHOPTS" || strings.HasPrefix(key, "BASH_FUNC_") || strings.HasPrefix(key, "__CURSOR_") {
			continue
		}
		env = append(env, entry)
	}
	return env
}

func autoShellExit(err error) int {
	if err == nil {
		return 0
	}
	if exit, ok := err.(*exec.ExitError); ok {
		if code := exit.ExitCode(); code >= 0 {
			return code
		}
		if status, ok := exit.Sys().(syscall.WaitStatus); ok && status.Signaled() {
			return 128 + int(status.Signal())
		}
	}
	return 126
}
