// Terminal programs (tsc, npm, git, …) colour their output with ANSI escape codes.
// The ESC byte is invisible in a <pre>, so those codes would otherwise leak into the
// transcript as literal "[41m"/"[0m" garbage. Strip them for display.
//
// The pattern only matches real ESC-prefixed CSI sequences, so a user's literal
// "arr[0]" or a typed "[41m" (no ESC) is left untouched.
const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

export function stripAnsi(text: string): string {
  return text.includes('\x1b') ? text.replace(ANSI_RE, '') : text;
}

/** A piece of a line in one style: `className` is empty for plain text. */
export interface AnsiSpan {
  text: string;
  className: string;
}

/** A line's text in the styles its colour codes set (`ansi-*` in index.css); every other code is dropped. Each line
 *  starts plain. 256-colour and true-colour codes are read past, not drawn. */
export function ansiSpans(line: string): AnsiSpan[] {
  if (!line.includes('\x1b')) return [{ text: line, className: '' }];
  const spans: AnsiSpan[] = [];
  let fg: number | null = null;
  let bg: number | null = null;
  let bold = false;
  let dim = false;
  let inverse = false;
  const push = (text: string) => {
    if (!text) return;
    const back = inverse ? fg ?? 7 : bg;
    const className = [
      back !== null ? `ansi-bg-${back}` : fg !== null ? `ansi-fg-${fg}` : '',
      bold ? 'ansi-bold' : '',
      dim ? 'ansi-dim' : '',
    ].filter(Boolean).join(' ');
    spans.push({ text, className });
  };
  // A code the output was cut in the middle of is no text either.
  const text = line.replace(/\x1b(?:\[[0-9;?]*)?$/, '');
  let from = 0;
  for (const match of text.matchAll(ANSI_RE)) {
    push(text.slice(from, match.index));
    from = match.index + match[0].length;
    if (!match[0].endsWith('m')) continue;
    const codes = match[0].slice(2, -1).split(';').map(Number);
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i]!;
      if (code === 0) { fg = null; bg = null; bold = false; dim = false; inverse = false; }
      else if (code === 1) bold = true;
      else if (code === 2) dim = true;
      else if (code === 7) inverse = true;
      else if (code === 22) { bold = false; dim = false; }
      else if (code === 27) inverse = false;
      else if (code === 39) fg = null;
      else if (code === 49) bg = null;
      else if (code === 38 || code === 48) {
        if (code === 38) fg = null; else bg = null;
        i += codes[i + 1] === 2 ? 4 : 2;
      } else if (code >= 30 && code <= 37) fg = code - 30;
      else if (code >= 40 && code <= 47) bg = code - 40;
      // The bright eight are the plain eight here, but bright black, which is grey.
      else if (code >= 90 && code <= 97) fg = code === 90 ? 8 : code - 90;
      else if (code >= 100 && code <= 107) bg = code === 100 ? 8 : code - 100;
    }
  }
  push(text.slice(from));
  return spans;
}

/** Puts back the ESC that local-ci's progress lines lost before 2026-12-29, leaving `[33m` as text. */
export function restoreAnsiEscapes(text: string): string {
  return text.replace(/\x1b?\[(\d{1,3}(?:;\d{1,3})*m)(?!\])/g, '\x1b[$1');
}
