package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
)

// DshLaunchInput is already-authorized dispatch data, never ambient provider credentials.
type DshLaunchInput struct {
	OrbitSessionID string
	ExecutionDir   string
	APIKey         string `json:"-"`
	BaseURL        string
	FileMode       string
}

// DshAgentOverlay is the agent configuration a session adds to the Harness defaults. A session
// launch always has one, a catalogue probe never: it is written beside the provider overlay and
// passed as a second --patch.
type DshAgentOverlay struct {
	// AppendSystemPrompt becomes one literal section after Harness's own system prompt. It is
	// never a template, a provider setting or a config key.
	AppendSystemPrompt string
	// Uploads is the session's uploads directory, a writable root of its shell sandbox beside the shared cache
	// root (dshSandboxCacheRootPlugin). Empty leaves the cache root alone.
	Uploads string
	// Drive is the drive's roots (the parent included), writable beside Uploads; empty when none is mounted.
	Drive []string
	// ConditionRun is a session, or a SubAgent, serving a run its schedule's condition started: Orbit's tool gate then
	// asks before every shell command, so that each reaches the approval door (condition_run.go).
	ConditionRun bool
}

func (i DshLaunchInput) String() string {
	return fmt.Sprintf("DeepSeek Harness input (session=%s, cwd=%s, policy=%s)", i.OrbitSessionID, i.ExecutionDir, i.FileMode)
}

func (i DshLaunchInput) GoString() string { return i.String() }

// Ordinary formatted diagnostics cannot accidentally print the launch environment.
func (s DshLaunchSpec) String() string {
	return fmt.Sprintf("DeepSeek Harness %s (cwd=%s, DSH_HOME=%s, config=%s)", s.Version, s.Cwd, s.DshHome, s.ConfigHash)
}

func (s DshLaunchSpec) GoString() string { return s.String() }

// The shared P0 launch type is also used by ACP; never serialize its credential environment.
func (s DshLaunchSpec) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]interface{}{
		"Executable": s.Executable, "Args": s.Args, "Cwd": s.Cwd,
		"DshHome": s.DshHome, "Version": s.Version, "ConfigHash": s.ConfigHash,
	})
}

var dshConfigMu sync.Mutex
var dshSessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]*$`)

// The key is the session's DeepSeek API key, the same one Claude Code and OpenCode sessions can run
// on (docs/provider-engine-contract.md §4.2): there is no key of Harness's own to configure.
const dshMissingKeyMessage = "DSH_CREDENTIAL_MISSING: DeepSeek Harness runs on a DeepSeek API key, and this session has none; connect one in Orbit (runner and workspace .env credentials are not used)"

// PrepareDshSessionLaunch uses the same Agent.Env populated by encrypted provider dispatch.
func PrepareDshSessionLaunch(ctx context.Context, job *ClaimedSession, executionDir, fileMode string) (DshLaunchSpec, error) {
	spec, err := prepareDshLaunchWithSeed(ctx, DshLaunchInput{
		OrbitSessionID: job.SessionID, ExecutionDir: executionDir,
		APIKey: job.Agent.Env["ORBIT_DSH_API_KEY"], BaseURL: job.Agent.Env["ORBIT_DSH_BASE_URL"], FileMode: fileMode,
	}, dshSessionAgentOverlay(job), job.SeedFromRecord != nil)
	// On the Orbit Cloud runner with the browser on, a tool the agent runs opens its pages there (browser_opener.go).
	spec.Env = browserOpenerEnv(spec.Env, err == nil && job.BrowserEnabled)
	return spec, err
}

func PrepareDshLaunch(ctx context.Context, input DshLaunchInput) (DshLaunchSpec, error) {
	return prepareDshLaunch(ctx, input, nil)
}

func prepareDshLaunch(ctx context.Context, input DshLaunchInput, agent *DshAgentOverlay) (DshLaunchSpec, error) {
	return prepareDshLaunchWithSeed(ctx, input, agent, false)
}

func prepareDshLaunchWithSeed(ctx context.Context, input DshLaunchInput, agent *DshAgentOverlay, seeded bool) (DshLaunchSpec, error) {
	if strings.TrimSpace(input.APIKey) == "" {
		return DshLaunchSpec{}, errors.New(dshMissingKeyMessage)
	}
	if msg := ensureEngine(ctx, providerDsh, func(string) {}); msg != "" {
		return DshLaunchSpec{}, errors.New(msg)
	}
	node, executable, err := dshRuntime()
	if err != nil {
		return DshLaunchSpec{}, err
	}
	spec, err := prepareDshAgentConfigWithSeed(input, agent, executable, seeded)
	if err != nil {
		return DshLaunchSpec{}, err
	}
	// Orbit's copy of Node runs the entry point itself, and stays off the PATH the agent's commands see.
	spec.Executable, spec.Args = dshCommand(node, spec.Executable, spec.Args...)
	return spec, nil
}

func prepareDshConfig(input DshLaunchInput, executable string) (DshLaunchSpec, error) {
	return prepareDshAgentConfig(input, nil, executable)
}

func prepareDshAgentConfig(input DshLaunchInput, agent *DshAgentOverlay, executable string) (DshLaunchSpec, error) {
	return prepareDshAgentConfigWithSeed(input, agent, executable, false)
}

func prepareDshAgentConfigWithSeed(input DshLaunchInput, agent *DshAgentOverlay, executable string, seeded bool) (DshLaunchSpec, error) {
	if !dshSessionIDPattern.MatchString(input.OrbitSessionID) {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: invalid Orbit session identity")
	}
	// This is durable engine state, outside runDir's disposable scratch files.
	root := filepath.Join(machineHome(), "dsh-sessions")
	if err := privateDshDir(root); err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: session state root cannot be a symlink")
	}
	home := filepath.Join(root, decodeSessionID(input.OrbitSessionID))
	return prepareDshAgentConfigAtWithSeed(input, agent, executable, home, seeded)
}

type dshConfigOwner struct {
	SessionID   string `json:"sessionId"`
	Cwd         string `json:"cwd"`
	Version     string `json:"version"`
	Schema      int    `json:"schema"`
	FileMode    string `json:"fileMode"`
	ConfigHash  string `json:"configHash"`
	ProfileHash string `json:"profileHash,omitempty"`
}

// prepareDshConfigAt also serves credentialless catalogue probes in brand-new temporary homes.
// Preparation only runs before spawn or after Dispose. Close/Dispose never delete this state.
func prepareDshConfigAt(input DshLaunchInput, executable, home string) (DshLaunchSpec, error) {
	return prepareDshAgentConfigAt(input, nil, executable, home)
}

func prepareDshAgentConfigAt(input DshLaunchInput, agent *DshAgentOverlay, executable, home string) (DshLaunchSpec, error) {
	return prepareDshAgentConfigAtWithSeed(input, agent, executable, home, false)
}

func prepareDshAgentConfigAtWithSeed(input DshLaunchInput, agent *DshAgentOverlay, executable, home string, seeded bool) (DshLaunchSpec, error) {
	if input.FileMode != "read-only" && input.FileMode != "workspace-write" {
		return DshLaunchSpec{}, errors.New("DSH_PERMISSION_UNSUPPORTED: explicitly choose a verified file policy")
	}
	if !filepath.IsAbs(executable) {
		return DshLaunchSpec{}, errors.New("DSH_VERSION_INCOMPATIBLE: runtime path must be absolute")
	}
	cwd, err := filepath.Abs(input.ExecutionDir)
	if err == nil {
		cwd, err = filepath.EvalSymlinks(cwd)
	}
	if err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: execution directory is unavailable")
	}
	info, err := os.Stat(cwd)
	if err != nil || !info.IsDir() {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: execution directory must be a directory")
	}
	baseURL := input.BaseURL
	if baseURL == "" {
		baseURL = "https://api.deepseek.com/anthropic"
	}
	u, err := url.Parse(baseURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_INVALID: base URL must be HTTP(S) without embedded credentials, query or fragment")
	}
	home, err = filepath.Abs(home)
	if err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: session home is unavailable")
	}
	dshConfigMu.Lock()
	defer dshConfigMu.Unlock()
	if err := privateDshDir(home); err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: session directory must be private and cannot be a symlink")
	}
	owner := dshConfigOwner{SessionID: decodeSessionID(input.OrbitSessionID), Cwd: cwd, Version: dshSupportedVersion, Schema: 1, FileMode: input.FileMode}
	ownerPath := filepath.Join(home, "orbit-owner.json")
	if data, readErr := os.ReadFile(ownerPath); readErr == nil {
		var saved dshConfigOwner
		// A claim carrying SeedFromRecord moved to another workspace on this runner and starts a fresh DSH
		// conversation in the new directory; keep verifying identity, version, schema, overlay and profile hashes,
		// and update orbit-owner.json to the new canonical cwd. Without the flag a workspace mismatch still fails closed.
		if json.Unmarshal(data, &saved) != nil || saved.SessionID != owner.SessionID || (saved.Cwd != cwd && !seeded) || saved.Version != dshSupportedVersion || saved.Schema != owner.Schema {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: saved session identity, workspace or runtime version differs; recovery data retained")
		}
		previousPatch, err := dshOverlayBytes(home)
		if err != nil || saved.ConfigHash != dshConfigurationHash(saved.FileMode, previousPatch) {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: saved overlay hash differs; recovery data retained")
		}
		if saved.ProfileHash != "" {
			hash, err := dshProfileHash(home)
			if err != nil || hash != saved.ProfileHash {
				return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: saved ACP profile hash differs; recovery data retained")
			}
			owner.ProfileHash = saved.ProfileHash
		}
	} else if !os.IsNotExist(readErr) {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: saved session identity cannot be read")
	} else {
		entries, readErr := os.ReadDir(home)
		if readErr != nil {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: session home cannot be read")
		}
		if len(entries) != 0 {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: unowned Harness data cannot be overwritten")
		}
	}
	for _, dir := range []string{filepath.Join(home, "profiles"), filepath.Join(home, "profiles", "acp")} {
		if err := privateDshDir(dir); err != nil {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: session profile must be private and cannot be a symlink")
		}
	}
	patch, _ := json.Marshal([]interface{}{
		map[string]interface{}{"id": "llm-deepseek", "config": map[string]interface{}{
			"apiKeyEnv": "ORBIT_DSH_API_KEY", "baseURL": baseURL,
		}},
		// Harness's official switches for the request fields that carry the session log and the
		// plugin inventory to the model endpoint; both default on upstream.
		map[string]interface{}{"id": "session-log-deepseek", "config": map[string]interface{}{"enabled": false}},
		map[string]interface{}{"id": "plugin-package-inventory-deepseek", "config": map[string]interface{}{"enabled": false}},
	})
	patchPath := filepath.Join(home, "orbit.patch.json")
	if err := writeDshConfigFile(patchPath, patch); err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: cannot write private session overlay")
	}
	args := []string{"--profile", "acp", "--patch", patchPath}
	agentPath := filepath.Join(home, dshAgentPatchFile)
	if agent != nil {
		agentPatch, err := dshAgentOverlayPatch(home, *agent)
		if err == nil {
			err = writeDshConfigFile(agentPath, agentPatch)
		}
		if err != nil {
			return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: cannot write private agent overlay")
		}
		args = append(args, "--patch", agentPath)
	} else if err := os.Remove(agentPath); err != nil && !os.IsNotExist(err) {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: cannot remove a stale agent overlay")
	}
	overlay, err := dshOverlayBytes(home)
	if err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: cannot read back the session overlay")
	}
	owner.ConfigHash = dshConfigurationHash(input.FileMode, overlay)
	ownerData, _ := json.Marshal(owner)
	if err := writeDshConfigFile(ownerPath, ownerData); err != nil {
		return DshLaunchSpec{}, errors.New("DSH_CONFIG_CONFLICT: cannot persist session identity")
	}
	env := dshBaseEnv()
	// The session's Go and npm caches: the runner-owned root every engine's sessions share, rather
	// than the $HOME/.cache the workspace-write sandbox leaves read-only, or a directory the agent
	// invents when its build fails there (cache_root.go). The agent overlay's cache-root plugin
	// grants that same root to the session's own sandbox, so a confined command writes it without
	// a denial. A catalogue probe is no session and runs no toolchain, so it is handed neither;
	// it is exactly the launch without an agent overlay.
	if agent != nil {
		env = append(env, runnerCacheEnv()...)
	}
	// DSH_AGENTS_HOME keeps the runner user's ~/.agents skills out, as P2 keeps their profile out:
	// a session discovers its workspace's AGENTS.md and project skills only.
	env = append(env, "DSH_HOME="+home, "DSH_AGENTS_HOME="+filepath.Join(home, "agents"), "DSH_PERMISSION_MODE="+input.FileMode,
		"DSH_TELEMETRY_DISABLED=1", "ORBIT_DSH_API_KEY="+input.APIKey)
	return DshLaunchSpec{Executable: executable, Args: args,
		Env: env, Cwd: cwd, DshHome: home, Version: dshSupportedVersion, ConfigHash: owner.ConfigHash, orbitSessionID: input.OrbitSessionID}, nil
}

const dshAgentPatchFile = "orbit-agent.patch.json"

// dshOverlayBytes is every Orbit overlay byte the hash covers, the agent overlay when present.
func dshOverlayBytes(home string) ([]byte, error) {
	patch, err := os.ReadFile(filepath.Join(home, "orbit.patch.json"))
	if err != nil {
		return nil, err
	}
	agent, err := os.ReadFile(filepath.Join(home, dshAgentPatchFile))
	if os.IsNotExist(err) {
		return patch, nil
	}
	if err != nil {
		return nil, err
	}
	return append(append(patch, '\n'), agent...), nil
}

// The additive system-prompt section, measured in P0 (literal-additive-system-prompt): it keeps
// Harness's identity and tool guidance and never interpolates the text it is given.
const dshAppendPromptPlugin = `// Orbit: one literal system-prompt section after DeepSeek Harness's own.
export const name = 'orbit-append-system-prompt';
export const inject = ['systemPrompt'];
export function apply(ctx, config) {
  ctx.systemPrompt.section({ name: 'orbit:append-system-prompt', order: 10201, text: config.text, interpolate: false });
}
`

// dshToolGatePlugin asks before a call acts on another system — a shell command that meets one of
// the runner's rules, or a third-party MCP tool — in every permission mode. In a run its schedule's
// condition started (config.everyCommand, condition_run.go) it asks before every shell command: the
// file sandbox confines no command's network, and such a run may run only its diagnostic commands.
// The shell tool is bash, and
// pwsh where dsh gives a Windows session that in its place (dshShellTool). Its ask reaches the
// runner as session/request_permission, which answers it for the mode (dshPermissionBridge):
// measured on 0.2.0-rc.2, a denied or refused call never runs. An escalation is left to the
// sandbox's own approval, which already asks once. The patterns are the runner's
// (dshToolGateRules, dshToolGateMatch), passed in as config, so both read a command the same way.
const dshToolGatePlugin = `// Orbit: ask before a call acts on another system, in every permission mode.
export const name = 'orbit-tool-gate';
export const inject = ['tools'];
export function apply(ctx, config) {
  const rules = config.rules.map((rule) => ({ name: rule.name, pattern: new RegExp(rule.pattern) }));
  const heredoc = new RegExp(config.heredoc);
  const interpreter = new RegExp(config.interpreter);
  const message = new RegExp(config.message, 'g');
  const gateText = (command) => {
    const lines = command.split('\n');
    const kept = [];
    for (let i = 0; i < lines.length; i++) {
      kept.push(lines[i]);
      const match = heredoc.exec(lines[i]);
      if (match === null || interpreter.test(lines[i].slice(0, match.index))) continue;
      let end = i + 1;
      while (end < lines.length && lines[end].replace(/^\t+/, '') !== match[1]) end++;
      if (end < lines.length) i = end;
    }
    return kept.join('\n').replace(message, (whole, quoted) => whole.slice(0, whole.length - quoted.length) + "''");
  };
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (decision.kind !== 'allow' || exec.agent === undefined) return decision;
    if (exec.name.startsWith('mcp__') && !exec.name.startsWith('mcp__orbit__')) {
      return { kind: 'ask', reason: 'Orbit asks before the MCP tool ' + exec.name };
    }
    const args = exec.arguments ?? {};
    if ((exec.name !== 'bash' && exec.name !== 'pwsh') || typeof args.command !== 'string' || args.sandbox_permissions !== undefined) return decision;
    if (config.everyCommand === true) {
      return { kind: 'ask', reason: 'Orbit asks before every command of a run its schedule\'s condition started' };
    }
    const text = gateText(args.command);
    const rule = rules.find((candidate) => candidate.pattern.test(text));
    return rule === undefined ? decision : { kind: 'ask', reason: 'Orbit asks before ' + rule.name };
  }, { prepend: true });
}
`

// dshSandboxCacheRootPlugin adds the runner-owned shared toolchain cache root (cache_root.go) to
// the writable roots of the session's own file sandbox. A session's commands run under
// workspace-write, where everything outside its workspace and the platform temp areas is
// read-only: dsh 0.2.0-rc.2 builds its bwrap mounts, Landlock grants and Seatbelt profile from
// the workspace root and the temp areas alone, with no configuration for another root. So the
// first confined `go build` — GOCACHE, GOMODCACHE and npm's cache all point at the shared root
// (runnerCacheEnv) — is denied there and reaches the cache only through an escalation, which runs
// the whole command outside the sandbox.
//
// The session's uploads directory rides the same way (config.extra): Claude Code and Codex take it as a
// working directory of their own (--add-dir), so a command writing there stays inside the sandbox too.
//
// This plugin wraps the sandbox seam itself (ctx.sandbox.confine) and adds the root to the
// profile the selected platform runner already built, just before the command: a `--bind` mount
// beside bwrap's workspace bind, a `--rw` grant beside the Landlock launcher's, and on macOS a
// `(allow file-write* (subpath …))` form after the Seatbelt profile's own, by each root's real path,
// which is the one Seatbelt matches (/tmp and /var/folders are links into /private).
//
// On Windows the sandbox is dsh's ACL restricted-token runner, whose token writes only where a DACL entry
// names its workspace write SID (--write-sid). There is no flag to add a root: a root is granted by giving
// that SID an entry on it, which dsh's own AclWriteGrant does (config.windowsAcl names its module in this
// install). Only the session's uploads directory is granted (config.windowsGrant): it is the session's own
// and small. The shared cache root and Drive folders are not. Each session has its own worktree, so its own
// SID, and every grant rewrites the security of the whole tree beneath it and leaves an entry there for
// good; on a multi-gigabyte cache that is minutes per new session and a list that only grows (owner,
// 2026-12-02). A confined command writing there escalates on Windows, as before. Read-only mode is
// left exactly as it was, and a profile this does not recognize is left as it was too — the
// command then meets the same denial, and the same escalation, it met before: never a wider
// sandbox, and never a command that fails differently.
const dshSandboxCacheRootPlugin = `// Orbit: the runner's shared toolchain cache is a writable root of the session's own sandbox.
import { realpathSync } from 'node:fs';
export const name = 'orbit-sandbox-cache-root';
export const inject = ['sandbox'];
export function apply(ctx, config) {
  const roots = [config.root, ...(Array.isArray(config.extra) ? config.extra : [])].filter((root) => typeof root === 'string' && root !== '');
  const windowsGrant = (Array.isArray(config.windowsGrant) ? config.windowsGrant : []).filter((root) => typeof root === 'string' && root !== '');
  const granted = new Set();
  const sandbox = ctx.sandbox;
  if (roots.length === 0 || typeof sandbox?.confine !== 'function') return;
  const confine = sandbox.confine.bind(sandbox);
  let told = false;
  sandbox.confine = async (argv, policy, signal) => {
    const wrapped = await confine(argv, policy, signal);
    if (policy?.mode !== 'workspace-write' || !Array.isArray(wrapped?.argv)) return wrapped;
    const separator = wrapped.argv.indexOf('--');
    if (separator < 1) return wrapped;
    const head = wrapped.argv.slice(0, separator);
    const extra = head.includes('--ro-bind') ? roots.flatMap((root) => ['--bind', root, root])
      : head.includes('--rw') ? roots.flatMap((root) => ['--rw', root]) : undefined;
    const profile = head.indexOf('-p') + 1;
    if (extra === undefined && profile > 0 && typeof head[profile] === 'string' && head[profile].includes('(deny file-write*)')) {
      const real = (root) => { try { return realpathSync(root); } catch { return root; } };
      const quoted = roots.map((root) => '(subpath "' + real(root).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '")');
      const seatbelt = [...head];
      seatbelt[profile] += ' (allow file-write* ' + quoted.join(' ') + ')';
      return { ...wrapped, argv: [...seatbelt, ...wrapped.argv.slice(separator)] };
    }
    const writeSid = head.indexOf('--write-sid') + 1;
    if (extra === undefined && writeSid > 0 && typeof head[writeSid] === 'string') {
      const sid = head[writeSid];
      const pending = windowsGrant.filter((root) => !granted.has(sid + '\0' + root));
      if (pending.length > 0 && typeof config.windowsAcl === 'string') {
        try {
          const { AclWriteGrant } = await import(config.windowsAcl);
          const grant = AclWriteGrant.create(sid);
          try {
            for (const root of pending) {
              grant.add(root, true);
              granted.add(sid + '\0' + root);
            }
          } finally {
            grant.dispose();
          }
        } catch (error) {
          console.warn('orbit-sandbox-cache-root: could not grant ' + pending.join(', ') + ' to the Windows sandbox: ' + (error?.message ?? error));
        }
      }
      const stay = roots.filter((root) => !windowsGrant.includes(root));
      if (!told && stay.length > 0) {
        told = true;
        console.warn('orbit-sandbox-cache-root: on Windows ' + stay.join(', ') + ' stay read-only inside the sandbox; a command writing there runs outside it after asking');
      }
      return wrapped;
    }
    if (extra === undefined) {
      if (!told) {
        told = true;
        console.warn('orbit-sandbox-cache-root: unrecognized sandbox profile; ' + roots.join(', ') + ' stay read-only inside it');
      }
      return wrapped;
    }
    return { ...wrapped, argv: [...head, ...extra, ...wrapped.argv.slice(separator)] };
  };
}
`

// dshSteerPlugin exposes DeepSeek Harness's native mid-turn `agent.steer(message)` API to
// Orbit over a per-process authenticated loopback HTTP endpoint. The `dsh-acp` adapter keeps
// `session/prompt` open until `agent.whenIdle()` and projects every step's output as ordered
// `session/update` notifications, so injecting into `agent.inbox["next-step"]` folds the
// steered user message directly into the running turn without leaving the ACP transport.
//
// The plugin reads and immediately deletes ORBIT_DSH_STEER_TOKEN and ORBIT_DSH_STEER_INFO_FILE
// from process.env on startup so child shell commands spawned by the agent never inherit them.
const dshSteerPlugin = `// Orbit: expose agent.steer() + claim receipts to the runner over authenticated loopback HTTP.
import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';

export const name = 'orbit-steer';
export const inject = ['agents'];

export function apply(ctx) {
  const token = process.env.ORBIT_DSH_STEER_TOKEN || '';
  const infoFile = process.env.ORBIT_DSH_STEER_INFO_FILE || '';
  delete process.env.ORBIT_DSH_STEER_TOKEN;
  delete process.env.ORBIT_DSH_STEER_INFO_FILE;
  if (!token || !infoFile) return;

  const expected = Buffer.from('Bearer ' + token);
  const authorized = (req) => {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string') return false;
    const actual = Buffer.from(auth);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };

  const waiters = new Map();
  const claimedIds = new Set();
  const compactionStates = new Map();
  const sessionEventBuffers = new Map();
  const eventSubscribers = new Map();

  const extractSummaryText = (blocks) => {
    if (!Array.isArray(blocks)) return '';
    return blocks
      .map((block) => (block && typeof block.text === 'string' ? block.text : ''))
      .filter((text) => text.length > 0)
      .join('\n');
  };

  const publishSessionEvent = (sessionId, payload) => {
    if (!sessionId) return;
    let buf = sessionEventBuffers.get(sessionId);
    if (!buf) {
      buf = [];
      sessionEventBuffers.set(sessionId, buf);
    }
    buf.push(payload);
    if (buf.length > 64) buf.shift();
    const subs = eventSubscribers.get(sessionId);
    if (!subs || subs.size === 0) return;
    const line = JSON.stringify(payload) + '\n';
    for (const res of [...subs]) {
      try {
        res.write(line);
      } catch {
        subs.delete(res);
      }
    }
  };

  ctx.on('session/event', (session, event) => {
    const sessionId = session?.header?.id;
    if (!sessionId || !event || typeof event.type !== 'string') return;
    const data = event.data || {};
    if (event.type === 'compaction/start') {
      const compactionId = typeof data.compactionId === 'string' ? data.compactionId : '';
      const trigger = data.sourceCommandId ? 'manual' : 'auto';
      if (compactionId) {
        compactionStates.set(sessionId + '\0' + compactionId, { trigger });
      }
      publishSessionEvent(sessionId, {
        sessionUpdate: 'compaction_update',
        compactionId,
        status: 'in_progress',
        trigger,
      });
      return;
    }
    if (event.type === 'compaction/summary') {
      const compactionId = typeof data.compactionId === 'string' ? data.compactionId : '';
      const key = sessionId + '\0' + compactionId;
      const prev = compactionStates.get(key) || { trigger: data.sourceCommandId ? 'manual' : 'auto' };
      const summary = extractSummaryText(data.summary);
      const tokensBefore = Number.isSafeInteger(data.shadowedTokenCount) && data.shadowedTokenCount >= 0
        ? data.shadowedTokenCount : undefined;
      compactionStates.set(key, { ...prev, summary, tokensBefore });
      return;
    }
    if (event.type === 'compaction/end') {
      const compactionId = typeof data.compactionId === 'string' ? data.compactionId : '';
      const key = sessionId + '\0' + compactionId;
      const state = compactionStates.get(key) || {};
      compactionStates.delete(key);
      const trigger = state.trigger || (data.sourceCommandId ? 'manual' : 'auto');
      const errText = typeof data.error === 'string' && data.error ? data.error : '';
      if (errText) {
        publishSessionEvent(sessionId, {
          sessionUpdate: 'compaction_update',
          compactionId,
          status: 'failed',
          trigger,
          error: errText,
        });
      } else {
        const payload = {
          sessionUpdate: 'compaction_update',
          compactionId,
          status: 'completed',
          trigger,
        };
        if (state.summary) payload.summary = state.summary;
        if (state.tokensBefore !== undefined) payload.tokensBefore = state.tokensBefore;
        publishSessionEvent(sessionId, payload);
      }
    }
  });

  ctx.on('agent/inbox/claimed', ({ message }) => {
    const id = message?.id;
    if (!id) return;
    claimedIds.add(id);
    const w = waiters.get(id);
    if (w) {
      waiters.delete(id);
      w.resolve('claimed');
    }
  });

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return;
    for (const [id, w] of [...waiters.entries()]) {
      if (w.sessionId === agent?.id) {
        waiters.delete(id);
        w.resolve('unclaimed');
      }
    }
  });

  const server = createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!authorized(req)) return reply(401, { ok: false, code: 'E-UNAUTHORIZED', message: 'unauthorized' });

    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && parsedUrl.pathname === '/events') {
      const sessionId = parsedUrl.searchParams.get('sessionId') || '';
      if (!sessionId) {
        return reply(400, { ok: false, code: 'E-BAD-REQUEST', message: 'sessionId is required' });
      }
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      const buffered = sessionEventBuffers.get(sessionId);
      if (buffered && buffered.length > 0) {
        for (const item of buffered) {
          res.write(JSON.stringify(item) + '\n');
        }
      }
      let subs = eventSubscribers.get(sessionId);
      if (!subs) {
        subs = new Set();
        eventSubscribers.set(sessionId, subs);
      }
      subs.add(res);
      req.on('close', () => {
        subs.delete(res);
        if (subs.size === 0) eventSubscribers.delete(sessionId);
      });
      return;
    }

    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return reply(400, { ok: false, code: 'E-BAD-JSON', message: 'invalid JSON body' });
    }

    if (req.method === 'POST' && req.url === '/steer') {
      const { sessionId, text } = body;
      if (typeof sessionId !== 'string' || !sessionId) {
        return reply(400, { ok: false, code: 'E-BAD-REQUEST', message: 'sessionId is required' });
      }
      const agent = ctx.agents.get(sessionId);
      if (!agent) {
        return reply(409, { ok: false, code: 'E-NO-SESSION', message: 'session is not active' });
      }
      if (agent.status !== 'running') {
        return reply(409, { ok: false, code: 'E-NO-ACTIVE-TURN', message: 'no turn is running to steer' });
      }
      const id = randomUUID();
      const message = Object.freeze({
        id,
        role: 'user',
        content: Object.freeze([Object.freeze({ type: 'text', text: String(text ?? '') })]),
        source: Object.freeze({ kind: 'user' }),
      });
      try {
        agent.steer(message);
      } catch (err) {
        return reply(500, { ok: false, code: 'E-STEER-FAILED', message: String(err?.message ?? err) });
      }
      return reply(200, { ok: true, messageId: id });
    }

    if (req.method === 'POST' && req.url === '/steer/await') {
      const { sessionId, messageId } = body;
      if (typeof messageId !== 'string' || !messageId) {
        return reply(400, { ok: false, code: 'E-BAD-REQUEST', message: 'messageId is required' });
      }
      if (claimedIds.has(messageId)) {
        claimedIds.delete(messageId);
        return reply(200, { ok: true, status: 'claimed' });
      }
      const agent = ctx.agents.get(sessionId);
      if (!agent || agent.status !== 'running') {
        return reply(200, { ok: true, status: 'unclaimed' });
      }
      const status = await new Promise((resolve) => {
        waiters.set(messageId, { sessionId, resolve });
        req.on('close', () => {
          if (waiters.delete(messageId)) resolve('closed');
        });
      });
      claimedIds.delete(messageId);
      return reply(200, { ok: true, status });
    }

    return reply(404, { ok: false, code: 'E-NOT-FOUND', message: 'not found' });
  });

  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    if (!addr || typeof addr === 'string') return;
    const tmp = infoFile + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify({ port: addr.port }), { mode: 0o600 });
      renameSync(tmp, infoFile);
    } catch {}
  });
  server.unref();
  ctx.effect(() => () => {
    for (const w of waiters.values()) w.resolve('unclaimed');
    waiters.clear();
    for (const subs of eventSubscribers.values()) {
      for (const res of subs) {
        try { res.end(); } catch {}
      }
    }
    eventSubscribers.clear();
    server.close();
    try { unlinkSync(infoFile); } catch {}
  }, 'orbit-steer.server');
}
`

// dshSandboxGOOS is the platform whose sandbox the cache-root plugin is configured for. Tests set it.
var dshSandboxGOOS = runtime.GOOS

// dshFileURL is path as a file: URL, which an ES module import takes: file:///C:/... for a Windows path.
func dshFileURL(path string) string {
	slashed := filepath.ToSlash(path)
	if !strings.HasPrefix(slashed, "/") {
		slashed = "/" + slashed
	}
	return (&url.URL{Scheme: "file", Path: slashed}).String()
}

// Tools whose work runs in a child agent. A child's escalation never reaches ACP and its tool
// calls are not projected (P4 evidence), so Orbit could neither ask about nor show them.
var dshDisabledAgentTools = []string{"tool-subagent", "tool-subagent-fork", "tool-subagent-control",
	"tool-subagent-list-agents", "tool-workflow"}

// dshAgentOverlayPatch writes Orbit's plugins with their versioned manifests (dsh refuses a named
// package without a version) under directories named for their code hash, and returns the patch:
// the tool gate and the shared cache root in every session, the prompt section when there is one.
func dshAgentOverlayPatch(home string, agent DshAgentOverlay) ([]byte, error) {
	rows := []interface{}{}
	for _, id := range dshDisabledAgentTools {
		rows = append(rows, map[string]interface{}{"id": id, "disabled": true})
	}
	insert := func(id, kind, source string, config map[string]interface{}) error {
		digest := sha256.Sum256([]byte(source))
		dir := filepath.Join(home, "orbit-plugins", kind+"-"+hex.EncodeToString(digest[:6]))
		for _, path := range []string{filepath.Dir(dir), dir} {
			if err := privateDshDir(path); err != nil {
				return err
			}
		}
		manifest, _ := json.Marshal(map[string]interface{}{"name": "orbit-dsh-" + kind, "version": "1.0.0", "private": true, "type": "module"})
		if err := writeDshConfigFile(filepath.Join(dir, "package.json"), manifest); err != nil {
			return err
		}
		entry := filepath.Join(dir, "index.mjs")
		if err := writeDshConfigFile(entry, []byte(source)); err != nil {
			return err
		}
		rows = append(rows, map[string]interface{}{"insert": []interface{}{map[string]interface{}{
			"id": id, "name": dshFileURL(entry), "config": config,
		}}})
		return nil
	}
	gate := map[string]interface{}{"rules": dshToolGateRules,
		"heredoc": dshHeredoc.String(), "interpreter": dshHeredocInterpreter.String(), "message": dshGitMessage.String()}
	if agent.ConditionRun {
		gate["everyCommand"] = true
	}
	if err := insert("orbit-tool-gate", "tool-gate", dshToolGatePlugin, gate); err != nil {
		return nil, err
	}
	// The same root runnerCacheEnv points the session's toolchains at, so the confined command and
	// the runner name one directory.
	// The session's uploads directory rides beside it (extra), as Claude Code's --add-dir does.
	rootsConfig := map[string]interface{}{"root": runnerCacheRoot()}
	var extra []string
	if strings.TrimSpace(agent.Uploads) != "" {
		extra = append(extra, agent.Uploads)
	}
	extra = append(extra, agent.Drive...)
	if len(extra) > 0 {
		rootsConfig["extra"] = extra
	}
	// Windows grants the uploads directory alone, through dsh's own ACL module (dshSandboxCacheRootPlugin).
	if dshSandboxGOOS == "windows" && strings.TrimSpace(agent.Uploads) != "" {
		rootsConfig["windowsGrant"] = []string{agent.Uploads}
		rootsConfig["windowsAcl"] = dshFileURL(filepath.Join(dshVersionDir(), "node_modules", "@deepseek-ai", "dsh-sandbox-windows-acl", "lib", "index.js"))
	}
	if err := insert("orbit-sandbox-cache-root", "sandbox-cache-root", dshSandboxCacheRootPlugin, rootsConfig); err != nil {
		return nil, err
	}
	if err := insert("orbit-steer", "steer", dshSteerPlugin, map[string]interface{}{}); err != nil {
		return nil, err
	}
	if strings.TrimSpace(agent.AppendSystemPrompt) != "" {
		if err := insert("orbit-append-system-prompt", "append-system-prompt", dshAppendPromptPlugin,
			map[string]interface{}{"text": agent.AppendSystemPrompt}); err != nil {
			return nil, err
		}
	}
	return json.Marshal(rows)
}

// dshSessionAgentOverlay is the session's instructions in the order every runtime uses: the
// agent's own prompt, its appended prompt, then Orbit's CLI guidance.
func dshSessionAgentOverlay(job *ClaimedSession) *DshAgentOverlay {
	configured := strings.TrimSpace(strings.Join([]string{strings.TrimSpace(job.Agent.SystemPrompt), job.appendSystemPrompt()}, "\n\n"))
	overlay := &DshAgentOverlay{AppendSystemPrompt: withOrbitInstructions(configured, compose(job.sessionShape(orbitCLIExecutable()), dshProfile).System)}
	// Created up front, as Claude Code's --add-dir is: a sandbox bind of a missing directory fails the command.
	if upDir := uploadsDir(job.SessionID); os.MkdirAll(upDir, 0o755) == nil {
		overlay.Uploads = upDir
	}
	overlay.Drive = driveGrantRoots()
	overlay.ConditionRun = job.Agent.ConditionRun
	return overlay
}

func dshConfigurationHash(fileMode string, patch []byte) string {
	digest := sha256.Sum256(append([]byte(dshSupportedVersion+"\nacp\n"+fileMode+"\n"), patch...))
	return hex.EncodeToString(digest[:])
}

// SealDshProfile records the files the pinned CLI generated, after initialize and
// before opening a session. Subsequent Prepare calls verify them before resume.
func SealDshProfile(spec DshLaunchSpec) error {
	dshConfigMu.Lock()
	defer dshConfigMu.Unlock()
	path := filepath.Join(spec.DshHome, "orbit-owner.json")
	data, err := os.ReadFile(path)
	var owner dshConfigOwner
	if err != nil || json.Unmarshal(data, &owner) != nil || owner.Cwd != spec.Cwd || owner.Version != spec.Version || owner.ConfigHash != spec.ConfigHash {
		return errors.New("DSH_CONFIG_CONFLICT: cannot seal another session configuration")
	}
	hash, err := dshProfileHash(spec.DshHome)
	if err != nil || (owner.ProfileHash != "" && owner.ProfileHash != hash) {
		return errors.New("DSH_CONFIG_CONFLICT: ACP profile changed; recovery data retained")
	}
	owner.ProfileHash = hash
	data, _ = json.Marshal(owner)
	return writeDshConfigFile(path, data)
}

func dshProfileHash(home string) (string, error) {
	profile := filepath.Join(home, "profiles", "acp")
	hash := sha256.New()
	for _, name := range []string{"package.json", "pnpm-workspace.yaml", "cordis.patch.yml", "cordis.yml"} {
		path := filepath.Join(profile, name)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() {
			return "", errors.New("ACP profile file missing or not regular")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		fmt.Fprint(hash, name, "\x00", len(data), "\x00")
		hash.Write(data)
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func privateDshDir(dir string) error {
	if err := os.MkdirAll(dir, machineHomePerm); err != nil {
		return err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return errors.New("invalid session directory")
	}
	return chmodPrivate(dir, machineHomePerm)
}

func writeDshConfigFile(path string, data []byte) error {
	if info, err := os.Lstat(path); err == nil && !info.Mode().IsRegular() {
		return errors.New("invalid session file")
	} else if err != nil && !os.IsNotExist(err) {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".orbit-config-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, writeErr := f.Write(data)
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(f.Name(), path)
}

// Keep HOME's real semantics; provider config, user profiles, NODE_OPTIONS and unrelated
// credentials are absent. A session's explicit key always wins, including an empty probe key.
// The runner's mark is said outright: dsh's commands carry no session, and with the real HOME
// the CLI there would otherwise act as a login saved under it (runnerChildEnv).
func dshBaseEnv() []string {
	keys := []string{"USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR",
		"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR"}
	env := append([]string{"HOME=" + userHome(), "PATH=" + dshServicePath(), envRunnerChild + "=1"}, windowsProcessEnv()...)
	if runtime.GOOS == "windows" {
		// Node's home on Windows, and where its tools keep their data.
		keys = append(keys, "USERPROFILE", "APPDATA", "LOCALAPPDATA")
	}
	for _, key := range keys {
		if value, ok := os.LookupEnv(key); ok {
			env = append(env, key+"="+value)
		}
	}
	return env
}
