/** The operating system a runner process names on every request (src/runner-go/transport.go): Go's
 *  runtime.GOOS — `linux`, `darwin`, `windows`. Absent from a runner older than the header. */
export const RUNNER_OS_HEADER = 'x-orbit-runner-os';

/** How that OS is kept in Runner.capabilities, beside the protocol and `provider:` declarations. */
const OS_PREFIX = 'os:';

/** An OS name as GOOS spells one. Anything else is not a claim about the machine. */
const OS_NAME = /^[a-z0-9]{1,32}$/;

/**
 * Replace the OS declaration with what this heartbeat's header says, as the provider declarations
 * are replaced: the snapshot belongs to the process sending it, so a header that is absent — an
 * older runner — or not an OS name clears it rather than leaving the last one standing.
 */
export function withRunnerOs(capabilities: readonly string[], header?: string | string[]): string[] {
  const value = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase() ?? '';
  return [
    ...capabilities.filter((capability) => !capability.startsWith(OS_PREFIX)),
    ...(OS_NAME.test(value) ? [`${OS_PREFIX}${value}`] : []),
  ];
}

/** The operating system a runner last reported, or null for one that has not said. */
export function runnerOs(capabilities?: readonly string[]): string | null {
  const declared = capabilities?.find((capability) => capability.startsWith(OS_PREFIX));
  return declared ? declared.slice(OS_PREFIX.length) : null;
}

/** A tool the runner looked for on its machine (RunnerHeartbeatRequest.hostTools), kept beside the OS: found, or not. */
const TOOL_PREFIX = 'tool:';
const NO_TOOL_PREFIX = 'no-tool:';
const TOOL_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Replace the tool declarations with what this heartbeat's body says; one without them, or not a map, clears them. */
export function withRunnerTools(capabilities: readonly string[], tools?: unknown): string[] {
  const reported = tools && typeof tools === 'object' && !Array.isArray(tools) ? Object.entries(tools) : [];
  return [
    ...capabilities.filter((capability) => !capability.startsWith(TOOL_PREFIX) && !capability.startsWith(NO_TOOL_PREFIX)),
    ...reported
      .filter(([name, found]) => TOOL_NAME.test(name) && typeof found === 'boolean')
      .slice(0, 64)
      .map(([name, found]) => `${found ? TOOL_PREFIX : NO_TOOL_PREFIX}${name}`)
      .sort(),
  ];
}

/** The tools a runner last said its machine has and lacks, or null for one that has not said. */
export function runnerTools(capabilities: readonly string[]): { has: string[]; lacks: string[] } | null {
  const named = (prefix: string) => capabilities.filter((c) => c.startsWith(prefix)).map((c) => c.slice(prefix.length));
  const [has, lacks] = [named(TOOL_PREFIX), named(NO_TOOL_PREFIX)];
  return has.length + lacks.length > 0 ? { has, lacks } : null;
}
