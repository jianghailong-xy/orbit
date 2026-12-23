import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { GuideCheck, GuideCheckOffer, GuideCheckResult, GuideProbeItem } from '@orbit/shared';
import { collectGuideChecks, discardGuideChecks, guideFactLines, helpAskQuery, sendGuideChecks } from '../../lib/help/helpAsk';
import { useToast } from '../../lib/toast';

// The guide's machine checks in its panel (docs/mocks/guide-in-ask board 02 ③; docs/guide-in-ask-design.md §4.4, §6):
// the offer the person ticks and collects from, then what the machine collected, which they read before sending it.
// Nothing here reaches the guide's model until Send to the assistant is pressed.

/** Why a machine cannot collect, in the board's words. */
function unavailableWords(offer: GuideCheckOffer): { title: string; detail: string } | null {
  if (offer.unavailable === 'offline') {
    return { title: `${offer.machine} is offline`, detail: 'It can only be checked while it is connected. Start it, then try again.' };
  }
  if (offer.unavailable === 'outdated') {
    return { title: `${offer.machine} needs an update first`, detail: "Its runner can't collect checks yet. It updates itself; try again in a few minutes." };
  }
  return null;
}

const keyOf = (item: GuideProbeItem) => `${item.name}:${item.engine ?? ''}:${item.workspaceId ?? ''}`;

/**
 * The checks the guide offers to collect on one machine, under the answer that proposed them. The person ticks the
 * ones they want; Collect asks the machine, Cancel puts the offer away.
 */
export function GuideCheckOfferCard({ askId, offer }: { askId: string; offer: GuideCheckOffer }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [chosen, setChosen] = useState(() => new Set(offer.items.filter((item) => item.selected).map(keyOf)));
  const [closed, setClosed] = useState(false);
  const [collecting, setCollecting] = useState(false);
  const unavailable = unavailableWords(offer);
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
      toast.error((error as Error).message || `${offer.machine} could not be asked.`);
      setCollecting(false);
    }
  };
  return (
    <div className="guide-card" data-guide-card="check-machine">
      <div className="guide-card-head">Check {offer.machine}</div>
      <div className="guide-card-note">{offer.machine} can collect these and show them to you first.</div>
      <div className="guide-check-items" role="group" aria-label={`Checks on ${offer.machine}`}>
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
      <div className="guide-card-note">You see the result before anything is sent. Then it goes to the model this Orbit server uses.</div>
      <div className="guide-card-foot">
        <button type="button" className="guide-card-text" disabled={collecting} onClick={() => setClosed(true)}>Cancel</button>
        <button type="button" className="guide-card-primary" disabled={collecting || chosen.size === 0} onClick={() => void collect()}>
          {collecting ? 'Asking…' : 'Collect'}
        </button>
      </div>
    </div>
  );
}

const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '');

/** One collected check: its name, the line that says most, and the whole of it under View. */
function CollectedCheck({ result }: { result: GuideCheckResult }) {
  const [open, setOpen] = useState(false);
  const lines = result.refused !== undefined ? [] : result.name === 'runner-log' ? (result.lines ?? []) : guideFactLines(result.facts);
  const title = result.name === 'runner-log' && result.refused === undefined ? `${result.label} · ${lines.length} lines` : result.label;
  const summary = result.refused ?? (result.name === 'runner-log' ? (lines.at(-1) ?? 'No lines.') : lines.join(' · ') || 'Nothing found.');
  return (
    <div className="guide-check-result" data-guide-check={result.name}>
      <div className="guide-check-result-head">
        <span>
          <span className="guide-card-title">{title}</span>
          <span className="guide-card-note">{summary}</span>
        </span>
        {lines.length > 0 && (
          <button type="button" className="guide-card-text" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? 'Hide' : 'View'}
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
  const discard = () => press(() => discardGuideChecks(askId, check.id), 'The checks could not be discarded.');
  const send = () =>
    press(async () => qc.setQueryData(key, await sendGuideChecks(askId, check.id)), 'The checks could not be sent.');
  if (check.state === 'collecting') {
    return (
      <div className="guide-card" data-guide-check-state="collecting">
        <div className="guide-card-note">Collecting from {check.machine}…</div>
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void discard()}>Cancel</button>
        </div>
      </div>
    );
  }
  return (
    <div className="guide-check" data-guide-check-state={check.state}>
      <div className="guide-check-heading">
        {check.state === 'sent' ? 'Sent to the assistant' : 'Collected'} from {check.machine} · {clock(check.collectedAt)}
      </div>
      <div className="guide-card guide-check-results">
        {check.results.map((result) => (
          <CollectedCheck key={keyOf(result)} result={result} />
        ))}
      </div>
      {check.state === 'collected' && (
        <div className="guide-card-foot">
          <button type="button" className="guide-card-text" disabled={pressing} onClick={() => void discard()}>Discard</button>
          <button type="button" className="guide-card-primary" disabled={pressing || busy} onClick={() => void send()}>Send to the assistant</button>
        </div>
      )}
    </div>
  );
}
