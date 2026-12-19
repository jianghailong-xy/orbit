import {
  AgentProvider,
  CURSOR_PERMISSION_MODES,
  DSH_PERMISSION_MODES,
  GROK_PERMISSION_MODES,
  PI_PERMISSION_MODES,
  PermissionMode,
} from './enums';
import { runnerCatalogRow } from './models';
import { ENGINE_CLI_NAMES } from './providerEngines';
import type { ApprovalSupport, PermissionSemantics, RunnerModelCatalog } from './dto';

/**
 * Whether a runtime can put a human in the loop, which is what a permission mode is really
 * asking for. Verified against the runner:
 *
 *  - CLAUDE   full    — `--permission-prompt-tool mcp__orbit__permission_prompt` blocks on a human
 *                       and fails CLOSED if the control plane is unreachable.
 *  - KIMI     partial — ACP permission requests are bridged to the same approval UI, but Kimi
 *                       never asks about tools it deems safe, and a denylist cannot be enforced
 *                       ahead of execution (the runner refuses to start rather than pretend).
 *  - OPENCODE none    — driven as a one-shot non-interactive CLI, which REJECTS an "ask"
 *                       decision; there is no channel to answer.
 *  - ANTIGRAVITY full — in Default and Accept Edits the runner starts agy behind Orbit's own
 *                       PreToolUse hook (`orbit hook antigravity-approval`), which files the same
 *                       card and fails CLOSED, and agy starts only once it has confirmed the hook
 *                       is loaded (docs/antigravity-runtime-contract.md §14). Full because every
 *                       call that acts reaches that hook — measured on agy 1.2.16 for each tool it
 *                       declares, MCP calls included. The two that do not: `ask_question`, which
 *                       runs nothing (headless agy answers it "User Skipped" itself), and a
 *                       subagent's own calls, which is why the hook refuses to launch subagents in
 *                       those modes. Plan keeps agy's own `--mode plan` and Don't Ask its own
 *                       refusal: neither asks, as neither does on Claude.
 *  - CODEX    partial — in an ask-me mode the runner starts it with approvalPolicy "untrusted",
 *                       and in Auto with "on-request"; both bridge its approval requests to the
 *                       same card. Those cover command execution and patches — its dangerous
 *                       primitives — but not every tool, and Don't Ask is still not enforced
 *                       (see below).
 *  - DSH      partial — measured on 0.2.0-rc.2 (P4): only a file-sandbox escalation raises an
 *                       ACP approval, which the runner bridges to the same card, once. In Auto the
 *                       runner answers every shell command's ask itself (AutoAllows), an escalation
 *                       or the tool gate's; a file tool's write outside the workspace and the
 *                       uploads directory and a third-party MCP tool still ask. Orbit's tool gate
 *                       asks the same way before a command that acts on another system and before
 *                       a third-party MCP tool. Reads, web tools, Orbit's MCP tools and other
 *                       sandboxed commands never ask; subagent tools are removed because their
 *                       escalations never reach ACP. Default, Auto and Don't Ask are enforced
 *                       (DSH_PERMISSION_MODES); the rest are refused.
 *  - CURSOR   partial — measured on 2026.10.14-941492e (docs/cursor-runtime-contract.md §5): an ACP
 *                       permission request comes for a command not on its allowlist, an MCP tool or a
 *                       web fetch, and Orbit answers it from the card. A write inside the workspace
 *                       never asks, in any mode. Accept Edits, Plan, Auto, Don't Ask and Bypass are
 *                       kept (CURSOR_PERMISSION_MODES); Default is refused.
 *
 * Shared rather than server-only so the composer can describe a session it has not created yet
 * with the same table the server will apply to it. Update it together with the runner; this is
 * the claim the UI shows to users.
 */
export function runtimeApprovalSupport(provider: string): ApprovalSupport {
  switch (provider) {
    case AgentProvider.CLAUDE:
    case AgentProvider.ANTIGRAVITY:
    case AgentProvider.PI:
      return 'full';
    case AgentProvider.KIMI:
    case AgentProvider.CODEX:
    case AgentProvider.DSH:
    case AgentProvider.GROK:
    case AgentProvider.CURSOR:
      return 'partial';
    default:
      return 'none';
  }
}

/** Modes whose whole point is that a human is consulted before an unapproved action. */
const ASK_MODES: ReadonlySet<string> = new Set([
  PermissionMode.DEFAULT,
  PermissionMode.ACCEPT_EDITS,
  PermissionMode.PLAN,
]);

/**
 * Modes whose unapproved actions are allowed rather than asked about. Bypass never asks. Auto
 * runs shell commands and background jobs without asking on every runtime but Codex, whose own
 * reviewer sees them first, and Pi, which keeps its sandbox and its routine rule for an
 * unsandboxed command. What is not a shell command — an edit outside the workspace, a third-party
 * MCP tool, a web fetch — is left to the runtime's own judgement of what must reach a person.
 * Each runtime keeps it its own way, and where one falls short its session note says so:
 *  - CLAUDE: Claude Code's Auto mode and its classifier. A launch of its own Workflow tool starts
 *    without the classifier, which would refuse it for the sub-agent tools Orbit denies; each call
 *    the workflow's agents then make is judged as the session's own are (runner hook_bg_guard.go).
 *  - CODEX: a workspace-write sandbox without network; codexAutoApproval allows routine requests,
 *    the rest go to Codex's reviewer and then to the card. On an Orbit Cloud runner Codex's sandbox
 *    is off and the Pod is the only boundary: no file or network limit of Codex's own
 *    (deploy/managed-runner/README.md, "Isolation model"). No note says so, by the owner's ruling,
 *    as none does for Chromium's --no-sandbox there.
 *  - DSH: a workspace-write file sandbox; in Auto the runner allows every shell command itself, an
 *    escalation or the tool gate's, and an edit in the uploads directory, while a file tool's write
 *    outside the workspace and uploads and a third-party MCP tool still reach the card.
 *  - CURSOR: no sandbox of its own; in Auto the runner allows every command Cursor CLI asks about
 *    itself, and every other request — MCP tools, web fetches, an edit outside the workspace and the
 *    uploads directory — reaches the card. Under Orbit's session sandbox a command Auto's routine
 *    rule would not confine gets the escape grant an owner's yes used to give, so it still runs.
 *    Edits inside the workspace never ask, and are not reviewed.
 *  - ANTIGRAVITY ACP sessions: no sandbox; agy runs accept-edits, so edits inside the workspace
 *    never ask, and in Auto the runner allows every command agy asks about itself and an edit in
 *    the session's uploads directory; every other request reaches the card
 *    (handlePermissionRequest).
 *  - KIMI, OPENCODE: the CLI's own allow-everything mode; nothing is reviewed.
 * A runtime that offers Auto states its line here.
 */
const ALLOW_MODES: ReadonlySet<string> = new Set([PermissionMode.AUTO, PermissionMode.BYPASS]);

/**
 * The Claude models known to accept `--permission-mode auto`, used ONLY where the assigned
 * runner's catalogue has not answered for that model — a runner too old to report it, or one
 * whose probe failed.
 *
 * It is a fallback and no longer a gate. The runner now asks its own CLI (which takes
 * `--permission-mode auto` on any model and quietly starts in `default` where there is no Auto,
 * so its init frame is the answer) and reports the modes per model, because this table is exactly
 * the shape that fails silently: when Opus 5.5 shipped, a runner whose CLI could run it kept
 * offering it Default-only, with the picker explaining that "Auto needs Opus 5, Fable 5 or Sonnet
 * 5" — no error, just a mode that stopped existing. A catalogue row therefore always wins,
 * including when it withholds Auto; this list can only fill a silence, never contradict an answer.
 */
export const AUTO_CAPABLE_CLAUDE_MODELS: ReadonlySet<string> = new Set([
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-fable-5',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-haiku-5-5',
]);

/**
 * Whether Auto — "let the model decide when to ask a human" — is a mode this runtime actually has.
 *
 * Codex, Kimi, OpenCode and Antigravity have it runtime-wide, for any model: Codex spells it
 * `on-request` ("the model decides when to ask the user for approval"), Kimi and OpenCode expose it as a plain mode,
 * and Antigravity ACP sessions use agy's accept-edits plus Orbit's own review of each request agy asks
 * about, on any model it lists.
 * DeepSeek Harness runs it as its workspace-write sandbox, on any model.
 * Cursor CLI runs it as Orbit's own review of each request it asks about, on any model: its own
 * `--auto-review` does nothing over ACP and `--force` lets everything through.
 * Claude alone makes it model-specific, and the assigned runner's catalogue is where that answer
 * comes from — its row lists the modes the CLI that will run the model accepts. Only a model that
 * row does not cover falls back to the static list above. A configured (BYOK) provider's model
 * space is vendor-defined, so neither the list nor the catalogue polices it and the CLI decides.
 *
 * `runtime` is the built-in runtime that executes the session, not the persisted provider slug —
 * resolve a configured slug to its runtime first, as the callers already do.
 *
 * `modelCatalog` is the ASSIGNED runner's — the machine that will run this session, whose CLI is
 * the one being described. Omit it where no single runner is in view; the fallback answers then.
 */
export function autoAvailable(
  runtime: string,
  model: string,
  customProvider = false,
  modelCatalog?: RunnerModelCatalog | null,
): boolean {
  if (runtime !== AgentProvider.CLAUDE) return true;
  if (customProvider) return true;
  const reported = runnerCatalogRow(runtime, model, modelCatalog)?.permissionModes;
  if (Array.isArray(reported)) return reported.includes(PermissionMode.AUTO);
  return AUTO_CAPABLE_CLAUDE_MODELS.has(model);
}

/**
 * Permission modes a runner deployed as root cannot run at all.
 *
 * Claude Code refuses Bypass outright when its own process is root — it prints
 * "--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons"
 * and exits during startup, before any stream-json message. The session dies on its first turn with
 * no model ever in the loop, and because the refusal arrives on stderr rather than as a run result
 * it lands as a bare FAILED. Every other mode (Default, Plan, Accept Edits, Auto, Don't Ask) starts
 * normally as root, so this set is deliberately one entry and not "the unsafe ones".
 *
 * This is the one dimension `autoAvailable` above cannot express: it is a property of how the
 * runner was *deployed*, not of the model or the runtime. The runner reports the bare fact
 * (`runsAsRoot`) and the consequence lives here, in the table the pickers and dispatch already
 * share, so neither can invent a different answer.
 */
export const ROOT_REFUSED_PERMISSION_MODES: ReadonlySet<string> = new Set([PermissionMode.BYPASS]);

/**
 * What a root runner runs instead of a mode it must refuse. Auto is the neighbour of Bypass that
 * Claude Code will start under root: it runs commands without stopping for a person, so an
 * unattended session still runs unattended. Don't Ask would not: it asks nobody but refuses whatever
 * nobody pre-approved, so a session that asked for Bypass could not run a single command, and a
 * background job would be refused with it. A model with no Auto gets Default, by the rule every
 * Auto follows (`normalizeBuiltinPermissionMode`). Never wider than what was asked for, which is the
 * only direction a substitution may go.
 */
export const ROOT_FALLBACK_PERMISSION_MODE = PermissionMode.AUTO;

/**
 * Whether a runner can actually run a mode.
 *
 * `runsAsRoot` is nullable on purpose. A runner too old to report it, or one that has not
 * heartbeated since this shipped, reads as unrestricted: an unknown must never remove a mode that
 * works today. The cost of that choice is the pre-existing failure, unchanged, on exactly the
 * runners that cannot yet say — and the cost of the opposite choice would be silently withdrawing
 * Bypass from every non-root runner in the fleet.
 */
export function permissionModeAvailableOnRunner(
  mode: string,
  runsAsRoot?: boolean | null,
): boolean {
  return !runsAsRoot || !ROOT_REFUSED_PERMISSION_MODES.has(mode);
}

/**
 * Resolve a permission mode against the runtime that will honor it — the single answer to "what
 * will this session actually do with an action nobody pre-approved".
 *
 * Deliberately derived and never written back onto the session: the persisted mode is the user's
 * INTENT. Rewriting it would either overstate safety (recording "deny" for a runtime that in fact
 * allows) or silently widen trust later, because a session whose mode was rewritten to a broader
 * one keeps that value when it is switched to a runtime that would have honored the original.
 *
 * `model` is optional and only changes the answer for Auto, the one mode Claude gates per model.
 * Pass it where a mode is being described against a specific model — a composer picker — and omit
 * it where the mode has already been normalized for dispatch.
 *
 * `runsAsRoot` is the assigned runner's report about itself, and likewise only changes the answer
 * for Bypass. Omit it where no single runner is in view (an account-level default applies across a
 * fleet, and one root machine in it must not describe the setting for all of them).
 *
 * `modelCatalog` is that same runner's, and is what makes the Auto answer follow the CLI actually
 * installed on it rather than a table in this repo. Omit it on the same terms as `runsAsRoot`.
 */
export function derivePermissionSemantics(
  provider: string,
  permissionMode?: string | null,
  model?: string,
  runsAsRoot?: boolean | null,
  modelCatalog?: RunnerModelCatalog | null,
): PermissionSemantics {
  const mode = (permissionMode ?? PermissionMode.DONT_ASK) as string;
  const approvalSupport = runtimeApprovalSupport(provider);

  if (provider === AgentProvider.GROK) {
    if (!GROK_PERMISSION_MODES.includes(mode as PermissionMode)) {
      return { mode, unapproved: 'deny', approvalSupport, honored: false, note: 'Grok Build does not support this permission mode.' };
    }
    const unapproved = mode === PermissionMode.BYPASS || mode === PermissionMode.AUTO ? 'allow'
      : mode === PermissionMode.DONT_ASK || mode === PermissionMode.PLAN ? 'deny' : 'ask';
    return { mode, unapproved, approvalSupport, honored: true };
  }

  // PI (`@earendil-works/pi-coding-agent`) over RPC with Orbit's fail-closed `orbit-gate.ts`
  // extension (docs/pi-runtime-contract.md §3–§4): every built-in tool, MCP call, and Codemode
  // inner call reaches `tool_call`, and `bash` runs through Orbit's scrubbed sandbox wrapper.
  // Handled explicitly ahead of the Claude root check: PI runs as root without refusal.
  if (provider === AgentProvider.PI) {
    const pi = ENGINE_CLI_NAMES[AgentProvider.PI];
    if (!(PI_PERMISSION_MODES as readonly string[]).includes(mode)) {
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: false,
        note:
          `${pi} does not support this permission mode. Session configuration is rejected; ` +
          'use Default, Accept Edits, Plan, Auto, Don’t Ask or Bypass.',
        shortNote: `unsupported on ${pi}; session configuration is rejected`,
      };
    }
    if (mode === PermissionMode.BYPASS) {
      return { mode, unapproved: 'allow', approvalSupport, honored: true };
    }
    if (mode === PermissionMode.AUTO) {
      return {
        mode,
        unapproved: 'allow',
        approvalSupport,
        honored: true,
        note:
          'Edits and commands inside the workspace run in Orbit’s sandbox without asking. ' +
          'Orbit’s routine classifier allows routine work itself and asks you via an approval card ' +
          'before boundary crossings, high-impact actions, or third-party MCP tools.',
      };
    }
    if (mode === PermissionMode.ACCEPT_EDITS) {
      return {
        mode,
        unapproved: 'ask',
        approvalSupport,
        honored: true,
        note:
          'Edits inside the workspace run without asking. Commands, writes outside the workspace, ' +
          'and third-party MCP tools ask you first.',
      };
    }
    if (mode === PermissionMode.DEFAULT) {
      return { mode, unapproved: 'ask', approvalSupport, honored: true };
    }
    if (mode === PermissionMode.PLAN) {
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: true,
        note:
          `${pi} plans without modifying files: edits, shell commands, and mutating MCP tools ` +
          'are refused without asking.',
      };
    }
    return { mode, unapproved: 'deny', approvalSupport, honored: true };
  }

  // DeepSeek Harness: each mode is what its file sandbox enforces, measured in P4. A mode with no
  // enforceable equivalent is refused by API admission rather than run as something wider.
  if (provider === AgentProvider.DSH) {
    if (!(DSH_PERMISSION_MODES as readonly string[]).includes(mode)) {
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: false,
        note:
          'DeepSeek Harness does not support this permission mode. Session configuration is ' +
          'rejected; use Default, Auto or Don’t Ask.',
        shortNote: 'unsupported on DeepSeek Harness; session configuration is rejected',
      };
    }
    // The file sandbox reviews writes only; Orbit's tool gate (runner dshToolGateRules) asks before a
    // command that acts on another system, in every mode.
    const beyondFiles = (outcome: string) =>
      'Reading files, web tools and Orbit’s MCP tools run without asking, and so do commands that ' +
      'write no files, network ones included — except a push, a remote shell, an HTTP write, a ' +
      `GitHub, cluster, cloud or service change, a privilege change or a publish, which ${outcome}; ` +
      'subagents are not available.';
    if (mode === PermissionMode.AUTO) {
      return {
        mode,
        unapproved: 'allow',
        approvalSupport,
        honored: true,
        note:
          'Edits and commands inside the workspace and temporary directories run without asking, ' +
          'and so does any other shell command, such as a push or an install. A file tool’s write ' +
          'beyond them and the uploads directory, and third-party MCP tools, ask you first. ' +
          beyondFiles('run without asking'),
      };
    }
    if (mode === PermissionMode.DEFAULT) {
      return {
        mode,
        unapproved: 'ask',
        approvalSupport,
        honored: true,
        note:
          'Files are read-only: each write, by a tool or a command, asks you once before it runs. ' +
          beyondFiles('ask you first'),
      };
    }
    return {
      mode,
      unapproved: 'deny',
      approvalSupport,
      honored: true,
      note:
        'Files are read-only and every write is refused without asking. ' + beyondFiles('are refused'),
    };
  }

  // Cursor CLI over ACP (docs/cursor-runtime-contract.md §5): a write inside the workspace or a temporary
  // directory never asks, whatever the mode; a write anywhere else, a command off its allowlist, an MCP tool
  // or a web fetch asks (measured in P5c). A mode that needs more than that is refused by API admission.
  // Root is no concern: `--force` runs as root.
  if (provider === AgentProvider.CURSOR) {
    const cursor = ENGINE_CLI_NAMES[AgentProvider.CURSOR];
    const supported = 'use Accept Edits, Plan, Auto, Don’t Ask or Bypass.';
    if (!(CURSOR_PERMISSION_MODES as readonly string[]).includes(mode)) {
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: false,
        note:
          mode === PermissionMode.DEFAULT
            ? `${cursor} cannot ask before it edits a file: it writes inside the workspace without ` +
              `asking in every mode. Session configuration is rejected; ${supported}`
            : `${cursor} does not support this permission mode. Session configuration is rejected; ${supported}`,
        shortNote: `unsupported on ${cursor}; session configuration is rejected`,
      };
    }
    if (mode === PermissionMode.BYPASS) {
      return {
        mode,
        unapproved: 'allow',
        approvalSupport,
        honored: true,
        note:
          `Nothing asks. If your Cursor team turns off Run Everything, ${cursor} still sends requests, ` +
          'and Orbit asks you.',
      };
    }
    if (mode === PermissionMode.AUTO) {
      return {
        mode,
        unapproved: 'allow',
        approvalSupport,
        honored: true,
        note:
          'Edits inside the workspace and in temporary directories run without asking and are not reviewed. ' +
          'Orbit runs every command itself without asking and asks you about other edits, MCP tools ' +
          'and web fetches.',
      };
    }
    if (mode === PermissionMode.ACCEPT_EDITS) {
      return {
        mode,
        unapproved: 'ask',
        approvalSupport,
        honored: true,
        note:
          'Edits inside the workspace and in temporary directories run without asking. Other edits, ' +
          `commands, MCP tools and web fetches ask you first, except the few ${cursor} allows on its own, ` +
          'such as `ls`.',
      };
    }
    if (mode === PermissionMode.PLAN) {
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: true,
        note:
          `${cursor} plans without writing files, and every command, edit, MCP tool and web fetch it asks ` +
          'to run is refused without asking. Orbit’s own tools run, except a write, which Plan refuses on ' +
          'every engine. If it switches itself out of Plan, ' +
          'Orbit stops the turn.',
      };
    }
    return {
      mode,
      unapproved: 'deny',
      approvalSupport,
      honored: false,
      note:
        `Commands, MCP tools, web fetches and other edits that would ask are refused without asking, but ${cursor} ` +
        'edits files inside the workspace and in temporary directories without asking in every mode, so those ' +
        'edits still run.',
      shortNote: 'partly enforced, edits inside the workspace still run',
    };
  }

  // Bypass on a runner deployed as root. Unlike every other unhonored mode here this one is not a
  // difference of degree: the CLI refuses to start at all, so the session produces nothing. It runs
  // as Auto instead, or as Default on a model with no Auto (normalizeBuiltinPermissionMode), which is
  // disclosed here rather than hidden, on the same terms as Auto below.
  if (!permissionModeAvailableOnRunner(mode, runsAsRoot)) {
    const refused = 'This runner is deployed as root, and Claude Code refuses Bypass under root.';
    if (model !== undefined && !autoAvailable(provider, model, false, modelCatalog)) {
      return {
        mode,
        unapproved: 'ask',
        approvalSupport,
        honored: false,
        note:
          `${refused} This model has no Auto, so the session runs as Default instead: you are asked ` +
          'before an action nobody pre-approved.',
        shortNote: 'unavailable on a root runner',
      };
    }
    return {
      mode,
      unapproved: 'allow',
      approvalSupport,
      honored: false,
      note: `${refused} The session runs as Auto instead, which runs without stopping for a person.`,
      shortNote: 'unavailable on a root runner',
    };
  }

  // Auto on a Claude model that does not have it. The session runs as Default instead
  // (normalizeBuiltinPermissionMode), which asks — so this is a safe degradation, and it is
  // disclosed rather than hidden: the mode is the account's stored intent and starts applying the
  // moment the session moves to a model that has it, exactly like every other unhonored mode here.
  if (
    mode === PermissionMode.AUTO &&
    model !== undefined &&
    !autoAvailable(provider, model, false, modelCatalog)
  ) {
    return {
      mode,
      unapproved: 'ask',
      approvalSupport,
      honored: false,
      // Deliberately names no models. Which ones have Auto is the installed CLI's answer and
      // changes with it — the old copy ("Auto needs Opus 5, Fable 5 or Sonnet 5") was still being
      // shown about Opus 5.5, a model that has Auto, on a runner whose CLI would have honored it.
      note:
        'Auto is not available on this model. The session runs as Default instead, so you are ' +
        'asked before an action nobody pre-approved.',
      shortNote: 'not available on this model, runs as Default',
    };
  }

  // Codex enforces the ask-me modes (approvals bridged to the same card) but NOT Don't Ask: it is
  // never handed an allowlist, so fail-closed autonomy would deny every command in the mode agents
  // default to. Approvals therefore stay off there and unapproved actions run.
  if (provider === AgentProvider.CODEX && !ASK_MODES.has(mode) && !ALLOW_MODES.has(mode)) {
    return {
      mode,
      unapproved: 'allow',
      approvalSupport,
      honored: false,
      note:
        "Don't Ask is not enforced on Codex: it takes no allowlist, so approvals stay off and " +
        'actions you have not pre-approved still run.',
      shortNote: 'not enforced here, everything is allowed',
    };
  }

  if (ALLOW_MODES.has(mode)) {
    return { mode, unapproved: 'allow', approvalSupport, honored: true };
  }

  if (ASK_MODES.has(mode)) {
    if (approvalSupport === 'none') {
      // OpenCode: no way to ask, so an unapproved action is refused rather than waved through.
      return {
        mode,
        unapproved: 'deny',
        approvalSupport,
        honored: false,
        note:
          'This runtime cannot ask for approval, so actions you have not pre-approved are ' +
          'denied instead of prompting you.',
        shortNote: 'not enforced here, unapproved actions are denied',
      };
    }
    return {
      mode,
      unapproved: 'ask',
      approvalSupport,
      honored: true,
      ...(approvalSupport === 'partial'
        ? {
            note:
              provider === AgentProvider.CODEX
                ? 'Codex asks before running commands and applying patches; commands it considers ' +
                  'safe and read-only run without asking.'
                : 'This runtime decides which tools warrant a prompt; the ones it considers safe ' +
                  'run without asking.',
          }
        : {}),
    };
  }

  // Don't Ask: fail-closed autonomy. Every remaining runtime implements it as a refusal.
  return {
    mode,
    unapproved: 'deny',
    approvalSupport,
    honored: true,
    ...(approvalSupport === 'partial'
      ? { note: 'Tools this runtime considers safe still run without a prompt.' }
      : {}),
  };
}
