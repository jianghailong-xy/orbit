import { useState, type ReactNode } from 'react';
import { CheckOutlined, CloudServerOutlined, CopyOutlined, WarningOutlined } from '@ant-design/icons';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { copyText } from '../lib/clipboard';
import { describeNote } from '../lib/deliveredMessage';
import { useLocale } from '../lib/locale';
import { dateLocales } from '../lib/timeWords';
import type { OrbitEventFact, OrbitEventKind, OrbitEventTone } from '../lib/orbitWrittenNotice';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { Tooltip } from './ui/Tooltip';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/** The mark it opens on: neutral, Orbit's own `⊕`, neither a success nor a failure. */
export const ORBIT_EVENT_MARK = '⊕';

/** What the line names after its title: the blocks as describeNote names them, `context` when it
 *  names none. */
export function orbitEventName(note: string, t: TranslateFn = englishT): string {
  return describeNote(note) || t('sessions.transcriptEventContext');
}

/**
 * What the line names for a turn Orbit wrote in words of its own (`authoredByOrbit`): its first line,
 * less the frame Orbit's words open with — `[…]`, `From Orbit · `, `[Orbit] ` — so the line says what
 * happened, and the rest is under Details.
 */
export function orbitWrittenName(text: string, t: TranslateFn = englishT): string {
  const first = text.trim().split('\n', 1)[0]!.trim();
  const name = first
    .replace(/^\[Orbit\]\s*/, '')
    .replace(/^From Orbit · /, '')
    .replace(/^\[(?:Orbit:\s*)?(.*?)\]?$/, '$1')
    .trim();
  return name || t('sessions.transcriptEventContext');
}

function eventMark(kind: OrbitEventKind): ReactNode {
  if (kind === 'sandbox') return <CloudServerOutlined aria-hidden="true" />;
  if (kind === 'reply-file') return <WarningOutlined aria-hidden="true" />;
  return ORBIT_EVENT_MARK;
}

/** A sandbox's id in a fact: a button that copies it, and the way to it in the session's Sandboxes when it is there. */
function SandboxIdActions({ id, onOpen }: { id: string; onOpen?: () => void }) {
  const { t, resolved } = useLocale();
  const [copied, setCopied] = useState(false);
  const copyLabel = copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopySandboxId');
  return (
    <>
      <button
        type="button"
        className="orbitwake-copy"
        aria-label={copyLabel}
        title={copyLabel}
        onClick={async () => {
          if (!(await copyText(id))) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <CheckOutlined /> : <CopyOutlined />}
      </button>
      {onOpen && (
        <button type="button" className="orbitwake-open" onClick={onOpen}>
          {t('sessions.transcriptOpenInSandboxes')}
        </button>
      )}
    </>
  );
}

/**
 * A turn Orbit opened whose note is a block no dedicated line knows (owner rule 2026-11-16: the
 * right side of a conversation is only for words the person typed), or a turn Orbit wrote in prose
 * (`authoredByOrbit`) such as a sandbox lifecycle notice or an unreachable reply-file wake.
 *
 * Rendered as a compact left-aligned system strip/card in the agent's stream: semantic icon, clear
 * title, concise human summary, relative timestamp, and `Details ›` opening structured facts (when
 * recognised) and the folded raw text the agent read. No anchor for the sticky bar (no
 * `data-orbit-round`), and never returned to the composer.
 */
export function OrbitEventLine({
  note,
  title,
  name,
  tone = 'neutral',
  kind = 'orbit',
  facts,
  badge,
  openSandbox,
  seq,
  ts,
  undelivered,
  queued,
  steer,
}: {
  /** The recorded note: the blocks or raw text the agent read. */
  note: string;
  /** Semantic title when parsed (e.g. `Sandbox running`); defaults to `From Orbit`. */
  title?: string;
  /** What the line names, when it is not the note's blocks (`orbitWrittenName` / parsed summary). */
  name?: string;
  /** Visual tone for the card's border, surface and mark. */
  tone?: OrbitEventTone;
  /** Semantic kind for the leading icon. */
  kind?: OrbitEventKind;
  /** Optional structured details shown cleanly above the folded raw text. */
  facts?: OrbitEventFact[];
  /** A short tag on the line after its name (`waited 27 s`). */
  badge?: string;
  /** How to open a fact's sandbox in the session's Sandboxes: undefined for one the session does not list. */
  openSandbox?: (id: string) => (() => void) | undefined;
  /** Unset while the turn is still queued: it is no event yet. */
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  /** The queued tail's status line, while the turn still waits. */
  queued?: ReactNode;
  /** How far a turn written into the running turn has got (`steerDeliveryState(...).label`). */
  steer?: string;
}) {
  const { t, resolved } = useLocale();
  const displayTitle = title ?? t('sessions.transcriptFromOrbit');
  const displayName = name ?? orbitEventName(note, t);
  const hasFacts = Boolean(facts && facts.length > 0);
  const toneClass = tone === 'error' ? 'is-failed is-tone-error' : `is-ok is-tone-${tone}`;

  return (
    <div
      className={`bgwake orbitwake ${toneClass} is-kind-${kind}${queued ? ' is-queued' : ''}`}
      data-seq={seq}
      data-orbit-event-kind={kind}
      data-orbit-event-tone={tone}
    >
      <details className="bgwake-fold">
        <Tooltip content={displayName} truncatedOnly>
          <summary className="bgwake-row">
            <span className="bgwake-mark orbitwake-mark">{eventMark(kind)}</span>
            <span className="bgwake-title">{displayTitle}</span>
            {displayName && <span className="orbitwake-sep" aria-hidden="true">·</span>}
            {displayName && <span className="bgwake-name">{displayName}</span>}
            {badge && <span className="bgwake-status orbitwake-badge">{badge}</span>}
            <span className="orbitwake-trail">
              {ts && <span className="bgwake-time">{decisionReceiptTime(ts, undefined, dateLocales(resolved))}</span>}
              <span className="sr-only">{t('sessions.transcriptDetails')}</span>
              <span className="orbitwake-chev" aria-hidden="true">›</span>
            </span>
          </summary>
        </Tooltip>
        <div className="bgwake-body">
          {hasFacts && (
            <dl className="orbitwake-facts">
              {facts!.map((fact, idx) => (
                <div className="orbitwake-fact" key={`${fact.label}:${idx}`}>
                  <dt>{fact.label}</dt>
                  <dd>
                    <span className={fact.mono ? 'is-mono' : undefined}>{fact.value}</span>
                    {fact.detail && <span className="orbitwake-fact-detail"> {fact.detail}</span>}
                    {fact.sandboxId && (
                      <SandboxIdActions
                        id={fact.sandboxId}
                        onOpen={openSandbox?.(fact.sandboxId)}
                      />
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <details className="bgwake-raw" open={hasFacts ? undefined : true}>
            <summary>{t('sessions.transcriptWhatAgentRead')}</summary>
            <pre>{note}</pre>
          </details>
        </div>
      </details>
      {undelivered && <div className="bgwake-undelivered">{t('sessions.messageUndelivered')}</div>}
      {steer && <div className="bgwake-steer">{steer}</div>}
      {queued && <div className="bgwake-queued">{queued}</div>}
    </div>
  );
}
