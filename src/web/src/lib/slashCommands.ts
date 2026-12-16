export type ComposerSlashItemType = 'command' | 'skill' | 'local';

export interface ComposerSlashItem {
  name: string;
  description?: string | null;
  type?: ComposerSlashItemType;
  /** The engine that owns this item, as the runner reports it. Absent runner assets are legacy
   *  Claude entries. */
  provider?: string | null;
  workspaceId?: string | null;
  /** Registered by the runtime itself (built-in skill, plugin skill, namespaced
   *  command) rather than found on disk — sorted below the user's own assets. */
  builtin?: boolean;
}

export interface LocalStatusSnapshot {
  surface: string;
  runnerName?: string | null;
  runnerOnline?: boolean;
  activeSessions?: number | null;
  maxConcurrent?: number | null;
  sessionTitle?: string | null;
  sessionStatus?: string | null;
  workspaceName?: string | null;
  /** The CLI the session runs on, by its name. */
  engine?: string | null;
  /** The credential it spends — a key on any of the engines that run it, an engine's own sign-in. */
  provider?: string | null;
  model?: string | null;
  permissionMode?: string | null;
  effort?: string | null;
  /** Whether this session runs in Claude Code's fast lane. Undefined/false on every session that
   *  cannot have one, which is why the row below is only added when it is on. */
  fastMode?: boolean | null;
  contextTokens?: number | null;
  contextWindow?: number | null;
  planUsageLabel?: string | null;
  planUsagePercent?: number | null;
}

export interface LocalStatusRow {
  label: string;
  value: string;
}

export const LOCAL_SLASH_ITEMS: ComposerSlashItem[] = [
  {
    name: 'status',
    description: 'Show local session and runner status',
    type: 'local',
  },
];

export function slashToken(text: string): string | null {
  return /(?:^|\s)\/(\S*)$/.exec(text)?.[1] ?? null;
}

// A command name is a single bare word: commands and skills are discovered from filenames
// (`commands/<name>.md`, `skills/<name>/SKILL.md`), so a separator can never appear inside one.
// Text that merely starts with a slash — an absolute path (`/tmp/foo 删掉吧`), a comment
// (`// TODO`), a regex — is prose, and must send as-is instead of tripping the
// unsupported-command guard. A bare `/` still reports the empty name so the guard can ask
// for a command to be picked.
const COMMAND_WORD = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)?(?:\s|$)/;

export function slashCommandName(text: string): string | null {
  const m = COMMAND_WORD.exec(text.trim());
  return m ? (m[1] ?? '') : null;
}

export function isLocalSlashCommand(name: string): boolean {
  return LOCAL_SLASH_ITEMS.some((it) => it.name.toLowerCase() === name.toLowerCase());
}

/** Codex, OpenCode, Antigravity and DeepSeek Harness take slash-prefixed text as an ordinary
 *  runtime prompt and have no runner slash registry (agy is started with `--disable-slash-commands`,
 *  since its own command handler ends a stream-json session); Kimi exposes commands and skills
 *  through ACP. Asked of the session's engine, never of its provider: a key on Codex's protocol runs
 *  on Codex, and a DeepSeek key on Claude Code has Claude Code's commands. */
export function supportsRunnerSlashAssets(engine?: string | null): boolean {
  return engine !== 'codex' && engine !== 'opencode' && engine !== 'antigravity' && engine !== 'dsh' && engine !== 'grok' && engine !== 'pi';
}

/** Match one runner-owned slash asset to the session's engine. Untagged assets come from older
 *  runners and therefore belong to Claude Code. Kimi Code and Cursor CLI list their own, which the
 *  runner reports as the CLI announces them over ACP (Cursor's `available_commands_update`), tagged
 *  with the engine: a session on either sees only its own engine's. */
export function slashAssetMatchesEngine(
  assetEngine: string | null | undefined,
  engine: string | null | undefined,
): boolean {
  if (!supportsRunnerSlashAssets(engine)) return false;
  if (engine === 'kimi' || engine === 'cursor') return assetEngine === engine;
  return !assetEngine || assetEngine === 'claude';
}

export function slashMatches(
  items: ComposerSlashItem[],
  token: string | null,
  scope: 'command' | 'skill' | null,
): ComposerSlashItem[] {
  if (token === null) return [];
  const q = token.toLowerCase();
  return items
    .filter((it) => {
      if (scope !== null && it.type !== scope) return false;
      return q === '' || it.name.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const pa = a.name.toLowerCase().startsWith(q) ? 0 : 1;
      const pb = b.name.toLowerCase().startsWith(q) ? 0 : 1;
      // The CLI's own registry is large (40+ built-ins); keep the user's commands and
      // skills on top so a bare `/` still opens on what they wrote.
      const ba = a.builtin ? 1 : 0;
      const bb = b.builtin ? 1 : 0;
      return pa - pb || ba - bb || a.name.localeCompare(b.name);
    })
    .slice(0, 50);
}

export function pickSlash(text: string, name: string): string {
  return text.replace(/(^|\s)\/\S*$/, `$1/${name} `);
}

export function openSlash(text: string): string {
  return text === '' || /\s$/.test(text) ? `${text}/` : `${text} /`;
}

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return `${n}`;
}

export function localStatusRows(s: LocalStatusSnapshot): LocalStatusRow[] {
  const rows: LocalStatusRow[] = [{ label: 'Surface', value: s.surface }];
  if (s.runnerName) {
    const status = s.runnerOnline === false ? 'offline' : 'online';
    const slots =
      typeof s.activeSessions === 'number' && typeof s.maxConcurrent === 'number'
        ? `, ${s.activeSessions}/${s.maxConcurrent} slots`
        : '';
    rows.push({ label: 'Runner', value: `${s.runnerName} (${status}${slots})` });
  }
  rows.push({
    label: 'Session',
    value: s.sessionTitle
      ? `${s.sessionTitle}${s.sessionStatus ? ` (${s.sessionStatus})` : ''}`
      : 'New session draft',
  });
  if (s.workspaceName) rows.push({ label: 'Workspace', value: s.workspaceName });
  if (s.engine) rows.push({ label: 'Engine', value: s.engine });
  if (s.provider) rows.push({ label: 'Provider', value: s.provider });
  if (s.model) rows.push({ label: 'Model', value: s.model });
  if (s.permissionMode) rows.push({ label: 'Permission', value: s.permissionMode });
  rows.push({ label: 'Reasoning', value: s.effort || 'Default' });
  // Only when it is on. Off is what every session that has no fast lane at all also reads as, so
  // a row saying so would appear on Codex, on Kimi and on every Claude model without one — a
  // setting named where it does not exist.
  if (s.fastMode) rows.push({ label: 'Fast mode', value: 'on' });

  const contextTokens = Math.max(0, s.contextTokens ?? 0);
  const contextWindow = Math.max(0, s.contextWindow ?? 0);
  if (contextTokens > 0 && contextWindow > 0) {
    const pct = Math.min(100, Math.round((contextTokens / contextWindow) * 100));
    rows.push({
      label: 'Context',
      value: `${pct}% (${fmtTokens(contextTokens)} / ${fmtTokens(contextWindow)} tokens)`,
    });
  } else if (contextTokens > 0) {
    // Occupancy without a window: the count is measured and worth showing, the percentage would
    // be against a number nobody reported.
    rows.push({ label: 'Context', value: `${fmtTokens(contextTokens)} tokens (window not reported)` });
  } else {
    rows.push({ label: 'Context', value: 'not reported yet' });
  }

  if (typeof s.planUsagePercent === 'number') {
    rows.push({
      label: 'Plan usage',
      value: `${s.planUsageLabel || 'Primary limit'} ${Math.round(s.planUsagePercent)}%`,
    });
  } else {
    rows.push({ label: 'Plan usage', value: 'not reported' });
  }
  return rows;
}
