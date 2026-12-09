import type { PermissionRule } from './dto';

// Shared rather than client-side because the same decomposition has to run twice, at two ends
// of a rule's life: once in the client that DERIVES a rule from a command a human approved, and
// once in the control plane that decides whether a later command is COVERED by that rule. Two
// implementations would drift, and a drift here means a rule quietly grants something other than
// what it was created from.

const SHELL_WRAPPER_PROGRAMS = new Set([
  'bash',
  '/bin/bash',
  '/usr/bin/bash',
  'sh',
  '/bin/sh',
  '/usr/bin/sh',
  'zsh',
  '/bin/zsh',
  '/usr/bin/zsh',
]);

/** The shells a Windows line can hand code to (`powershell -Command …`, `cmd /c …`), named as `programName` reads them. */
const WINDOWS_SHELLS = new Set(['powershell', 'pwsh', 'cmd']);

/** The name a program word runs: its last path element, in lower case and without `.exe`, so that `Node.exe` and
 * `C:\Windows\System32\cmd.exe` are `node` and `cmd`, which they are on Windows. */
function programName(program: string): string {
  const name = program.slice(Math.max(program.lastIndexOf('/'), program.lastIndexOf('\\')) + 1).toLowerCase();
  return name.endsWith('.exe') ? name.slice(0, -'.exe'.length) : name;
}

/** A wrapper prefix is never a useful standing grant: `/bin/bash:*` covers every command that
 * the wrapper may execute, and `powershell:*` every one a Windows shell may. Keep this predicate shared with the
 * server so old or hand-written rules cannot recreate the broad grant that the clients refuse to derive. */
export function isBashShellWrapperPrefix(prefix: string): boolean {
  return SHELL_WRAPPER_PROGRAMS.has(prefix.trim()) || WINDOWS_SHELLS.has(programName(prefix.trim()));
}

const COMMAND_KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', 'time', 'coproc']);

/** A shell keyword that a command follows is no program, and a rule naming one would not narrow
 * anything: `do:*` covers every command a loop runs. Shared for the same reason as the wrapper check
 * above. `do echo:*` is another matter: it names the program. */
export function isBashCommandKeyword(prefix: string): boolean {
  return COMMAND_KEYWORDS.has(prefix.trim());
}

/** Whether one command segment invokes a shell with `-c`/`-lc`-style command execution. */
export function isBashShellWrapperCommand(segment: string): boolean {
  const toks = segment.trim().split(/\s+/);
  let i = 0;
  while (i < toks.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i])) i++;
  const program = toks[i];
  if (!program || !isBashShellWrapperPrefix(program)) return false;
  // A Windows shell given anything at all: its options are spelled many ways (-c, -Command, -enc, /c, /k).
  if (WINDOWS_SHELLS.has(programName(program))) return toks[i + 1] !== undefined;
  const option = toks[i + 1];
  return option === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(option ?? '');
}

/** What ends a word without being part of the next one, apart from the separators that end a segment. */
const WORD_BREAKS = new Set([' ', '\t', '&', '(', ')', '<', '>']);

/** Text in a comment that a reader who does not take `#` as a comment would act on. */
const ACTIVE_IN_A_COMMENT = /[;&|<>()$`'"\\]/;

/** Characters JS counts as space or as nothing, while a shell takes them as part of a word. */
const NOT_A_SHELL_SPACE = /[\x00-\x08\x0b-\x1f\x7f\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

/** What ends the word after `<<`: what ends any word, and the separators. */
const HEREDOC_WORD_ENDS = new Set([...WORD_BREAKS, ';', '|', '\n']);

type Heredoc = { delimiter: string; stripTabs: boolean; quoted: boolean };

/**
 * The heredoc whose `<<` or `<<-` is at `start`, and the index just past its word, or null when no word
 * follows, which is a syntax error. The delimiter is the word with its quoting removed. A form this
 * does not read exactly, such as `$'EOF'`, gets a delimiter no real line equals, so the rest of the
 * command counts as body: too much body only means asking again, while a body ended too early would
 * remember its text as a grant.
 */
function readHeredoc(cmd: string, start: number): (Heredoc & { end: number }) | null {
  let i = start + 2;
  const stripTabs = cmd[i] === '-';
  if (stripTabs) i++;
  while (cmd[i] === ' ' || cmd[i] === '\t') i++;
  const wordStart = i;
  let delimiter = '';
  let quoted = false;
  while (i < cmd.length && !HEREDOC_WORD_ENDS.has(cmd[i])) {
    const c = cmd[i++];
    if (c === "'" || c === '"') {
      const close = cmd.indexOf(c, i);
      const end = close < 0 ? cmd.length : close;
      delimiter += cmd.slice(i, end);
      i = end + 1;
      quoted = true;
    } else if (c === '\\') {
      delimiter += cmd[i++] ?? '';
      quoted = true;
    } else {
      delimiter += c;
    }
  }
  return i === wordStart ? null : { delimiter, stripTabs, quoted, end: i };
}

/**
 * Where the bodies of these heredocs end, reading from the line at `start`: just past the last one's
 * terminator, or at the end of the command when a terminator never comes, which a shell also accepts.
 * Unless the delimiter is quoted, a backslash escapes in the body, so a backslash-newline joins two
 * lines. Whether what it joins can terminate depends on the shell (bash and zsh yes, dash no), so
 * nothing past such a line can be told from body: too much body again.
 */
function endOfHeredocBodies(cmd: string, start: number, heredocs: Heredoc[]): number {
  let i = start;
  for (const { delimiter, stripTabs, quoted } of heredocs) {
    const terminates = (text: string) => (stripTabs ? text.replace(/^\t+/, '') : text) === delimiter;
    for (;;) {
      if (i >= cmd.length) return cmd.length;
      const lineStart = i;
      while (i < cmd.length && cmd[i] !== '\n') {
        i += !quoted && cmd[i] === '\\' ? 2 : 1;
      }
      const line = cmd.slice(lineStart, i);
      i++;
      if (terminates(line)) break;
      if (terminates(line.replace(/\\\n/g, ''))) return cmd.length;
    }
  }
  return i;
}

/**
 * Where the command substitution whose body starts at `start` ends: just past the `)` that closes a
 * `$(` (`backtick` false) or the backtick that closes one (`backtick` true), or at the end of the
 * command when nothing closes it. Quotes and nested substitutions inside are read so an operator or
 * paren in them does not end it early. Best-effort, like the rest of this file.
 */
function endOfSubstitution(cmd: string, start: number, backtick: boolean): number {
  let depth = 1;
  let i = start;
  while (i < cmd.length) {
    const c = cmd[i];
    if (c === '\\') {
      i += 2;
    } else if (backtick) {
      if (c === '`') return i + 1;
      i++;
    } else if (c === "'") {
      const close = cmd.indexOf("'", i + 1);
      i = close < 0 ? cmd.length : close + 1;
    } else if (c === '"') {
      i++;
      while (i < cmd.length && cmd[i] !== '"') {
        if (cmd[i] === '\\') i += 2;
        else if (cmd[i] === '$' && cmd[i + 1] === '(') i = endOfSubstitution(cmd, i + 2, false);
        else if (cmd[i] === '`') i = endOfSubstitution(cmd, i + 1, true);
        else i++;
      }
      i++;
    } else if (c === '`') {
      i = endOfSubstitution(cmd, i + 1, true);
    } else if (c === '(') {
      depth++;
      i++;
    } else if (c === ')') {
      if (--depth === 0) return i + 1;
      i++;
    } else {
      i++;
    }
  }
  return cmd.length;
}

/** Where a command substitution opens at `i`, as the index its body starts at, or -1. `$((` is arithmetic. */
function substitutionBodyAt(cmd: string, i: number): number {
  if (cmd[i] === '`') return i + 1;
  return cmd[i] === '$' && cmd[i + 1] === '(' && cmd[i + 2] !== '(' ? i + 2 : -1;
}

/**
 * One pass over a shell line, by the rules that decide where a shell ends a command: nothing escapes
 * inside single quotes, a backslash escapes in double quotes and outside them, a `#` where a word
 * could start runs to the end of the line, and a heredoc's body runs from the next newline to its
 * terminator. `readable` is false when the line can be taken two ways, which a caller deciding whether
 * a rule covers it has to read as "ask".
 */
function scanBashLine(cmd: string, forRules = false): { segments: string[]; heads: string[]; readable: boolean } {
  const segments: string[] = [];
  const heads: string[] = [];
  let cur = '';
  // Where in `cur` each command substitution sits, so `heads` can show the segment without them.
  let substitutions: Array<[number, number]> = [];
  let quote: '"' | "'" | "$'" | null = null;
  let readable = true;
  let atWordStart = true;
  let openBraces = 0;
  let heredocs: Heredoc[] = [];
  let inArithmetic = false;
  const endSegment = () => {
    segments.push(cur);
    let head = cur;
    for (const [from, to] of [...substitutions].reverse()) head = head.slice(0, from) + '$_' + head.slice(to);
    heads.push(head);
    substitutions = [];
    cur = '';
    atWordStart = true;
    openBraces = 0;
    inArithmetic = false;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (quote === "'") {
      cur += c;
      if (c === "'") {
        quote = null;
        // Closes here, but stays open in a shell that escapes inside single quotes.
        if (cmd[i - 1] === '\\') readable = false;
      }
      continue;
    }
    const body = forRules && quote !== "$'" ? substitutionBodyAt(cmd, i) : -1;
    if (body >= 0) {
      // For a rule, a command substitution runs a second command to build this one: one piece of
      // this sub-command, never split at what it holds, and no rule is taken from inside it. Anyone
      // else keeps splitting inside it, so a deny pattern still sees the commands it runs.
      const end = endOfSubstitution(cmd, body, cmd[i] === '`');
      substitutions.push([cur.length, cur.length + end - i]);
      cur += cmd.slice(i, end);
      i = end - 1;
      atWordStart = false;
      readable = false;
      continue;
    }
    if (quote) {
      if (c === '\\' && i + 1 < cmd.length) {
        cur += c + cmd[++i];
        continue;
      }
      cur += c;
      if (c === quote[quote.length - 1]) quote = null;
      continue;
    }
    if (c === '\\') {
      cur += c;
      if (i + 1 === cmd.length) {
        readable = false;
        continue;
      }
      const next = cmd[++i];
      cur += next;
      // A line continuation is as if neither character were there, so the word state stays.
      if (next !== '\n') atWordStart = false;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      atWordStart = false;
      continue;
    }
    if (c === '$' && cmd[i + 1] === "'") {
      // ANSI-C quoting: unlike plain single quotes, a backslash escapes in it.
      quote = "$'";
      cur += "$'";
      i++;
      atWordStart = false;
      readable = false;
      continue;
    }
    if (c === '#' && atWordStart) {
      const newline = cmd.indexOf('\n', i);
      const end = newline < 0 ? cmd.length : newline;
      if (ACTIVE_IN_A_COMMENT.test(cmd.slice(i, end))) readable = false;
      i = end - 1;
      continue;
    }
    if (c === '<' && cmd[i + 1] === '<' && !inArithmetic) {
      if (cmd[i + 2] === '<') {
        // A here-string: its text is the word after it, on this line.
        cur += '<<<';
        i += 2;
        atWordStart = true;
        openBraces = 0;
        continue;
      }
      const heredoc = readHeredoc(cmd, i);
      if (heredoc) {
        heredocs.push(heredoc);
        cur += cmd.slice(i, heredoc.end);
        i = heredoc.end - 1;
        // The body is left out of the segments, and a program can run it or a shell expand it.
        readable = false;
        continue;
      }
    }
    if (c === ';' || c === '\n') {
      endSegment();
      if (c === '\n' && heredocs.length > 0) {
        i = endOfHeredocBodies(cmd, i + 1, heredocs) - 1;
        heredocs = [];
      }
      continue;
    }
    if ((c === '&' || c === '|') && cmd[i + 1] === c) {
      endSegment();
      i++;
      continue;
    }
    if (c === '|') {
      endSegment();
      continue;
    }
    // A subshell, or in zsh a glob qualifier, which can run code.
    if (c === '(' || c === ')' || NOT_A_SHELL_SPACE.test(c)) readable = false;
    // Between `$((` and `))` a `<<` is a shift. A bare `((` is arithmetic only in some shells, and a plain
    // `sh` takes the `<<` in it for a heredoc: too much body again.
    if (c === '(' && cmd[i - 1] === '(' && cmd[i - 2] === '$') inArithmetic = true;
    if (c === ')' && cmd[i - 1] === ')') inArithmetic = false;
    if (c === '{') openBraces++;
    if (c === '}') {
      // With no open brace in its word this is a plain character to most shells, and in zsh it can end the command.
      if (openBraces === 0) readable = false;
      else openBraces--;
    }
    cur += c;
    atWordStart = WORD_BREAKS.has(c);
    if (atWordStart) openBraces = 0;
  }
  endSegment();
  return { segments, heads, readable: readable && quote === null };
}

// Split a shell command into its top-level sub-commands at unquoted ; && || | and
// newlines, so every real command in a compound line can get its own allow rule — claude
// gates each segment separately, so remembering only the leading one (e.g. `cd`) leaves
// the rest re-prompting. Quote- and backslash-aware so an operator inside a quoted string
// stays literal (e.g. the | in grep "a\|b"), and comments and heredoc bodies are dropped.
// Best-effort, not a full shell parser.
export function bashSegments(cmd: string): string[] {
  return scanBashLine(cmd).segments;
}

/**
 * Sets a variable for what runs next, behind any keywords: `FOO=bar`, `env FOO=bar` (or `env` running
 * anything else) and the builtins that assign. No rule has seen the value, and it can change what
 * a program is (`PATH=`), what it loads (`LD_PRELOAD=`) or what it does. `env` alone only prints.
 */
const SETS_VARIABLES =
  /^(?:(?:if|then|elif|else|while|until|do|time|coproc)\s+)*(?:[A-Za-z_][A-Za-z0-9_]*=|env\s|(?:export|declare|typeset|readonly|local)(?:\s|$))/;

/**
 * `PATH` as a word, quotes and backslashes aside: the builtins that set a variable without looking like
 * an assignment (`read PATH`, `for PATH in`, `printf -v PATH`), which would change what every later
 * program in the line is. `$PATH` only reads it.
 */
const NAMES_PATH = /(?:^|[^$\w]|-v)PATH(?!\w)/;
const QUOTING = /\\\n|['"\\]/g;

/**
 * The sub-commands of a line, or null when what it runs cannot be told from them: `bashSegments`
 * for the question "is this line covered by a rule?", which has to answer "ask" whenever it is unsure.
 * That is why an assignment is unreadable here though `bashPrefix` skips it: a rule remembered from
 * `FOO=bar git diff` names `git diff`, and covers it without the assignment.
 */
export function readableBashSegments(cmd: string): string[] | null {
  const { segments, readable } = scanBashLine(cmd.replace(/^[ \t\n]+|[ \t\n]+$/g, ''));
  if (!readable) return null;
  const setsVariables = (segment: string) =>
    SETS_VARIABLES.test(segment.trim()) || NAMES_PATH.test(segment.replace(QUOTING, ''));
  return segments.some(setsVariables) ? null : segments;
}

// The leading command word(s) of one sub-command, to auto-allow as "same kind" — claude
// then matches future calls against `Bash(<prefix>:*)`. Skip FOO=bar env assignments,
// take the program word, and add one following sub-command word when it looks like one
// (not a flag/path/operator), so `git commit -m x` → "git commit" and `ls -la` → "ls".
export function bashPrefix(segment: string): string | null {
  const toks = segment.trim().split(/\s+/);
  let i = 0;
  while (i < toks.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i])) i++;
  const prog = toks[i];
  if (!prog || !/^[A-Za-z./_-][\w./-]*$/.test(prog)) return null; // not a clean program word
  const next = toks[i + 1];
  return next && /^[A-Za-z][\w-]*$/.test(next) ? `${prog} ${next}` : prog;
}

/** Words that lead a command without being its program: what follows them is judged instead. */
const LEADING_KEYWORDS = new Set([...COMMAND_KEYWORDS, 'fi', 'done', 'esac', '!', '{', '}']);

/** Words that open a construct whose next word is a name or a pattern, not a program to run. */
const CONSTRUCT_HEADERS = new Set(['for', 'select', 'case', 'function']);

/**
 * Programs whose second word picks what they do, so a rule keeps it: `git status:*`, not `git:*`. For
 * any other program the second word is an argument (`ls OrbitKitTests`, `echo APPLIED_OK`), and a rule
 * naming it would cover only that one call. One of these with no clean second word (`git -C x diff`)
 * remembers nothing: `git:*` would cover `git push` too.
 */
const SUBCOMMAND_PROGRAMS = new Set([
  'git', 'gh', 'npm', 'pnpm', 'yarn', 'bun', 'npx', 'deno', 'node-gyp',
  'docker', 'podman', 'kubectl', 'helm', 'terraform', 'gcloud', 'aws', 'az',
  'go', 'cargo', 'rustup', 'swift', 'xcrun', 'dotnet', 'mvn', 'gradle', 'gradlew', 'flutter', 'adb',
  'pip', 'pip3', 'uv', 'poetry', 'conda', 'brew', 'apt', 'apt-get',
  'systemctl', 'launchctl', 'defaults', 'make', 'orbit',
]);

/**
 * Programs that change files or the environment, or run whatever they are given. A standing grant for
 * one (`cp:*`, `export:*`) covers every later call of it, wherever it writes, while the person approved
 * one call; since 2026-11-08 a standing grant can also let a command out of the session sandbox. Such a
 * command is allowed once, and Always allow saves nothing for it.
 */
const NEVER_REMEMBERED = new Set([
  'cp', 'mv', 'rm', 'rmdir', 'ln', 'chmod', 'chown', 'chgrp', 'tee', 'dd', 'touch', 'truncate',
  'mkdir', 'install', 'rsync', 'unlink', 'shred',
  'export', 'env', 'set', 'unset', 'declare', 'typeset', 'readonly', 'local', 'alias', 'source', '.',
  'eval', 'exec', 'sudo', 'doas', 'xargs', 'nohup', 'timeout', 'nice', 'command', 'builtin',
  // Shells and interpreters: a rule for one covers every script it is given, whatever that script does.
  'sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'node', 'ruby', 'perl', 'php', 'osascript', 'awk', 'gawk', 'mawk',
  // `find -delete`/`-exec` and `sed -i` change files, so a rule for them is as wide as `rm:*`.
  'find', 'sed',
  // Windows' shells, which run whatever they are given as well.
  'powershell', 'pwsh', 'cmd',
]);

/** `python`, `python3`, `python3.12`: interpreters, like the ones in `NEVER_REMEMBERED`. */
const PYTHON = /^python[0-9.]*$/;

/**
 * Sub-commands that run any code or package they are given (`bun run x.ts`, `npm exec`), per program.
 * `orbit sandbox` is one: its rule, the only one it could have, would cover `orbit sandbox exec`, which runs
 * anything in a sandbox (docs/sandbox-design.md §7.3).
 */
const RUNS_GIVEN_CODE: Record<string, string[]> = {
  bun: ['run', 'x', 'exec', 'repl'],
  deno: ['run', 'eval', 'repl', 'x'],
  npm: ['exec'],
  pnpm: ['exec', 'dlx'],
  yarn: ['exec', 'dlx'],
  orbit: ['sandbox'],
};

/**
 * The prefix "always allow" remembers for one sub-command, or null for none. Unlike `bashPrefix`, which
 * reads a command a rule might cover, this decides what a person's one approval may stand for: it skips
 * leading keywords (`then cd x` is `cd`), reads `heads` so nothing inside `$(…)` or backticks counts,
 * keeps a second word only for `SUBCOMMAND_PROGRAMS` (none that `RUNS_GIVEN_CODE`), and refuses
 * `NEVER_REMEMBERED` and Python.
 */
function rememberedPrefix(head: string): string | null {
  const toks = head.trim().split(/\s+/);
  let i = 0;
  while (i < toks.length && (LEADING_KEYWORDS.has(toks[i]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[i]))) i++;
  const prog = toks[i];
  if (!prog || CONSTRUCT_HEADERS.has(prog) || !/^[A-Za-z./_-][\w./-]*$/.test(prog)) return null;
  const name = prog.slice(prog.lastIndexOf('/') + 1);
  if (NEVER_REMEMBERED.has(programName(prog)) || PYTHON.test(programName(prog))) return null;
  if (!SUBCOMMAND_PROGRAMS.has(name)) return prog;
  const next = toks[i + 1];
  if (!next || !/^[A-Za-z][\w-]*$/.test(next) || RUNS_GIVEN_CODE[name]?.includes(next)) return null;
  return `${prog} ${next}`;
}

// One session-permission rule per distinct sub-command of a Bash line, so `cd x && git
// add …` remembers both `cd` and `git add`, not just the leading `cd`. Empty when the
// command is blank or no segment yields a prefix worth remembering.
export function bashCommandRules(cmd: string): PermissionRule[] {
  if (!cmd.trim()) return [];
  const { segments, heads } = scanBashLine(cmd, true);
  // Codex sends commands as `/bin/bash -lc '…'`. Remembering the wrapper would create a
  // rule equivalent to `Bash(/bin/bash:*)`, which is a standing grant for arbitrary shell code.
  // A compound command containing a wrapper is equally unsafe to summarize by prefixes.
  if (segments.some(isBashShellWrapperCommand)) return [];
  const seen = new Set<string>();
  const rules: PermissionRule[] = [];
  for (const head of heads) {
    const p = rememberedPrefix(head);
    if (p && !seen.has(p) && !isBashCommandKeyword(p)) {
      seen.add(p);
      rules.push({ toolName: 'Bash', ruleContent: `${p}:*` });
    }
  }
  return rules;
}
