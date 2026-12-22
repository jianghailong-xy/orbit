import { useMemo, useRef, useState, type JSX } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LANDING_POLICY_CHANGE_STALE } from '@orbit/shared';
import { api } from '../api';
import {
  LANDING_POLICY_CHANGE_COPY as COPY,
  LANDING_POLICY_SETTINGS_COPY,
  landingPolicyChangePayloadOf,
  landingPolicyReasonFolds,
  landingPolicyTextFolds,
} from '../lib/landingPolicy';
import { landingPolicyDiff } from '../lib/landingPolicyDiff';
import type { OwnerRequest } from '../lib/ownerRequests';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, useDecisionCardKeys } from './CardHotkey';
import { Alert } from './ui/Alert';
import { Segmented } from './ui/Segmented';
import { Textarea } from './ui/Textarea';
import './SettingsChange.css';
import './LandingPolicy.css';

/**
 * A `LANDING_POLICY_CHANGE` owner request card (docs/design/agent-first-landing.md §9.3, §10.3, §11.1):
 * renders a coordinator's proposed edit to a project's sealed `ProjectLandingPolicy` as a dedicated
 * HUMAN_ONLY confirmation card (never a generic Approval card).
 */
export function LandingPolicyChangeCard({
  request,
  onChat,
}: {
  request: OwnerRequest;
  onChat?: (request: OwnerRequest) => void;
}): JSX.Element {
  const qc = useQueryClient();
  const anchor = useRef<HTMLDivElement>(null);
  const payload = landingPolicyChangePayloadOf(request.payload);
  const [stale, setStale] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');

  const settle = () => {
    void qc.invalidateQueries({ queryKey: ['owner-requests'] });
    if (payload?.projectId) {
      void qc.invalidateQueries({ queryKey: ['project-landing-policy', payload.projectId] });
      void qc.invalidateQueries({ queryKey: ['project', payload.projectId] });
    }
  };

  const apply = useMutation({
    mutationFn: () =>
      api<OwnerRequest>(`/owner-requests/${encodeURIComponent(request.id)}/apply-landing-policy`, {
        method: 'POST',
      }),
    onError: (error) => {
      if ((error as { code?: string }).code === LANDING_POLICY_CHANGE_STALE) setStale(true);
    },
    onSettled: settle,
  });

  const decline = useMutation({
    mutationFn: (why: string) =>
      api<OwnerRequest>(`/owner-requests/${encodeURIComponent(request.id)}/decline`, {
        method: 'POST',
        body: { reason: why },
      }),
    onSettled: settle,
  });

  const answerable = !stale && !apply.isPending && !decline.isPending && !declining;
  const keys = useDecisionCardKeys({ confirmEnabled: answerable, onConfirm: () => apply.mutate(), anchor });

  if (apply.data) return <LandingPolicyChangeFolded request={apply.data} />;
  if (decline.data) return <LandingPolicyChangeFolded request={decline.data} />;
  if (stale) {
    return (
      <div
        className="settings-change-folded is-stale"
        id={`owner-request-${request.id}`}
        data-kind="LANDING_POLICY_CHANGE"
      >
        <span>{COPY.STALE}</span>
        <span className="settings-change-sep" aria-hidden="true">·</span>
        <button
          type="button"
          className="owner-request-link"
          disabled={decline.isPending}
          onClick={() => decline.mutate(COPY.STALE)}
        >
          {COPY.DECLINE}
        </button>
      </div>
    );
  }

  const failure = (apply.error ?? decline.error) as Error | null;
  const whyText = payload?.reason || request.why;

  return (
    <div
      ref={anchor}
      className="approval-card settings-change-card landing-policy-change-card"
      id={`owner-request-${request.id}`}
      data-kind="LANDING_POLICY_CHANGE"
    >
      <div className="approval-head">{request.title}</div>
      <div className="approval-body is-plan settings-change-body">
        {payload ? (
          <div className="landing-policy-change-block">
            <PolicyTextChange previous={payload.previousPolicyText} proposed={payload.proposedPolicyText} />
            {payload.proposedAuthority ? (
              <div className="settings-change-row">
                <span className="settings-change-title">{COPY.PROPOSED_AUTHORITY}</span>
                <strong className="settings-change-to">
                  {payload.proposedAuthority === 'AUTOMATIC'
                    ? LANDING_POLICY_SETTINGS_COPY.AUTHORITY_AUTOMATIC
                    : LANDING_POLICY_SETTINGS_COPY.AUTHORITY_ASK_OWNER}
                </strong>
              </div>
            ) : null}
            {payload.proposedHardGuardrails ? (
              <div className="settings-change-row">
                <span className="settings-change-title">{COPY.PROPOSED_GUARDRAILS}</span>
                <strong className="settings-change-to">
                  {payload.proposedHardGuardrails.length === 0
                    ? LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_NONE
                    : LANDING_POLICY_SETTINGS_COPY.HARD_GUARDRAILS_COUNT(payload.proposedHardGuardrails.length)}
                </strong>
              </div>
            ) : null}
          </div>
        ) : null}
        {whyText ? <PolicyReason text={whyText} /> : null}
        <p className="settings-change-foot">{COPY.FOOT}</p>
      </div>
      {failure ? <Alert type="error" title="That was not recorded" description={failure.message} /> : null}
      {declining ? (
        <div className="settings-change-decline">
          <Textarea
            value={reason}
            maxLength={2000}
            autoSize={{ minRows: 2, maxRows: 6 }}
            placeholder={COPY.DECLINE_PLACEHOLDER}
            aria-label="Reason for declining"
            onChange={(event) => setReason(event.target.value)}
          />
          <CardActions className="approval-actions">
            <CardActionButton
              tone="primary"
              disabled={!reason.trim() || decline.isPending}
              onClick={() => decline.mutate(reason.trim())}
            >
              {COPY.DECLINE}
            </CardActionButton>
            <CardActionButton onClick={() => setDeclining(false)}>{COPY.KEEP}</CardActionButton>
          </CardActions>
        </div>
      ) : (
        <CardActions className="approval-actions">
          <CardActionButton tone="primary" disabled={!answerable} onClick={() => apply.mutate()}>
            {COPY.PRIMARY}
            {keys && <span className="approval-kbd">{ENTER_HINT}</span>}
          </CardActionButton>
          {onChat ? (
            <CardActionButton disabled={!answerable} onClick={() => onChat(request)}>
              {COPY.CHAT}
            </CardActionButton>
          ) : null}
          <CardActionButton disabled={!answerable} onClick={() => setDeclining(true)}>
            {COPY.DECLINE}
          </CardActionButton>
        </CardActions>
      )}
    </div>
  );
}

type PolicyView = 'changes' | 'proposed' | 'previous';

/**
 * The proposed policy text against the one it replaces (docs/mocks/landing-policy-diff): a summary line
 * and only the clauses that change, marked, with the exact proposed and previous texts one switch away.
 */
function PolicyTextChange({ previous, proposed }: { previous: string; proposed: string }): JSX.Element {
  const diff = useMemo(() => landingPolicyDiff(previous, proposed), [previous, proposed]);
  const [view, setView] = useState<PolicyView>('changes');
  const [open, setOpen] = useState(false);
  if (diff.state !== 'changed') {
    return (
      <div className="landing-policy-change-section is-proposed">
        <div className="landing-policy-change-label">
          {diff.state === 'first' ? COPY.PROPOSED_POLICY : COPY.TEXT_UNCHANGED}
        </div>
        {diff.state === 'first' ? <p className="landing-policy-change-note">{COPY.NO_PREVIOUS_POLICY}</p> : null}
        <FoldedText text={proposed} open={open} />
        <FoldToggle text={proposed} open={open} onToggle={setOpen} />
      </div>
    );
  }
  return (
    <div className="landing-policy-change-diff">
      <div className="landing-policy-change-head">
        <span className="landing-policy-change-summary">{diff.summary}</span>
        <Segmented<PolicyView>
          size="small"
          aria-label={COPY.PROPOSED_POLICY}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'changes', label: COPY.VIEW_CHANGES },
            { value: 'proposed', label: COPY.VIEW_PROPOSED },
            { value: 'previous', label: COPY.VIEW_PREVIOUS },
          ]}
        />
      </div>
      <div className={`landing-policy-change-section${view === 'previous' ? '' : ' is-proposed'}`} data-view={view}>
        {view === 'changes' ? (
          diff.clauses.map((clause, index) => (
            <p key={index} className="landing-policy-change-text">
              {clause.runs.map((run, k) =>
                run.op === '+' ? <ins key={k}>{run.text}</ins>
                  : run.op === '-' ? <del key={k}>{run.text}</del>
                  : <span key={k}>{run.text}</span>,
              )}
            </p>
          ))
        ) : (
          <FoldedText text={view === 'proposed' ? proposed : previous} open={open} />
        )}
      </div>
      {view === 'changes' ? null : (
        <FoldToggle text={view === 'proposed' ? proposed : previous} open={open} onToggle={setOpen} />
      )}
    </div>
  );
}

/** A whole policy text, cut to a few lines with a fade while it is long and not opened. */
function FoldedText({ text, open }: { text: string; open: boolean }): JSX.Element {
  const folded = !open && landingPolicyTextFolds(text);
  return <p className={`landing-policy-change-text${folded ? ' is-folded' : ''}`}>{text}</p>;
}

function FoldToggle({ text, open, onToggle }: {
  text: string;
  open: boolean;
  onToggle: (open: boolean) => void;
}): JSX.Element | null {
  if (!landingPolicyTextFolds(text)) return null;
  return (
    <button type="button" className="owner-request-link landing-policy-change-fold" onClick={() => onToggle(!open)}>
      {open ? COPY.SHOW_LESS : COPY.SHOW_MORE}
    </button>
  );
}

/** The coordinator's reason, after the change: four lines and Show more while it is long. */
function PolicyReason({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false);
  const folds = landingPolicyReasonFolds(text);
  return (
    <>
      <p className={`settings-change-why${folds && !open ? ' landing-policy-change-reason-folded' : ''}`}>
        {`${COPY.REASON_LEAD}: “${text}”`}
      </p>
      {folds ? (
        <button type="button" className="owner-request-link landing-policy-change-fold" onClick={() => setOpen(!open)}>
          {open ? COPY.SHOW_LESS : COPY.SHOW_MORE}
        </button>
      ) : null}
    </>
  );
}

/** Folded one-line summary for a settled `LANDING_POLICY_CHANGE` owner request. */
export function LandingPolicyChangeFolded({ request }: { request: OwnerRequest }): JSX.Element {
  if (request.state === 'DECLINED') {
    return (
      <div
        className="settings-change-folded is-declined"
        id={`owner-request-${request.id}`}
        data-kind="LANDING_POLICY_CHANGE"
      >
        <span>{COPY.DECLINED}</span>
      </div>
    );
  }
  return (
    <div
      className="settings-change-folded is-done"
      id={`owner-request-${request.id}`}
      data-kind="LANDING_POLICY_CHANGE"
    >
      <span>{`✓ ${COPY.APPLIED}`}</span>
    </div>
  );
}
