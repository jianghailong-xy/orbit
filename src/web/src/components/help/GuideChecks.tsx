import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { GuideCheck, GuideCheckOffer, GuideCheckResult, GuideProbeItem } from '@orbit/shared';
import { collectGuideChecks, discardGuideChecks, guideFactLines, helpAskQuery, sendGuideChecks } from '../../lib/help/helpAsk';
import { useLocale, type Translator } from '../../lib/locale';
import { useToast } from '../../lib/toast';

// The guide's machine checks in its panel (docs/mocks/guide-in-ask board 02 ③; docs/guide-in-ask-design.md §4.4, §6):
// the offer the person ticks and collects from, then what the machine collected, which they read before sending it.
// Nothing here reaches the guide's model until Send to the assistant is pressed.

/** Why a machine cannot collect, in the board's words. */
function unavailableWords(offer: GuideCheckOffer, t: Translator['t']): { title: string; detail: string } | null {
  if (offer.unavailable === 'offline') {
    return { title: t('common.guideMachineOffline', { machine: offer.machine }), detail: t('common.guideMachineOfflineDetail') };
  }
  if (offer.unavailable === 'outdated') {
    return { title: t('common.guideMachineOutdated', { machine: offer.machine }), detail: t('common.guideMachineOutdatedDetail') };
  }
  return null;
}

const keyOf = (item: GuideProbeItem) => `${item.name}:${item.engine ?? ''}:${item.workspaceId ?? ''}`;

/**
 * The checks the guide offers to collect on one machine, under the answer that proposed them. The person ticks the
 * ones they want; Collect asks the machine, Cancel puts the offer away.
 */
export function GuideCheckOfferCard({ askId, offer }: { askId: string; offer: GuideCheckOffer }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [chosen, setChosen] = useState(() => new Set(offer.items.filter((item) => item.selected).map(keyOf)));
  const [closed, setClosed] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const unavailable = unavailableWords(offer, t);
  if (closed) return null;
  if (unavailable) {
    return (
      <div className="guide-check-unavailable" data-guide-check-unavailable={offer.unavailable}>
        <div className="guide-card-title">{unavailable.title}</div>
        <div className="guide-card-note">{unavailable.detail}</div>
      </div>
    );
  }
  const toggle = (key: string) => {
    const next = new Set(chosen);
    if (!next.delete(key)) next.add(key);
    setChosen(next);
  };
  const collect = async () => {
    if (collecting || chosen.size === 0) return;
    setCollecting(true);
    try {
      await collectGuideChecks(askId, {
        machineId: offer.machineId,
        probes: offer.items.filter((item) => chosen.has(keyOf(item))).map(({ name, engine, workspaceId }) => ({ name, engine, workspaceId })),
      });
      await qc.invalidateQueries({ queryKey: helpAskQuery(askId).queryKey });
    } catch (error) {
      toast.error((error as Error).message || t('common.guideCollectError', { machine: offer.machine }));
      setCollecting(false);
    }
  };
  return (
    <div className="guide-card" data-guide-card="check-machine">
      <div className="guide-card-head">{t('common.guideCheckMachine', { machine: offer.machine })}</div>
      <div className="guide-card-note">{t('common.guideCheckMachineDesc', { machine: offer.machine })}</div>
      <div className="guide-check-items" role="group" aria-label={t('common.guideChecksOn', { machine: offer.machine })}>
        {offer.items.map((item) => (
          <label key={keyOf(item)} className="guide-check-item">
            <input type="checkbox" checked={chosen.has(keyOf(item))} disabled={collecting} onChange={() => toggle(keyOf(item))} />
            <span>
              <span className="guide-card-title">{item.label}</span>
              <span className="guide-card-note">{item.note}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="guide-card-note">{t('common.guideCollectPrivacy')}</div>
      <div className="guide-card-foot">
        <button type="button" className="guide-card-text" disabled={collecting} onClick={() => setClosed(true)}>{t('common.cancel')}</button>
        <button type="button" className="guide-card-primary" disabled={collecting || chosen.size === 0} onClick={() => void collect()}>
          {t(collecting ? 'common.guideAsking' : 'common.guideCollect')}
        </button>
      </div>
    </div>
  );
}

const clock = (iso: string | null, locale: string) => (iso ? new Date(iso).toLocaleTimeString(locale, { hour: locale === 'en' ? 'numeric' : '2-digit', minute: '2-digit' }) : '');

/** One collected check: its name, the line that says most, and the whole of it under View. */
function CollectedCheck({ result }: { result: GuideCheckResult }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const lines = result.refused !== undefined ? [] : result.name === 'runner-log' ? (result.lines ?? []) : guideFactLines(result.facts);
  const title = result.name === 'runner-log' && result.refused === undefined ? t('common.guideLogLines', { label: result.label, count: String(lines.length) }) : result.label;
  const summary = result.refused ?? (result.name === 'runner-log' ? (lines.at(-1) ?? t('common.guideNoLines')) : lines.join(' · ') || t('common.guideNothingFound'));
  return (
    <div className="guide-check-result" data-guide-check={result.name}>
      <div className="guide-check-result-head">
        <span>
          <span className="guide-card-title">{title}</span>
          <span className="guide-card-note">{summary}</span>
        </span>
        {lines.length > 0 && (
          <button type="button" className="guide-card-text" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t(open ? 'common.guideHide' : 'common.guideView')}
          </button>
        )}
      </div>
      {open && <pre className="guide-check-lines">{lines.join('\n')}</pre>}
    </div>
  );
}

/**
 * One collection: waiting on the machine, collected and read before it is sent, or sent. Discard deletes what was
 * collected; Send to the assistant is the only thing that puts it in front of the model.
 */
export function GuideCheckView({ askId, check, busy }: { askId: string; check: GuideCheck; busy: boolean }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const toast = useToast();
  const [pressing, setPressing] = useState(false);
  const key = helpAskQuery(askId).queryKey;
  const press = async (work: () => Promise<unknown>, failed: string) => {
    if (pressing) return;
    setPressing(true);
    try {
      await work();
      await qc.invalidateQueries({ queryKey: key });
    } catch (error) {
      toast.error((error as Error).message || failed);
    } finally {
      setPressing(false);
    }
  };
  const discard = () => press(() => discardGuideChecks(askId, check.id), t('common.guideDiscardError'));
  const send = () =>
    press(async () => qc.setQueryData(key, await sendGuideChecks(askId, check.id)), t('common.guideSendError'));
  if (check.state === 'collecting') {
    return (
      <div className="guide-card" data-guide-check-state="collecting">
        <div className="guide-card-note">{t('common.guideCollecting', { machine: check.machine })}</div>
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void discard()}>{t('common.cancel')}</button>
        </div>
      </div>
    );
  }
  return (
    <div className="guide-check" data-guide-check-state={check.state}>
      <div className="guide-check-heading">
        {t(check.state === 'sent' ? 'common.guideChecksSent' : 'common.guideChecksCollected', { machine: check.machine, time: clock(check.collectedAt, resolved) })}
      </div>
      <div className="guide-card guide-check-results">
        {check.results.map((result) => (
          <CollectedCheck key={keyOf(result)} result={result} />
        ))}
      </div>
      {check.state === 'collected' && (
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void discard()}>{t('common.guideDiscard')}</button>
          <button type="button" className="guide-card-primary" disabled={pressing || busy} onClick={() => void send()}>{t('common.guideSendChecks')}</button>
        </div>
      )}
    </div>
  );
}
