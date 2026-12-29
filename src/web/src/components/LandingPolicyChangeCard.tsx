import { useMemo, useRef, useState, type JSX } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { LANDING_POLICY_CHANGE_STALE } from '@orbit/shared';
import { api } from '../api';
import {
  LANDING_POLICY_CHANGE_COPY,
  landingPolicyChangeCopy,
  landingPolicyChangePayloadOf,
  landingPolicyReasonFolds,
  landingPolicySettingsCopy,
  landingPolicyTextFolds,
} from '../lib/landingPolicy';
import { landingPolicyDiff } from '../lib/landingPolicyDiff';
import { useLocale } from '../lib/locale';
import type { OwnerRequest } from '../lib/ownerRequests';
import { AnsweredBy, useAnswersToAnother } from './accounts/WorkInCharge';
import { CardActionButton, CardActions } from './CardAction';
import { ENTER_HINT, useDecisionCardKeys } from './CardHotkey';
import { OwnerRequestDetails } from './OwnerRequestDetails';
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
export function LandingPolicyChangeCard(props: {
  request: OwnerRequest;
  onChat?: (request: OwnerRequest) => void;
}): JSX.Element {
  return <AnsweredBy decider={props.request.decider}><LandingPolicyChangeBody {...props} /></AnsweredBy>;
}

function LandingPolicyChangeBody({
  request,
  onChat,
}: {
  request: OwnerRequest;
  onChat?: (request: OwnerRequest) => void;
}): JSX.Element {
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  const qc = useQueryClient();
  const anchor = useRef<HTMLDivElement>(null);
  const theirs = useAnswersToAnother();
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
        <span>{copy.STALE}</span>
        <span className="settings-change-sep" aria-hidden="true">·</span>
        <button
          type="button"
          className="owner-request-link"
          disabled={decline.isPending || theirs}
          // The recorded reason stays English: the coordinator reads it.
          onClick={() => decline.mutate(LANDING_POLICY_CHANGE_COPY.STALE)}
        >
          {copy.DECLINE}
        </button>
      </div>
    );
  }

  const failure = (apply.error ?? decline.error) as Error | null;

  return (
    <div
      ref={anchor}
      className="approval-card settings-change-card landing-policy-change-card"
      id={`owner-request-${request.id}`}
      data-kind="LANDING_POLICY_CHANGE"
    >
      <div className="approval-head">{request.title}</div>
      <div className="approval-body is-plan settings-change-body">
        <LandingPolicyChangeAsked request={request} />
        <p className="settings-change-foot">{copy.FOOT}</p>
      </div>
      {failure ? <Alert type="error" title={t('projects.landingChangeNotRecorded')} description={failure.message} /> : null}
      {declining ? (
        <div className="settings-change-decline">
          <Textarea
            value={reason}
            maxLength={2000}
            autoSize={{ minRows: 2, maxRows: 6 }}
            disabled={theirs}
            placeholder={copy.DECLINE_PLACEHOLDER}
            aria-label={t('projects.landingChangeReasonLabel')}
            onChange={(event) => setReason(event.target.value)}
          />
          <CardActions className="approval-actions">
            <CardActionButton
              tone="primary"
              disabled={!reason.trim() || decline.isPending}
              onClick={() => decline.mutate(reason.trim())}
            >
              {copy.DECLINE}
            </CardActionButton>
            <CardActionButton onClick={() => setDeclining(false)}>{copy.KEEP}</CardActionButton>
          </CardActions>
        </div>
      ) : (
        <CardActions className="approval-actions">
          <CardActionButton tone="primary" disabled={!answerable} onClick={() => apply.mutate()}>
            {copy.PRIMARY}
            {keys && <span className="approval-kbd">{ENTER_HINT}</span>}
          </CardActionButton>
          {onChat ? (
            <CardActionButton disabled={!answerable} onClick={() => onChat(request)}>
              {copy.CHAT}
            </CardActionButton>
          ) : null}
          <CardActionButton disabled={!answerable} onClick={() => setDeclining(true)}>
            {copy.DECLINE}
          </CardActionButton>
        </CardActions>
      )}
    </div>
  );
}

/** What was asked: the policy text's change, the proposed settings, and the coordinator's reason. */
export function LandingPolicyChangeAsked({ request }: { request: OwnerRequest }): JSX.Element {
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  const settings = landingPolicySettingsCopy(t);
  const payload = landingPolicyChangePayloadOf(request.payload);
  const whyText = payload?.reason || request.why;
  return (
    <>
      {payload ? (
        <div className="landing-policy-change-block">
          <PolicyTextChange previous={payload.previousPolicyText} proposed={payload.proposedPolicyText} />
          {payload.proposedAuthority ? (
            <div className="settings-change-row">
              <span className="settings-change-title">{copy.PROPOSED_AUTHORITY}</span>
              <strong className="settings-change-to">
                {payload.proposedAuthority === 'AUTOMATIC'
                  ? settings.AUTHORITY_AUTOMATIC
                  : settings.AUTHORITY_ASK_OWNER}
              </strong>
            </div>
          ) : null}
          {payload.proposedHardGuardrails ? (
            <div className="settings-change-row">
              <span className="settings-change-title">{copy.PROPOSED_GUARDRAILS}</span>
              <strong className="settings-change-to">
                {payload.proposedHardGuardrails.length === 0
                  ? settings.HARD_GUARDRAILS_NONE
                  : settings.HARD_GUARDRAILS_COUNT(payload.proposedHardGuardrails.length)}
              </strong>
            </div>
          ) : null}
        </div>
      ) : null}
      {whyText ? <PolicyReason text={whyText} /> : null}
    </>
  );
}

type PolicyView = 'changes' | 'proposed' | 'previous';

/**
 * The proposed policy text against the one it replaces (docs/mocks/landing-policy-diff): a summary line
 * and only the clauses that change, marked, with the exact proposed and previous texts one switch away.
 */
function PolicyTextChange({ previous, proposed }: { previous: string; proposed: string }): JSX.Element {
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  const diff = useMemo(() => landingPolicyDiff(previous, proposed, t), [previous, proposed, t]);
  const [view, setView] = useState<PolicyView>('changes');
  const [open, setOpen] = useState(false);
  if (diff.state !== 'changed') {
    return (
      <div className="landing-policy-change-section is-proposed">
        <div className="landing-policy-change-label">
          {diff.state === 'first' ? copy.PROPOSED_POLICY : copy.TEXT_UNCHANGED}
        </div>
        {diff.state === 'first' ? <p className="landing-policy-change-note">{copy.NO_PREVIOUS_POLICY}</p> : null}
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
          aria-label={copy.PROPOSED_POLICY}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'changes', label: copy.VIEW_CHANGES },
            { value: 'proposed', label: copy.VIEW_PROPOSED },
            { value: 'previous', label: copy.VIEW_PREVIOUS },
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
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  if (!landingPolicyTextFolds(text)) return null;
  return (
    <button type="button" className="owner-request-link landing-policy-change-fold" onClick={() => onToggle(!open)}>
      {open ? copy.SHOW_LESS : copy.SHOW_MORE}
    </button>
  );
}

/** The coordinator's reason, after the change: four lines and Show more while it is long. */
function PolicyReason({ text }: { text: string }): JSX.Element {
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  const [open, setOpen] = useState(false);
  const folds = landingPolicyReasonFolds(text);
  return (
    <>
      <p className={`settings-change-why${folds && !open ? ' landing-policy-change-reason-folded' : ''}`}>
        {t('projects.landingChangeReason', { text })}
      </p>
      {folds ? (
        <button type="button" className="owner-request-link landing-policy-change-fold" onClick={() => setOpen(!open)}>
          {open ? copy.SHOW_LESS : copy.SHOW_MORE}
        </button>
      ) : null}
    </>
  );
}

/** Folded one-line summary for a settled `LANDING_POLICY_CHANGE` owner request. */
export function LandingPolicyChangeFolded({ request }: { request: OwnerRequest }): JSX.Element {
  const { t } = useLocale();
  const copy = landingPolicyChangeCopy(t);
  if (request.state === 'DECLINED') {
    return (
      <div
        className="settings-change-folded is-declined"
        id={`owner-request-${request.id}`}
        data-kind="LANDING_POLICY_CHANGE"
      >
        <span>{copy.DECLINED}</span>
        <OwnerRequestDetails><LandingPolicyChangeAsked request={request} /></OwnerRequestDetails>
      </div>
    );
  }
  return (
    <div
      className="settings-change-folded is-done"
      id={`owner-request-${request.id}`}
      data-kind="LANDING_POLICY_CHANGE"
    >
      <span>{`✓ ${copy.APPLIED}`}</span>
      <OwnerRequestDetails><LandingPolicyChangeAsked request={request} /></OwnerRequestDetails>
    </div>
  );
}
