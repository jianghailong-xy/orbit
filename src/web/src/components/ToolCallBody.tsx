import { useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { copyText } from '../lib/clipboard';
import { useLocale } from '../lib/locale';
import { Diff, KeyVals, Pre, relPath } from './ToolBlocks';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';

/**
 * The body of a plain tool-call approval: what the call does, not its input as JSON
 * (docs/mocks/tool-call-card). A command is shown as the command, a file tool as its path and
 * change, a fetch as its URL; any other tool as its fields, with the raw input one press away.
 */

/** Lines of a command or a file's content shown before the fold, as in the transcript's output. */
export const TOOL_FOLD_LINES = 12;

type TranslateFn = ReturnType<typeof createTranslator>['t'];
type Input = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const asInput = (input: unknown): Input =>
  input && typeof input === 'object' && !Array.isArray(input) ? (input as Input) : {};

/** The card's question: what the call is about to do. */
export function toolCallHeading(toolName: string | null | undefined, input: unknown, t: TranslateFn = englishT): string {
  const i = asInput(input);
  switch (toolName) {
    case 'Bash':
      return t('sessions.approvalToolRunCommand');
    case 'Edit':
    case 'MultiEdit':
      return t('sessions.approvalToolEditFile');
    case 'Write':
      return t('sessions.approvalToolWriteFile');
    case 'Read':
      return t('sessions.approvalToolReadFile');
    case 'NotebookEdit':
      return t('sessions.approvalToolEditNotebook');
    case 'WebFetch':
      return t('sessions.approvalToolFetchPage');
    case 'WebSearch':
      return t('sessions.approvalToolSearchWeb');
    case 'Grep':
    case 'Glob':
      return t('sessions.approvalToolSearchFiles');
    default:
      return t(text(i.command) ? 'sessions.approvalToolRunCommand' : 'sessions.approvalToolCall');
  }
}

/** One line for the folded review card: the command's first line, the path, the URL. */
export function toolCallSummary(toolName: string | null | undefined, input: unknown): string {
  const i = asInput(input);
  const first = text(i.command).trim().split('\n')[0];
  return (
    text(i.description).trim() ||
    first ||
    relPath(text(i.file_path) || text(i.notebook_path)) ||
    text(i.url) ||
    text(i.query) ||
    text(i.pattern) ||
    toolName ||
    ''
  );
}

function duration(ms: number, t: TranslateFn): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return t('sessions.approvalToolMinutes', { count: String(ms / 60_000) });
  if (ms >= 60_000) return t('sessions.approvalToolMinutes', { count: String(Math.round(ms / 6_000) / 10) });
  return t('sessions.approvalToolSeconds', { count: String(Math.round(ms / 1000)) });
}

function Chips({ items }: { items: { label: string; warn?: boolean }[] }): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <div className="approval-meta">
      {items.map((c) => (
        <span key={c.label} className={c.warn ? 'is-warn' : undefined}>
          {c.label}
        </span>
      ))}
    </div>
  );
}

function PathLine({ path }: { path: string }): JSX.Element {
  const shown = relPath(path);
  const cut = shown.lastIndexOf('/');
  return (
    <Tooltip content={path} delay={TEXT_TOOLTIP_DELAY_MS} mono>
      <div className="approval-path">
        {cut >= 0 && <span className="approval-path-dir">{shown.slice(0, cut + 1)}</span>}
        {shown.slice(cut + 1)}
      </div>
    </Tooltip>
  );
}

function CopyButton({ value }: { value: string }): JSX.Element {
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);
  const reset = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(reset.current), []);
  return (
    <button
      type="button"
      className="approval-copy"
      onClick={() =>
        void copyText(value).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.clearTimeout(reset.current);
          reset.current = window.setTimeout(() => setCopied(false), 1500);
        })
      }
    >
      {t(copied ? 'sessions.transcriptCopied' : 'sessions.ownerRequestStepCopy')}
    </button>
  );
}

function Command({ command }: { command: string }): JSX.Element {
  return (
    <div className="approval-cmd">
      <CopyButton value={command} />
      <Pre text={command} prompt threshold={TOOL_FOLD_LINES} />
    </div>
  );
}

function RawInput({ input }: { input: unknown }): JSX.Element {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="approval-raw-toggle" onClick={() => setOpen((o) => !o)}>
        {open ? `▾ ${t('sessions.approvalToolHideRaw')}` : `▸ ${t('sessions.approvalToolShowRaw')}`}
      </button>
      {open && <pre className="approval-input">{JSON.stringify(input ?? {}, null, 2)}</pre>}
    </>
  );
}

const lineCount = (s: string): number => (s ? s.split('\n').length : 0);

export function ToolCallBody({
  toolName,
  input,
  translatedDescription,
}: {
  toolName: string | null | undefined;
  input: unknown;
  /** Settings › Translation: the description in the owner's language, when the server has it. */
  translatedDescription?: string;
}): JSX.Element {
  const { t } = useLocale();
  const i = asInput(input);
  const original = text(i.description).trim();
  // The description once: the owner's language first, the agent's own words beside it in grey.
  const description =
    translatedDescription || original ? (
      <div className="approval-translated-desc">
        {translatedDescription || original}
        {translatedDescription && original && translatedDescription !== original && (
          <span className="approval-desc-original">{original}</span>
        )}
      </div>
    ) : null;

  let body: ReactNode;
  const command = text(i.command);
  if (toolName === 'Bash' || (command && !['Edit', 'MultiEdit', 'Write'].includes(toolName ?? ''))) {
    const timeout = typeof i.timeout === 'number' && i.timeout > 0 ? i.timeout : 0;
    body = (
      <>
        <Command command={command} />
        <Chips
          items={[
            ...(timeout ? [{ label: t('sessions.approvalToolTimeout', { duration: duration(timeout, t) }) }] : []),
            ...(i.run_in_background === true ? [{ label: t('sessions.approvalToolBackground') }] : []),
            ...(i.dangerouslyDisableSandbox === true ? [{ label: t('sessions.approvalToolSandboxOff'), warn: true }] : []),
          ]}
        />
      </>
    );
  } else if (toolName === 'Edit') {
    body = (
      <>
        <PathLine path={text(i.file_path)} />
        {(i.old_string !== undefined || i.new_string !== undefined) && (
          <Diff oldStr={text(i.old_string)} newStr={text(i.new_string)} />
        )}
        <Chips items={i.replace_all === true ? [{ label: t('sessions.approvalToolEveryOccurrence') }] : []} />
      </>
    );
  } else if (toolName === 'MultiEdit') {
    const edits = Array.isArray(i.edits) ? (i.edits as Input[]) : [];
    body = (
      <>
        <PathLine path={text(i.file_path)} />
        {edits.map((e, k) => (
          <Diff key={k} oldStr={text(e?.old_string)} newStr={text(e?.new_string)} />
        ))}
        <Chips items={[{ label: t('sessions.approvalToolEdits', { count: edits.length }) }]} />
      </>
    );
  } else if (toolName === 'Write') {
    const content = text(i.content);
    body = (
      <>
        <PathLine path={text(i.file_path)} />
        {content && <Pre text={content} threshold={TOOL_FOLD_LINES} />}
        <Chips items={[{ label: t('sessions.approvalToolLines', { count: lineCount(content) }) }]} />
      </>
    );
  } else if ((toolName === 'Read' || toolName === 'NotebookEdit') && (text(i.file_path) || text(i.notebook_path))) {
    const offset = typeof i.offset === 'number' ? i.offset : undefined;
    const limit = typeof i.limit === 'number' ? i.limit : undefined;
    const from = offset ?? 1;
    body = (
      <>
        <PathLine path={text(i.file_path) || text(i.notebook_path)} />
        <Chips items={offset || limit ? [{ label: limit
          ? t('sessions.approvalToolLineRange', { from: String(from), to: String(from + limit - 1) })
          : t('sessions.approvalToolLineFrom', { from: String(from) }) }] : []} />
      </>
    );
  } else if (toolName === 'WebFetch' && text(i.url)) {
    const prompt = text(i.prompt).trim();
    body = (
      <>
        {!description && prompt && <div className="approval-translated-desc">{prompt}</div>}
        <div className="approval-path">{text(i.url)}</div>
      </>
    );
  } else if (toolName === 'WebSearch' && text(i.query)) {
    body = <div className="approval-path">{text(i.query)}</div>;
  } else if ((toolName === 'Grep' || toolName === 'Glob') && text(i.pattern)) {
    body = (
      <>
        <div className="approval-path">{text(i.pattern)}</div>
        <Chips
          items={[
            ...(text(i.path) ? [{ label: t('sessions.approvalToolIn', { path: relPath(text(i.path)) }) }] : []),
            ...(text(i.glob) ? [{ label: text(i.glob) }] : []),
          ]}
        />
      </>
    );
  } else {
    const { description: _shown, ...fields } = i;
    body = (
      <>
        {Object.keys(fields).length > 0 && <KeyVals obj={fields} />}
        <RawInput input={input} />
      </>
    );
  }
  return (
    <div className="approval-tool">
      {description}
      {body}
    </div>
  );
}
