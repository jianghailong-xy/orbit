package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

// An engine update that leaves the engine unable to start is repaired before it is reported.
//
// Live on orbit-ws01, 2026-12-02: `codex update` (which runs `npm install -g @openai/codex`) ran at
// 02:24:47Z. OpenAI had published @openai/codex 0.173.0, and moved `latest` to it, at 02:23:00Z, but
// the Linux binary it names as an optional dependency, @openai/codex@0.173.0-linux-x64, only at
// 02:25:17Z. npm treats an optional dependency it cannot fetch as one it may leave out, so it
// installed the launcher without the binary and exited 0, and `codex` answered every start with
// "Missing optional dependency @openai/codex-linux-x64". The runner said so in its log and left the
// machine like that until somebody reinstalled Codex by hand 70 minutes later. 2026-10-05's 0.160.1
// break was the same window (18:33:51Z and 18:35:04Z). Every npm engine that ships its binary as a
// per-platform optional dependency can do it: Codex, OpenCode (@opencode/cli), Claude Code installed
// from npm.
//
// So the update loop now repairs it, unattended, in the order that keeps the most: the version the
// update installed, reinstalled with --include=optional (the platform package may have landed
// seconds later, and an npm config omitting optional dependencies is overridden); then the version
// that was working before. Only when both leave the engine unable to start is the update reported
// as a failure, and then as a broken engine (EngineUpdateReport.Broken), which the machine page
// shows as a warning rather than as an update that will be retried.

// npmGlobalInstall is an engine installed with `npm install -g`.
type npmGlobalInstall struct {
	prefix  string // what `npm --prefix` names: /usr/local, or %APPDATA%\npm on Windows
	modules string // the node_modules npm installed it into under that prefix
	pkg     string // the package, @openai/codex
}

// npmModulesRef finds the package a path or an npm launcher names under node_modules: a scoped
// name (@openai/codex) or a plain one (opencode-ai), with either slash.
var npmModulesRef = regexp.MustCompile(`node_modules[\\/]+((?:@[^\\/"'\s]+[\\/]+)?[^\\/"'\s@][^\\/"'\s]*)`)

// npmGlobalInstallOf reports whether binPath, the command the runner execs for an engine, is an
// npm global install, and where.
//
// Off Windows npm links the command into <prefix>/bin, pointing into
// <prefix>/lib/node_modules/<pkg>. On Windows it writes launchers into the prefix itself
// (codex.cmd, codex.ps1), each naming "%dp0%\node_modules\<pkg>\…", so the launcher is read
// instead. Either way the package's own package.json has to be there and name the package: a
// pnpm or bun global, a standalone binary or a native installer is not npm's to repair.
func npmGlobalInstallOf(binPath string) (npmGlobalInstall, bool) {
	target := binPath
	if resolved, err := filepath.EvalSymlinks(binPath); err == nil {
		target = resolved
	}
	var inst npmGlobalInstall
	if m := npmModulesRef.FindStringSubmatchIndex(target); m != nil {
		inst.modules = target[:m[0]+len("node_modules")]
		inst.pkg = target[m[2]:m[3]]
	} else {
		head, err := readFileHead(binPath, 64<<10)
		if err != nil {
			return npmGlobalInstall{}, false
		}
		m := npmModulesRef.FindSubmatch(head)
		if m == nil {
			return npmGlobalInstall{}, false
		}
		inst.modules = filepath.Join(filepath.Dir(binPath), "node_modules")
		inst.pkg = string(m[1])
	}
	inst.pkg = strings.ReplaceAll(inst.pkg, `\`, "/")
	inst.prefix = filepath.Dir(inst.modules)
	if runtime.GOOS != "windows" {
		if filepath.Base(inst.prefix) != "lib" {
			return npmGlobalInstall{}, false
		}
		inst.prefix = filepath.Dir(inst.prefix)
	}
	if name, _ := inst.manifest(); name != inst.pkg {
		return npmGlobalInstall{}, false
	}
	return inst, true
}

// manifest is the installed package's name and version, from its own package.json — which npm
// writes even when the platform package beside it never arrived.
func (n npmGlobalInstall) manifest() (name, version string) {
	b, err := os.ReadFile(filepath.Join(n.modules, filepath.FromSlash(n.pkg), "package.json"))
	if err != nil {
		return "", ""
	}
	var m struct {
		Name    string `json:"name"`
		Version string `json:"version"`
	}
	if json.Unmarshal(b, &m) != nil {
		return "", ""
	}
	return m.Name, m.Version
}

func (n npmGlobalInstall) version() string {
	_, v := n.manifest()
	return v
}

// installArgs is the npm argv that installs one version of the package into this install's own
// prefix — not `npm prefix -g`, which need not be the copy on the service PATH — with its
// platform packages, whatever the machine's npm config says about optional dependencies.
// --prefer-online because the registry lets npm cache a package's version list for five minutes,
// and the list the update just cached is the one that did not have the platform package yet.
func (n npmGlobalInstall) installArgs(version string) []string {
	args := append([]string{"install", "-g", "--prefix", n.prefix, "--include=optional", "--prefer-online"}, openCodeNpmFlags(n.pkg)...)
	return append(args, n.pkg+"@"+version)
}

func (n npmGlobalInstall) installLine(version string) string {
	return "npm " + strings.Join(n.installArgs(version), " ")
}

// npmRelease is one version of an npm engine to reinstall.
type npmRelease struct {
	npmGlobalInstall
	at string
}

// repairNpmEngine reinstalls an npm engine that does not start, trying each release in turn until
// binPath starts again. It returns the version and the command line that repaired it ("" when none
// did) and one line per attempt that did not.
func repairNpmEngine(ctx context.Context, binPath, servicePath string, env []string, releases []npmRelease) (fixedAt, fixedWith string, tried []string) {
	npm, ok := lookPathIn("npm", servicePath)
	if !ok {
		return "", "", []string{"npm isn't on this runner's PATH"}
	}
	seen := map[npmRelease]bool{}
	for _, r := range releases {
		if r.at == "" || seen[r] {
			continue
		}
		seen[r] = true
		line := r.installLine(r.at)
		logln("engine-repair: running", line)
		err := runNpm(ctx, npm, r.installArgs(r.at), env)
		if engineRunnableAt(binPath) {
			return r.at, line, tried
		}
		result := "still does not start"
		if err != nil {
			result = firstLine(err.Error())
		}
		tried = append(tried, "`"+line+"`: "+result)
	}
	return "", "", tried
}

// runNpm runs npm with an argv rather than a command line, so no shell has to quote a prefix with
// spaces in it, under its own ceiling and as a tree it can stop.
func runNpm(ctx context.Context, npm string, args []string, env []string) error {
	ctx, cancel := context.WithTimeout(ctx, engineUpdateTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, npm, args...)
	cmd.Env = env
	configureEngineCommandTree(cmd)
	out := &engineOutput{}
	cmd.Stdout, cmd.Stderr = out, out
	if err := cmd.Run(); err != nil {
		return errors.New(updateErrDetail(err, out.bytes()))
	}
	return nil
}

// repairAfterUpdate settles an update that left spec's engine unable to start: detail says what
// the updater did, inst is the npm install found before it ran (ok false for any other kind of
// install), prev the package version that was working then. An npm engine is reinstalled at the
// version the update put in and then at prev; the record says which of the two it now runs, and
// only an engine neither could repair is recorded as broken.
func repairAfterUpdate(ctx context.Context, spec engineSpec, binPath, servicePath string, env []string,
	inst npmGlobalInstall, isNpm bool, prev, before, step, detail string, facts engineUpdateFacts,
) (EngineUpdateReport, string) {
	reinstall := spec.installCmd
	var tried []string
	if isNpm {
		// The pass budget may be what stopped the updater; the repair is owed regardless, and each of
		// its commands has a ceiling of its own. A runner shutting down still stops it.
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			ctx = context.WithoutCancel(ctx)
		}
		// What the update put in, read off the command again: OpenCode's step from 1 to 2 is another
		// package, @opencode/cli in place of opencode-ai.
		put := inst
		if now, ok := npmGlobalInstallOf(binPath); ok {
			put = now
		}
		target := put.version()
		var fixedAt, fixedWith string
		fixedAt, fixedWith, tried = repairNpmEngine(ctx, binPath, servicePath, env, []npmRelease{{put, target}, {inst, prev}})
		if fixedWith != "" {
			now := engineVersion(binPath)
			facts.installed = now
			said := detail + "; Orbit reinstalled it with `" + fixedWith + "`"
			if fixedAt == target && versionNumber(now) != versionNumber(before) {
				logln("engine-update:", spec.name, "repaired at", now, "with", fixedWith)
				rec := recordEngineUpdate(spec.bin, updateUpdated, step+said+", and it starts again.", facts)
				return rec, spec.name + " updated " + firstNonEmpty(shownVersion(before), "?") + " → " + shownVersion(now) +
					" (repaired with `" + fixedWith + "`)"
			}
			if fixedAt == target {
				// The version it was already on, repaired: nothing was updated, and nothing is broken.
				logln("engine-update:", spec.name, "repaired in place with", fixedWith)
				rec := recordEngineUpdate(spec.bin, updateChecked, step+said+", and it starts again.", facts)
				return rec, spec.name + " — repaired " + shownVersion(now) + " with `" + fixedWith + "`"
			}
			logln("engine-update:", spec.name, "rolled back to", fixedAt, "with", fixedWith)
			notTarget := ""
			if target != "" { // empty when the update took the package out and put none in
				notTarget = "reinstalling " + target + " did not make it start, so "
			}
			rec := recordEngineUpdate(spec.bin, updateFailed,
				step+detail+"; "+notTarget+"Orbit put "+fixedAt+" back with `"+fixedWith+
					"`. The next pass tries the update again.", facts)
			return rec, spec.name + " — update failed, rolled back to " + fixedAt + ": " + detail
		}
		reinstall = inst.installLine(firstNonEmpty(prev, target, "latest"))
	}
	msg := step + detail
	if len(tried) > 0 {
		msg += ". Orbit tried " + strings.Join(tried, "; then ")
	}
	msg += " — reinstall it with `" + reinstall + "`"
	logln("engine-update:", spec.name, "failed and left it broken:", msg)
	facts.broken = true
	rec := recordEngineUpdate(spec.bin, updateFailed, msg, facts)
	return rec, spec.name + " — update failed and " + spec.name + " does not run: " + detail
}

// readFileHead reads at most n bytes from the start of a file — enough of an npm launcher to find
// the script it runs, and never a whole binary.
func readFileHead(path string, n int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return io.ReadAll(io.LimitReader(f, n))
}
