// Orbit's fail-closed gate for PI (@earendil-works/pi-coding-agent), loaded with
// `--no-extensions -e <this file> -e builtin:mcp -e builtin:codemode` (docs/pi-runtime-contract.md §2–§6).
//
// The runner is the one policy authority. This extension only:
//   - announces that it loaded (a fire-and-forget `orbit-gate` status; never a dialog in session_start,
//     which deadlocks PI before its stdin reader is attached, §3.2);
//   - refuses any file tool on a hidden directory (the session's PI_CODING_AGENT_DIR and the runner's
//     own PI configuration), symlinks resolved;
//   - asks the runner about every other tool call, codemode's inner calls included, as a `select` dialog
//     whose title is the call as JSON — "allow_once" runs it, anything else blocks it, and a cancelled
//     dialog (the runner cancels every pending one before an abort, §3.4) blocks it too;
//   - replaces `bash` with one whose environment is scrubbed of secrets and PI's own variables and, in
//     Auto, which runs through Orbit's sandbox helper as a direct child of this process (§4);
//   - reports each user message PI claims into a run (a prompt or a queued steer) as an
//     `orbit-claim-receipt` status, which is what acknowledges a steer (§6.3);
//   - registers Orbit's MCP server and the session's own servers (§5).
// Any failure to load throws, which makes PI exit before it reads a command (§3.1).

import { createBashToolDefinition, createPowerShellToolDefinition, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawn } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";

type GateConfig = {
	protocol: string;
	nonce: string;
	hidden: string[];
	readOnly: boolean;
	scrubEnv: string[];
	scrubPrefixes: string[];
	pathDrop: string[];
	autoBash?: { helper: string; config: string } | null;
	mcpServers?: Record<string, Record<string, unknown>> | null;
};

const PROTOCOL = "orbit-pi-gate/v1";
// Tools whose `path` names what they touch.
const PATH_TOOLS = new Set(["read", "write", "edit", "grep", "find", "ls"]);
const SEARCH_TOOLS = new Set(["grep", "find", "ls"]);
const HIDDEN_REFUSAL = "Blocked by Orbit gate: access to PI_CODING_AGENT_DIR is forbidden";

function loadConfig(): GateConfig {
	const path = process.env.ORBIT_PI_GATE;
	if (!path) {
		throw new Error("orbit-gate: ORBIT_PI_GATE is not set");
	}
	const config = JSON.parse(readFileSync(path, "utf8")) as GateConfig;
	if (config.protocol !== PROTOCOL || typeof config.nonce !== "string" || !Array.isArray(config.hidden)) {
		throw new Error("orbit-gate: unsupported gate configuration");
	}
	return config;
}

const caseInsensitive = process.platform === "darwin" || process.platform === "win32";

function fold(path: string): string {
	return caseInsensitive ? path.toLowerCase() : path;
}

// canonical resolves every link on the way to path, through its deepest existing ancestor.
function canonical(path: string): string {
	const rest: string[] = [];
	let current = path;
	for (;;) {
		try {
			const real = realpathSync(current);
			return rest.length > 0 ? join(real, ...rest.reverse()) : real;
		} catch {
			const parent = dirname(current);
			if (parent === current) {
				return path;
			}
			rest.push(basename(current));
			current = parent;
		}
	}
}

function within(root: string, path: string): boolean {
	const r = fold(root);
	const p = fold(path);
	return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

// resolveInput resolves a tool's path the way PI's own tools do: an @ prefix dropped, ~ expanded, Unicode
// spaces read as spaces, relative to the session's working directory.
function resolveInput(cwd: string, raw: string): string {
	let path = raw.replace(/[   -   　]/g, " ");
	if (path.startsWith("@")) {
		path = path.slice(1);
	}
	if (path === "~") {
		path = homedir();
	} else if (path.startsWith("~/") || path.startsWith("~\\")) {
		path = join(homedir(), path.slice(2));
	}
	return resolve(cwd, path);
}

function userText(message: { content?: unknown }): string {
	const content = message.content;
	if (typeof content === "string") {
		return content;
	}
	if (!Array.isArray(content)) {
		return "";
	}
	return content
		.filter((part) => part && typeof part === "object" && (part as { type?: string }).type === "text")
		.map((part) => String((part as { text?: unknown }).text ?? ""))
		.join("");
}

export default function orbitGate(pi: ExtensionAPI) {
	const config = loadConfig();
	const hiddenRoots = new Set<string>();
	for (const root of config.hidden) {
		hiddenRoots.add(resolve(root));
		hiddenRoots.add(canonical(resolve(root)));
	}
	const hidden = (path: string, search: boolean) => {
		const real = canonical(path);
		for (const root of hiddenRoots) {
			if (within(root, path) || within(root, real) ||
				(search && (within(path, root) || within(real, root)))) {
				return true;
			}
		}
		return false;
	};

	const scrub = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
		const out: NodeJS.ProcessEnv = { ...env };
		for (const key of Object.keys(out)) {
			const upper = key.toUpperCase();
			if (config.scrubEnv.includes(upper) || config.scrubPrefixes.some((prefix) => upper.startsWith(prefix))) {
				delete out[key];
			}
		}
		const pathKey = Object.keys(out).find((key) => key.toLowerCase() === "path") ?? "PATH";
		const drop = new Set(config.pathDrop.map((entry) => fold(resolve(entry))));
		if (out[pathKey]) {
			out[pathKey] = out[pathKey]!
				.split(delimiter)
				.filter((entry) => entry !== "" && !drop.has(fold(resolve(entry))))
				.join(delimiter);
		}
		return out;
	};
	const spawnHook = (context: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => ({
		command: context.command,
		cwd: context.cwd,
		env: scrub(context.env),
	});

	// In Auto, every command runs through `orbit internal-auto-bash`, spawned directly by this process: the
	// runner's grant broker accepts an escape only from a helper whose parent is the PI process it pinned.
	// The conversation is the tool call's id, so an owner's one-shot escape grant fits exactly one call.
	const autoBash = config.autoBash ?? null;
	const autoOperations = (conversation: string) => ({
		exec: (
			command: string,
			cwd: string,
			options: { onData: (data: Buffer) => void; signal?: AbortSignal; timeout?: number; env?: NodeJS.ProcessEnv },
		) =>
			new Promise<{ exitCode: number | null }>((done, fail) => {
				if (!autoBash) {
					fail(new Error("Orbit's Auto sandbox is not configured"));
					return;
				}
				if (options.signal?.aborted) {
					fail(new Error("aborted"));
					return;
				}
				const child = spawn(autoBash.helper, ["internal-auto-bash", autoBash.config, conversation, command], {
					cwd,
					env: options.env ?? scrub(process.env),
					detached: process.platform !== "win32",
					stdio: ["ignore", "pipe", "pipe"],
					windowsHide: true,
				});
				let timedOut = false;
				const kill = () => {
					if (!child.pid) {
						return;
					}
					try {
						process.kill(-child.pid, "SIGKILL");
					} catch {
						try {
							child.kill("SIGKILL");
						} catch {
							// already gone
						}
					}
				};
				const timer =
					options.timeout && options.timeout > 0
						? setTimeout(() => {
								timedOut = true;
								kill();
							}, options.timeout * 1000)
						: undefined;
				options.signal?.addEventListener("abort", kill, { once: true });
				const cleanup = () => {
					if (timer) {
						clearTimeout(timer);
					}
					options.signal?.removeEventListener("abort", kill);
				};
				child.stdout?.on("data", options.onData);
				child.stderr?.on("data", options.onData);
				child.once("error", (error) => {
					cleanup();
					fail(error);
				});
				child.once("close", (code, signal) => {
					cleanup();
					if (options.signal?.aborted) {
						fail(new Error("aborted"));
					} else if (timedOut) {
						fail(new Error(`timeout:${options.timeout}`));
					} else {
						done({ exitCode: code ?? (signal ? 128 + (osConstants.signals[signal] ?? 0) : 1) });
					}
				});
			}),
	});

	const bash = createBashToolDefinition(process.cwd(), { exposeSessionEnvironment: false, spawnHook });
	pi.registerTool({
		...bash,
		async execute(toolCallId, params, signal, onUpdate, ctx) {
			const tool = createBashToolDefinition(ctx?.cwd || process.cwd(), {
				exposeSessionEnvironment: false,
				spawnHook,
				operations: autoBash ? autoOperations(toolCallId) : undefined,
			});
			return tool.execute(toolCallId, params, signal, onUpdate, ctx);
		},
	});
	if (process.platform === "win32") {
		pi.registerTool(createPowerShellToolDefinition(process.cwd(), { exposeSessionEnvironment: false, spawnHook }));
	}

	for (const [name, server] of Object.entries(config.mcpServers ?? {})) {
		pi.registerMcpServer(name, server as never);
	}

	pi.on("session_start", (_event, ctx) => {
		ctx.ui.setStatus(
			"orbit-gate",
			JSON.stringify({
				protocol: PROTOCOL,
				nonce: config.nonce,
				pid: process.pid,
				mode: ctx.mode,
				hasUI: ctx.hasUI,
				sessionId: ctx.sessionManager.getSessionId(),
			}),
		);
	});

	pi.registerCommand("orbit-gate-ping", {
		description: "Orbit gate liveness check",
		handler: async (args, ctx) => {
			ctx.ui.notify(`ORBIT_GATE_PONG:${String(args ?? "").trim()}`, "info");
		},
	});

	let turnSeq = 0;
	pi.on("message_start", (event, ctx) => {
		const message = event.message as { role?: string; content?: unknown; timestamp?: number };
		if (message?.role !== "user") {
			return;
		}
		turnSeq += 1;
		ctx.ui.setStatus(
			"orbit-claim-receipt",
			JSON.stringify({
				kind: "orbit_input_claim_receipt",
				sessionId: ctx.sessionManager.getSessionId(),
				turnSeq,
				timestamp: message.timestamp ?? Date.now(),
				text: userText(message),
			}),
		);
	});

	pi.on("tool_call", async (event, ctx) => {
		const name = event.toolName;
		const input = (event.input ?? {}) as Record<string, unknown>;
		const search = SEARCH_TOOLS.has(name);
		let path: string | undefined;
		if (PATH_TOOLS.has(name) && (search || typeof input.path === "string")) {
			path = resolveInput(ctx.cwd, typeof input.path === "string" ? input.path : ".");
			if (hidden(path, search)) {
				return { block: true, reason: HIDDEN_REFUSAL };
			}
		}
		if (config.readOnly && name !== "read") {
			return { block: true, reason: "Blocked by Orbit gate: this read-only SubAgent only reads files" };
		}
		if (!ctx.hasUI) {
			return { block: true, reason: "Blocked by Orbit gate: nobody can decide this call" };
		}
		const annotations = pi.getAllTools().find((tool) => tool.name === name)?.annotations;
		const request = {
			kind: "orbit_tool_call",
			toolCallId: event.toolCallId,
			parentToolCallId: (event as { parentToolCallId?: string }).parentToolCallId ?? null,
			toolName: name,
			input,
			path: path ?? null,
			cwd: ctx.cwd,
			readOnlyHint: annotations?.readOnlyHint === true,
		};
		let choice: string | undefined;
		try {
			choice = await ctx.ui.select(JSON.stringify(request), ["allow_once", "deny"]);
		} catch {
			choice = undefined;
		}
		if (choice === "allow_once") {
			return undefined;
		}
		if (typeof choice === "string" && choice.startsWith("deny:")) {
			return { block: true, reason: choice.slice("deny:".length).trim() || "Denied by Orbit gate" };
		}
		return { block: true, reason: `Denied by Orbit gate (choice=${choice ?? "cancelled"})` };
	});
}
