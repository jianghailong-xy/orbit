import { useMemo, useState, type JSX, type ReactNode } from 'react';
import { CheckOutlined, CopyOutlined } from '@ant-design/icons';
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import { copyText } from '../lib/clipboard';
import { useLocale } from '../lib/locale';

hljs.registerLanguage('bash', bash);

/** How many lines of an opened command show before "Show all". */
const FIRST_LINES = 10;

/** Lines that only set a script up: comments, `set -e`, a lone `cd`, a lone assignment. */
const SETUP_LINE = /^(#|set\s|cd\s+\S+$|(export\s+)?\w+=(\S*|"[^"]*"|'[^']*'|\$\([^()]*\))$)/;

/** The line a closed command is known by: the first that does work, else its first. */
export function commandPreview(command: string): string {
  const lines = command.split('\n').map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => !SETUP_LINE.test(line)) ?? lines[0] ?? '';
}

/** A script's lines as highlight.js's own (escaped) HTML, a span that runs over a line break closed and reopened. */
export function commandLines(command: string): string[] {
  let open: string[] = [];
  return hljs.highlight(command, { language: 'bash', ignoreIllegals: true }).value.split('\n').map((line) => {
    const before = open.join('');
    for (const tag of line.match(/<span[^>]*>|<\/span>/g) ?? []) {
      open = tag === '</span>' ? open.slice(0, -1) : [...open, tag];
    }
    return before + line + '</span>'.repeat(open.length);
  });
}

export function CopyIconButton({ text, label }: { text: string; label: string }): JSX.Element {
  const { t } = useLocale();
  // What was copied, so output that has grown since can be copied again.
  const [copiedText, setCopiedText] = useState<string | null>(null);
  const copied = copiedText === text;
  const words = copied ? t('common.guideCopied') : label;
  return (
    <button type="button" className="landing-term-copy" aria-label={words} title={words}
      onClick={() => void copyText(text).then((ok) => { if (ok) setCopiedText(text); })}>
      {copied ? <CheckOutlined aria-hidden /> : <CopyOutlined aria-hidden />}
    </button>
  );
}

/**
 * A shell check as one terminal block (docs/mocks/landing-check-command-output, direction C): its command on one
 * line, which opens to the whole script, over what it printed (`children`).
 */
export function LandingStepTerminal({ command, children }: { command: string; children?: ReactNode }): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const source = command.trim();
  const lines = useMemo(() => (open ? commandLines(source) : []), [open, source]);
  const count = source.split('\n').length;
  return (
    <div className="landing-term">
      <div className="landing-term-head">
        <button type="button" className="landing-term-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="landing-term-prompt" aria-hidden="true">$</span>
          <span className="landing-term-preview">{commandPreview(source)}</span>
          {count > 1 ? <span>{t('sessions.approvalToolLines', { count })}</span> : null}
          <span aria-hidden="true">{open ? '▾' : '▸'}</span>
        </button>
        <CopyIconButton text={command} label={t('common.guideCopyCommand')} />
      </div>
      {open ? (
        <div className="landing-term-source">
          {(all ? lines : lines.slice(0, FIRST_LINES)).map((html, i) => (
            <div key={i} className="landing-term-line">
              <span className="landing-term-number" aria-hidden="true">{i + 1}</span>
              {/* highlight.js escapes the text it is given; what it adds is its own spans. */}
              <code dangerouslySetInnerHTML={{ __html: html }} />
            </div>
          ))}
          {!all && count > FIRST_LINES ? (
            <button type="button" className="candidate-link-btn" onClick={() => setAll(true)}>
              {t('sessions.transcriptJobShowAll', { count: String(count) })}
            </button>
          ) : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}
