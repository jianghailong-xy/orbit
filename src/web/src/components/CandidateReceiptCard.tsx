import { Fragment, useEffect, useRef, useState, type JSX } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleFilled,
  CloseCircleFilled,
  ClockCircleOutlined,
  LoadingOutlined,
} from '@ant-design/icons';
import type {
  ProjectLandingCandidateDto,
  ProjectLandingPlanStepDto,
} from '@orbit/shared';
import { fetchAttachmentObjectUrl } from '../api';
import { encodeId } from '../lib/idCodec';
import {
  INLINE_LANDING_COPY as COPY,
  approveLandingCandidate,
  cancelLandingCandidate,
  candidateBranchName,
  candidateDurationLabel,
  candidateStagePills,
  declineLandingCandidate,
  isCandidateTerminal,
  quietLivenessLabel,
  shortSha,
  stepDurationLabel,
} from '../lib/landingPolicy';
import { AppLink } from './AppLink';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { ImagePreview } from './ui/ImagePreview';
import './LandingPolicy.css';

export interface EvidenceThumbnailItem {
  fileId: string;
  fileName?: string | null;
  caption?: string | null;
  failed?: boolean;
}

/**
 * Renders authenticated evidence image thumbnails (using `fetchAttachmentObjectUrl`) with a click-to-zoom
 * `ImagePreview` lightbox. Falls back gracefully to a labeled tile while loading or when offline/in jsdom.
 */
export function EvidenceThumbnailStrip({
  items,
}: {
  items: readonly EvidenceThumbnailItem[];
}): JSX.Element | null {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const held = useRef<Set<string>>(new Set());
  const asked = useRef<Set<string>>(new Set());

  useEffect(() => {
    let active = true;
    for (const item of items) {
      if (!item.fileId || asked.current.has(item.fileId)) continue;
      asked.current.add(item.fileId);
      fetchAttachmentObjectUrl(item.fileId)
        .then((url) => {
          if (!active) {
            if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
            return;
          }
          held.current.add(url);
          setUrls((prev) => {
            const next = new Map(prev);
            next.set(item.fileId, url);
            return next;
          });
        })
        .catch(() => {
          // Graceful fallback tile stays visible if attachment bytes cannot be loaded.
        });
    }
    return () => {
      active = false;
    };
  }, [items]);

  useEffect(() => () => {
    for (const url of held.current) {
      if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(url);
    }
    held.current.clear();
  }, []);

  if (items.length === 0) return null;

  return (
    <>
      <div className="candidate-evidence-grid" data-evidence-strip="true">
        {items.map((item, index) => {
          const url = urls.get(item.fileId);
          const label = item.fileName?.trim() || `evidence-${index + 1}.png`;
          return (
            <button
              key={`${item.fileId}-${index}`}
              type="button"
              className={`candidate-evidence-tile${item.failed ? ' is-failed' : ''}`}
              data-evidence-file={item.fileId}
              onClick={() => setPreviewIndex(index)}
            >
              {url ? (
                <img className="candidate-evidence-thumb" src={url} alt={label} />
              ) : (
                <div className="candidate-evidence-placeholder">{label}</div>
              )}
              <span className="candidate-evidence-name">{label}</span>
              {item.caption ? <span className="candidate-evidence-caption">{item.caption}</span> : null}
            </button>
          );
        })}
      </div>
      {previewIndex !== null ? (
        <ImagePreview
          open
          onClose={() => setPreviewIndex(null)}
          current={previewIndex}
          onCurrentChange={setPreviewIndex}
          group={items.length > 1}
          items={items.map((item, idx) => ({
            src: urls.get(item.fileId),
            alt: item.fileName?.trim() || `evidence-${idx + 1}.png`,
          }))}
          caption={items[previewIndex]?.caption || items[previewIndex]?.fileName || undefined}
        />
      ) : null}
    </>
  );
}

function StepStatusGlyph({ status }: { status: ProjectLandingPlanStepDto['status'] }): JSX.Element {
  switch (status) {
    case 'PASSED':
    case 'REUSED':
      return <CheckCircleFilled className="candidate-step-glyph is-ok" aria-label="Passed" />;
    case 'FAILED':
    case 'INCONCLUSIVE':
    case 'NEEDS_OWNER':
      return <CloseCircleFilled className="candidate-step-glyph is-failed" aria-label="Failed" />;
    case 'RUNNING':
      return <LoadingOutlined className="candidate-step-glyph is-running" spin aria-label="Running" />;
    default:
      return <ClockCircleOutlined className="candidate-step-glyph is-pending" aria-label="Pending" />;
  }
}

function SessionLinkAction({
  sessionId,
  label,
  onOpenSession,
}: {
  sessionId: string;
  label: string;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element {
  if (onOpenSession) {
    return (
      <button type="button" className="candidate-link-btn" onClick={() => onOpenSession(sessionId)}>
        {label}
      </button>
    );
  }
  return (
    <AppLink className="candidate-link-btn" to={`/sessions/${encodeId(sessionId)}`}>
      {label}
    </AppLink>
  );
}

function candidateEvidenceItems(candidate: ProjectLandingCandidateDto): EvidenceThumbnailItem[] {
  const out: EvidenceThumbnailItem[] = [];
  for (const step of candidate.plan?.steps ?? []) {
    const failed = step.status === 'FAILED' || step.status === 'INCONCLUSIVE';
    for (let idx = 0; idx < step.evidenceFileIds.length; idx += 1) {
      const fileId = step.evidenceFileIds[idx]!;
      out.push({
        fileId,
        fileName: `${step.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'evidence'}-${idx + 1}.png`,
        caption: step.summary || (failed ? 'Annotated failing element' : 'Verified evidence'),
        failed,
      });
    }
  }
  return out;
}

function stepSummaryLine(step: ProjectLandingPlanStepDto): { text: string; mono: boolean; error: boolean } | null {
  const failed = step.status === 'FAILED' || step.status === 'INCONCLUSIVE';
  if (step.kind === 'SHELL') {
    if (failed && step.summary) return { text: step.summary, mono: false, error: true };
    const command = step.spec.kind === 'SHELL' ? step.spec.command : '';
    return command ? { text: command, mono: true, error: false } : null;
  }
  if (step.summary) {
    return { text: step.summary, mono: false, error: failed };
  }
  if (step.status === 'RUNNING') {
    return { text: COPY.VERIFIER_LIVE, mono: false, error: false };
  }
  const instructions = step.spec.kind === 'AGENT_CHECK' ? step.spec.instructions : '';
  return instructions ? { text: instructions, mono: false, error: false } : null;
}

/**
 * Shared Agent-First Landing Candidate card rendered in both Coordinator Chat (`variant="inline"`, §11.3)
 * and the Landings Window (`variant="window"`, §11.4).
 */
export function CandidateReceiptCard({
  candidate: initial,
  projectId,
  variant,
  onOpenSession,
  onOpenLog,
  onSettled,
  now = Date.now(),
  defaultExpanded,
}: {
  candidate: ProjectLandingCandidateDto;
  projectId: string;
  variant: 'inline' | 'window';
  onOpenSession?: (sessionId: string) => void;
  onOpenLog?: (jobId: string) => void;
  onSettled?: () => void;
  now?: number;
  defaultExpanded?: boolean;
}): JSX.Element {
  const qc = useQueryClient();
  const [localCandidate, setLocalCandidate] = useState<ProjectLandingCandidateDto | null>(null);
  const candidate = localCandidate && localCandidate.id === initial.id ? localCandidate : initial;
  const [expanded, setExpanded] = useState<boolean>(() =>
    defaultExpanded !== undefined ? defaultExpanded : !(variant === 'inline' && candidate.state === 'LANDED'),
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const prevStateRef = useRef(candidate.state);
  useEffect(() => {
    if (variant === 'inline' && prevStateRef.current !== 'LANDED' && candidate.state === 'LANDED') {
      setExpanded(false);
    }
    prevStateRef.current = candidate.state;
  }, [candidate.state, variant]);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['project-landings', projectId] });
    void qc.invalidateQueries({ queryKey: ['project', projectId] });
    if (candidate.landingSessionId) {
      void qc.invalidateQueries({ queryKey: ['session', candidate.landingSessionId] });
    }
    onSettled?.();
  };

  const approve = useMutation({
    mutationFn: () =>
      approveLandingCandidate(projectId, candidate.id, {
        candidateTreeSha: candidate.candidateTreeSha ?? '',
        policyRevision: candidate.policyRevision,
      }),
    onSuccess: (updated) => {
      setActionError(null);
      setLocalCandidate(updated);
      invalidate();
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const decline = useMutation({
    mutationFn: () => declineLandingCandidate(projectId, candidate.id, { reason: COPY.NOT_NOW }),
    onSuccess: (updated) => {
      setActionError(null);
      setLocalCandidate(updated);
      invalidate();
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const cancel = useMutation({
    mutationFn: () => cancelLandingCandidate(projectId, candidate.id),
    onSuccess: (updated) => {
      setActionError(null);
      setLocalCandidate(updated);
      invalidate();
    },
    onError: (err: Error) => setActionError(err.message),
  });

  const branch = candidateBranchName(candidate);
  const taskCount = Math.max(1, candidate.sourceTaskIds.length || candidate.sourceCommits.length);
  const treeSha7 = shortSha(candidate.candidateTreeSha);
  const baseSha7 = shortSha(candidate.baseSha);
  const landedSha7 = shortSha(candidate.landedSha);
  const duration = candidateDurationLabel(candidate, now);
  const steps = candidate.plan?.steps ?? [];
  const shellCount = steps.filter((s) => s.kind === 'SHELL').length;
  const agentCount = steps.filter((s) => s.kind === 'AGENT_CHECK').length;
  const evidenceItems = candidateEvidenceItems(candidate);
  const reusedSteps = steps.filter((s) => s.status === 'REUSED');
  const terminal = isCandidateTerminal(candidate.state);
  const isLanded = candidate.state === 'LANDED';
  const isAwaiting = candidate.state === 'AWAITING_OWNER';
  const isFailed = candidate.state === 'FAILED' || candidate.state === 'CONFLICT' || candidate.state === 'DECLINED';
  const isRunning = !terminal && !isAwaiting;
  const hasAgentFailure = steps.some((s) => s.kind === 'AGENT_CHECK' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE'));
  const hasShellFailure = steps.some((s) => s.kind === 'SHELL' && (s.status === 'FAILED' || s.status === 'INCONCLUSIVE'));
  const hasVerifiedWiki = Boolean(candidate.plan?.wikiSourcesUsed.some((w) => w.verified));
  const isHighRisk = candidate.plan?.riskLevel === 'HIGH';

  const landingsHref = candidate.landingSessionId
    ? `/sessions/${encodeId(candidate.landingSessionId)}`
    : `/projects/${encodeId(projectId)}`;

  // ── Auto-collapsed compact settled receipt in Coordinator Chat (§11.3) ───────────────────────
  if (variant === 'inline' && isLanded && !expanded) {
    const summaryParts = [
      shellCount > 0 ? `${shellCount} Shell ✓` : null,
      agentCount > 0
        ? `${agentCount} Agent ✓${evidenceItems.length > 0 ? ` (${evidenceItems.length} ${evidenceItems.length === 1 ? 'screenshot' : 'screenshots'})` : ''}`
        : null,
      candidate.gateVerdict ? `Policy Agent signed ${candidate.gateVerdict}` : null,
    ].filter(Boolean);

    return (
      <section
        className="candidate-receipt-card is-landed is-compact"
        data-candidate-id={candidate.id}
        data-candidate-state={candidate.state}
        data-collapsed="true"
      >
        <div className="candidate-receipt-head">
          <span className="candidate-receipt-title">
            <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
            <span>{COPY.LANDED_INTO(branch, taskCount, landedSha7)}</span>
          </span>
          <span className="candidate-status-pill is-landed">
            {duration ? `Automatically · ${duration}` : COPY.GATE_PASSED}
          </span>
        </div>
        <div className="candidate-receipt-foot">
          {treeSha7 ? (
            <span className="candidate-tree-seal">
              {`✓ ${COPY.VERIFIED_EQUALS_LANDED(treeSha7, treeSha7)}`}
            </span>
          ) : null}
          <span className="candidate-actions">
            <button type="button" className="candidate-link-btn" onClick={() => setExpanded(true)}>
              {`${COPY.EXPAND} ⌄`}
            </button>
            {candidate.landingSessionId && onOpenSession ? (
              <button
                type="button"
                className="candidate-link-btn"
                onClick={() => onOpenSession(candidate.landingSessionId!)}
              >
                {`${COPY.LANDINGS} ›`}
              </button>
            ) : (
              <AppLink className="candidate-link-btn" to={landingsHref}>
                {`${COPY.LANDINGS} ›`}
              </AppLink>
            )}
          </span>
        </div>
        {summaryParts.length > 0 ? (
          <div className="candidate-settled-summary">{summaryParts.join(' · ')}</div>
        ) : null}
      </section>
    );
  }

  // ── Full card (live in-flight, AWAITING_OWNER, failed, window receipt, or expanded inline) ───
  const stateClass = isLanded ? 'is-landed' : isAwaiting ? 'is-awaiting' : isFailed ? 'is-failed' : '';
  const headingTitle = isLanded
    ? COPY.LANDED_INTO(branch, taskCount)
    : isAwaiting
      ? (variant === 'inline' ? COPY.READY_TO_MERGE(branch, taskCount) : COPY.READY_FOR_APPROVAL(branch))
      : isFailed
        ? (candidate.state === 'CONFLICT'
          ? COPY.LANDING_BLOCKED_CONFLICT
          : hasAgentFailure
            ? COPY.LANDING_BLOCKED_AGENT
            : hasShellFailure
              ? COPY.LANDING_BLOCKED_SHELL
              : COPY.LANDING_BLOCKED)
        : COPY.LANDING_INTO(branch, taskCount, true);

  const pillText = isLanded
    ? COPY.GATE_PASSED
    : isAwaiting
      ? (variant === 'window' && isHighRisk ? COPY.HIGH_RISK_DIFF : COPY.AWAITING_APPROVAL)
      : isFailed
        ? (candidate.failureCode ?? candidate.state)
        : `${candidate.state.charAt(0) + candidate.state.slice(1).toLowerCase().replace(/_/g, ' ')}${duration ? ` · ${duration}` : ''}`;

  const pillClass = isLanded
    ? 'is-landed'
    : isAwaiting
      ? (variant === 'window' && isHighRisk ? 'is-high-risk' : 'is-awaiting')
      : isFailed
        ? 'is-failed'
        : 'is-running';

  const stages = candidateStagePills(candidate);

  return (
    <section
      className={`candidate-receipt-card ${stateClass}`.trim()}
      data-candidate-id={candidate.id}
      data-candidate-state={candidate.state}
      data-collapsed="false"
    >
      <div className="candidate-receipt-head">
        <div>
          <div className="candidate-receipt-title">
            {isLanded ? (
              <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
            ) : isFailed ? (
              <CloseCircleFilled className="candidate-step-glyph is-failed" aria-hidden="true" />
            ) : isRunning ? (
              <LoadingOutlined className="candidate-step-glyph is-running" spin aria-hidden="true" />
            ) : (
              <span aria-hidden="true">◆</span>
            )}
            <span>{headingTitle}</span>
          </div>
          <div className="candidate-receipt-meta">
            {[
              isLanded && landedSha7 ? `commit ${landedSha7}` : treeSha7 ? `candidate tree ${treeSha7}` : null,
              !isLanded && baseSha7 ? `base ${baseSha7}` : null,
              isFailed ? COPY.NOTHING_PUSHED(branch) : null,
              isLanded && duration ? `${duration} total` : null,
              isAwaiting ? `${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}` : null,
            ].filter(Boolean).join(' · ')}
          </div>
        </div>
        <span className={`candidate-status-pill ${pillClass}`}>{pillText}</span>
      </div>

      {variant === 'inline' ? (
        <div className="candidate-stage-strip" data-stage-strip="true">
          {stages.map((stage, index) => (
            <Fragment key={stage.key}>
              <span className={`candidate-stage-pill is-${stage.state}`} data-stage={stage.key}>
                {stage.state === 'done'
                  ? '✓ '
                  : stage.state === 'failed'
                    ? '✗ '
                    : stage.state === 'awaiting'
                      ? '◆ '
                      : stage.state === 'pending'
                        ? '○ '
                        : ''}
                {stage.label}
              </span>
              {index < stages.length - 1 ? <span className="candidate-stage-arrow" aria-hidden="true">→</span> : null}
            </Fragment>
          ))}
        </div>
      ) : null}

      {candidate.catchUpAttempt > 0 || candidate.catchUpFromId ? (
        <div className="candidate-catchup-banner" data-smart-catchup="true">
          <strong>{`⚡ ${COPY.SMART_CATCH_UP}: `}</strong>
          {`${branch} advanced during verification (catch-up ${Math.max(1, candidate.catchUpAttempt)} of 3). Rebased onto ${baseSha7 ?? 'new tip'}${treeSha7 ? ` on ${treeSha7}` : ''}${reusedSteps.length > 0 ? ` and reused ${reusedSteps.length} unchanged ${reusedSteps.length === 1 ? 'step' : 'steps'}` : ''} instead of restarting the full plan.`}
        </div>
      ) : null}

      {candidate.plan ? (
        <div className="candidate-policy-box" data-policy-turn="1">
          <div className="candidate-policy-box-head">
            <span>
              {`✦ ${
                variant === 'inline'
                  ? COPY.POLICY_AGENT_TURN1
                  : isHighRisk
                    ? COPY.POLICY_AGENT_ESCALATED
                    : COPY.POLICY_AGENT_INDEPENDENT
              }`}
            </span>
            <span className="candidate-actions">
              {isHighRisk && hasVerifiedWiki ? (
                <span className="candidate-reused-badge">{COPY.WIKI_TRAP_MATCHED}</span>
              ) : null}
              {candidate.policySessionId ? (
                <SessionLinkAction
                  sessionId={candidate.policySessionId}
                  label={`${COPY.TRANSCRIPT} ›`}
                  onOpenSession={onOpenSession}
                />
              ) : null}
            </span>
          </div>
          <p className="candidate-policy-box-body">{candidate.plan.rationale}</p>
          {candidate.plan.staticDiffFindings.length > 0 ? (
            <ul className="candidate-policy-findings">
              {candidate.plan.staticDiffFindings.map((finding, idx) => (
                <li key={idx}>{finding}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {candidate.gateVerdict || candidate.gateSummary ? (
        <div className="candidate-policy-box" data-policy-turn="2">
          <div className="candidate-policy-box-head">
            <span>{`✦ ${COPY.POLICY_AGENT_TURN2}`}</span>
            {candidate.policySessionId ? (
              <SessionLinkAction
                sessionId={candidate.policySessionId}
                label={`${COPY.TRANSCRIPT} ›`}
                onOpenSession={onOpenSession}
              />
            ) : null}
          </div>
          <p className="candidate-policy-box-body">
            {candidate.gateSummary ? `${candidate.gateSummary} ` : ''}
            {candidate.gateVerdict ? <strong>{`Verdict: ${candidate.gateVerdict}.`}</strong> : null}
          </p>
        </div>
      ) : null}

      {steps.length > 0 || candidate.pullRequest ? (
        <div className="candidate-steps-list" data-candidate-steps="true">
          {steps.map((step) => {
            const sub = stepSummaryLine(step);
            const stepDur = stepDurationLabel(step, now);
            const stepFailed = step.status === 'FAILED' || step.status === 'INCONCLUSIVE';
            return (
              <div
                key={step.id}
                className={`candidate-step-row${stepFailed ? ' is-failed' : ''}`}
                data-step-kind={step.kind}
                data-step-status={step.status}
              >
                <StepStatusGlyph status={step.status} />
                <span className={`candidate-step-kind ${step.kind === 'SHELL' ? 'is-shell' : 'is-agent'}`}>
                  {step.kind === 'SHELL' ? COPY.SHELL_BADGE : COPY.AGENT_BADGE}
                </span>
                <div className="candidate-step-main">
                  <div className="candidate-step-name">
                    <span>{step.name}</span>
                    {step.status === 'REUSED' ? (
                      <span className="candidate-reused-badge">{COPY.REUSED_BADGE}</span>
                    ) : null}
                    {step.quiet ? (
                      <span className="candidate-quiet-badge" data-quiet="true">
                        {`${COPY.QUIET_BADGE} · ${quietLivenessLabel(step.quietSeconds)}`}
                      </span>
                    ) : null}
                  </div>
                  {sub ? (
                    <div className={`candidate-step-sub${sub.mono ? ' is-mono' : ''}${sub.error ? ' is-error' : ''}`}>
                      {sub.text}
                    </div>
                  ) : null}
                </div>
                <div className="candidate-step-right">
                  {stepDur ? <span>{stepDur}</span> : null}
                  {step.kind === 'SHELL' && step.integrationJobId ? (
                    onOpenLog ? (
                      <button
                        type="button"
                        className="candidate-link-btn"
                        onClick={() => onOpenLog(step.integrationJobId!)}
                      >
                        {`${COPY.LOG} ›`}
                      </button>
                    ) : candidate.landingSessionId ? (
                      <SessionLinkAction
                        sessionId={candidate.landingSessionId}
                        label={`${COPY.LOG} ›`}
                        onOpenSession={onOpenSession}
                      />
                    ) : null
                  ) : null}
                  {step.kind === 'AGENT_CHECK' && step.verifierSessionId ? (
                    <SessionLinkAction
                      sessionId={step.verifierSessionId}
                      label={`${step.status === 'RUNNING' ? COPY.WATCH : stepFailed ? COPY.SCREENSHOT : COPY.REPORT} ›`}
                      onOpenSession={onOpenSession}
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
          {candidate.pullRequest ? (
            <div className="candidate-step-row" data-step-kind="GITHUB">
              <CheckCircleFilled className="candidate-step-glyph is-ok" aria-hidden="true" />
              <span className="candidate-step-kind is-github">{COPY.GITHUB_BADGE}</span>
              <div className="candidate-step-main">
                <div className="candidate-step-name">
                  {`PR #${candidate.pullRequest.number} required checks`}
                </div>
              </div>
              <div className="candidate-step-right">
                {candidate.pullRequest.url ? (
                  <a
                    className="candidate-link-btn"
                    href={candidate.pullRequest.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {`${COPY.PR} ›`}
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {candidate.plan && candidate.plan.explicitlySkipped.length > 0 ? (
        <div className="candidate-skipped-box" data-explicitly-skipped="true">
          <div className="candidate-skipped-head">{COPY.INTENTIONALLY_SKIPPED}</div>
          <ul className="candidate-skipped-list">
            {candidate.plan.explicitlySkipped.map((item, idx) => (
              <li key={idx}>
                <strong>{item.checkName}</strong>
                {` — ${item.reason}`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {evidenceItems.length > 0 ? <EvidenceThumbnailStrip items={evidenceItems} /> : null}

      {actionError ? <Alert type="error" title="Action could not be completed" description={actionError} /> : null}

      <div className="candidate-receipt-foot">
        {isLanded ? (
          <>
            <span className="candidate-tree-seal">
              {treeSha7 ? `✓ ${COPY.VERIFIED_EQUALS_LANDED(treeSha7, treeSha7)}` : COPY.GATE_PASSED}
            </span>
            <span className="candidate-actions">
              {variant === 'inline' ? (
                <button type="button" className="candidate-link-btn" onClick={() => setExpanded(false)}>
                  {`${COPY.COLLAPSE} ⌃`}
                </button>
              ) : null}
              {variant === 'inline' ? (
                <AppLink className="candidate-link-btn" to={landingsHref}>
                  {`${COPY.LANDINGS} ›`}
                </AppLink>
              ) : null}
            </span>
          </>
        ) : isAwaiting ? (
          <>
            <span className="candidate-tree-seal">
              {treeSha7
                ? (variant === 'window' && steps.length > 0
                  ? `✓ ${COPY.ALL_CHECKS_VERIFIED(steps.length, treeSha7)}`
                  : `✓ ${COPY.VERIFIED_TREE(treeSha7)}`)
                : COPY.AWAITING_APPROVAL}
            </span>
            <span className="candidate-actions">
              <Button
                size="small"
                disabled={approve.isPending || decline.isPending}
                loading={decline.isPending}
                onClick={() => decline.mutate()}
              >
                {COPY.NOT_NOW}
              </Button>
              <Button
                variant="primary"
                size="small"
                disabled={!candidate.candidateTreeSha || approve.isPending || decline.isPending}
                loading={approve.isPending}
                onClick={() => approve.mutate()}
              >
                {COPY.MERGE_INTO(branch)}
              </Button>
            </span>
          </>
        ) : isRunning ? (
          <>
            <span>
              {candidate.quiet ? (
                <span className="candidate-quiet-badge" data-quiet="true">
                  {`${COPY.QUIET_BADGE} · ${quietLivenessLabel(candidate.quietSeconds)}`}
                </span>
              ) : variant === 'window' ? (
                COPY.LIVENESS_HEALTHY_FULL
              ) : (
                `${treeSha7 ? `candidate tree ${treeSha7} · ` : ''}${COPY.LIVENESS_HEALTHY}`
              )}
            </span>
            <button
              type="button"
              className="candidate-link-btn"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
            >
              {variant === 'window' ? COPY.CANCEL_LANDING : COPY.CANCEL}
            </button>
          </>
        ) : (
          <>
            <span>{treeSha7 ? `candidate tree ${treeSha7} · ${COPY.NOTHING_PUSHED(branch)}` : COPY.NOTHING_PUSHED(branch)}</span>
            {variant === 'inline' ? (
              <AppLink className="candidate-link-btn" to={landingsHref}>
                {`${COPY.OPEN_LANDINGS} ›`}
              </AppLink>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
